import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthModule, AuthSessionService, TOKEN_VERIFIER } from '@kiorly/platform/auth/auth-public';
import { JwtAuthGuard } from '@kiorly/platform/auth/jwt-auth.guard';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { jitGrantPort } from '@kiorly/platform/jit-grant-port';
import { AppModule } from './app.module';

/**
 * V22.5 CP-15 / A0G-06 P3: Marketplace consumer cut-over evidence for the `jit-grant-owner` read port (G1 design section 7 / 11 P3).
 *  - app.module.ts imports JitGrantPortModule.register({ withReader: true }) ADJACENT to AuthModule (never after MarketplaceServedHandlesModule);
 *  - the real @Global JitGrantPortModule exports JIT_GRANT_READER into the real AuthModule graph: the JwtAuthGuard instance receives RemoteJitGrantReader and uses it;
 *  - in port mode the Marketplace PrismaService.controlCenterJitGrant table is NEVER touched: a getter trap throws on any access, so a hidden local read would fail this test;
 *  - fail closed: a reader rejection grants zero JIT and never becomes an end-user 503;
 *  - missing remote configuration refuses at register() naming variables only.
 */
const SECRET = Array.from({ length: 48 }, (_, i) => '0123456789abcdef'[(i * 7 + 3) % 16]).join(''); // synthetic test-only pair secret (never a real value)
const future = (ms = 3_600_000) => new Date(Date.now() + ms).toISOString();
const wireGrant = (over: Record<string, unknown> = {}) => ({
  id: 'g1', roles: ['marketplace_super_admin'], grantedBy: 'approver_1', expiresAt: future(),
  scopeProduct: null, scopeMarket: null, scopeVertical: null, scopeOrgId: null, ...over,
});
const remoteEnv = (extra: Record<string, string | undefined> = {}) => ({
  SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://owner.invalid', SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'marketplace', KIORLY_SERVICE_ROLE: 'marketplace', ...extra,
});

@Module({ providers: [JwtAuthGuard], exports: [JwtAuthGuard] })
class GuardProbeModule {}

function ctxFor(payload: Record<string, unknown>, headers: Record<string, string> = {}) {
  const req: Record<string, unknown> = { headers: { authorization: 'Bearer t', ...headers } };
  const ctx = {
    getHandler: () => function handler() { /* no route metadata */ },
    getClass: () => class Ctl {},
    switchToHttp: () => ({ getRequest: () => req }),
  };
  return { req, ctx: ctx as never };
}

describe('Marketplace app.module JitGrantPortModule wiring (CP-15 P3)', () => {
  const appImports = (Reflect.getMetadata('imports', AppModule) as unknown[]) ?? [];

  it('registers JitGrantPortModule.register({ withReader: true }) exactly once, immediately before AuthModule (existing global guard scan order unchanged)', () => {
    const at = appImports.indexOf(AuthModule);
    expect(at).toBeGreaterThan(0);
    const jitAt = appImports.findIndex((i) => (i as { module?: unknown })?.module === jitGrantPort.JitGrantPortModule);
    expect(jitAt).toBe(at - 1);
    expect(appImports.filter((i) => (i as { module?: unknown })?.module === jitGrantPort.JitGrantPortModule)).toHaveLength(1);
    expect(jitAt).toBeLessThan(appImports.length - 1); // never appended after MarketplaceServedHandlesModule (last)
    const dyn = appImports[jitAt] as { exports?: unknown[]; providers?: Array<{ provide?: unknown }> };
    expect(dyn.exports).toContain(jitGrantPort.JIT_GRANT_READER);
    expect(dyn.providers?.some((p) => p.provide === jitGrantPort.JIT_GRANT_READER)).toBe(true);
  });

  it('the installed package exports the jit-grant-port entry with the P1b runtime (version pin 0.76.0)', () => {
    expect(typeof jitGrantPort.JitGrantPortModule.register).toBe('function');
    expect(typeof jitGrantPort.RemoteJitGrantReader).toBe('function');
    expect(typeof jitGrantPort.LocalJitGrantReader).toBe('function');
    expect(typeof jitGrantPort.signJitGrantsResult).toBe('function');
    expect(typeof jitGrantPort.verifyJitGrantsResult).toBe('function');
    expect(jitGrantPort.JIT_GRANT_PORT_NAME).toBe('jit-grant-owner');
    expect(jitGrantPort.JIT_GRANT_OP).toBe('activeGrantsFor');
  });
});

describe('Marketplace AuthModule + @Global JitGrantPortModule: guard uses the signed owner reader and never touches controlCenterJitGrant', () => {
  it('injects RemoteJitGrantReader into JwtAuthGuard, elevates an eligible internal token from a verified signed answer, and the table getter trap stays untouched', async () => {
    const payload = { sub: 'admin-merge', kx_roles: ['ops_admin'] };
    const envelope = jitGrantPort.signJitGrantsResult({
      sub: 'admin-merge', scope: { workspace: null, market: null }, grants: [wireGrant()] as never, secret: SECRET, nowMs: Date.now(),
    });
    const call = jest.fn(async () => envelope);
    const transport = { call };
    const tableTrapPrisma = {
      get controlCenterJitGrant(): never { throw new Error('controlCenterJitGrant table access forbidden in port mode'); },
      auditLog: { create: async () => ({}) },
    };
    @Global()
    @Module({ providers: [{ provide: OutboxService, useValue: {} }, { provide: PrismaService, useValue: tableTrapPrisma }], exports: [OutboxService, PrismaService] })
    class AuthDepsProbeModule {}

    const mod = await Test.createTestingModule({
      imports: [AuthModule, AuthDepsProbeModule, GuardProbeModule, jitGrantPort.JitGrantPortModule.register({ env: remoteEnv(), transport: transport as never, withReader: true })],
    })
      .overrideProvider(TOKEN_VERIFIER).useValue({ verifyAccess: async () => payload })
      .overrideProvider(AuthSessionService).useValue({ isRevoked: async () => false, touch: async () => undefined })
      .compile();

    const guard = mod.get(JwtAuthGuard);
    expect((guard as unknown as { jitReader?: unknown }).jitReader).toBeInstanceOf(jitGrantPort.RemoteJitGrantReader);
    const { req, ctx } = ctxFor(payload);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect((req.user as { roles: string[] }).roles).toEqual(['ops_admin', 'marketplace_super_admin']);
    expect(req.controlCenterElevation).toEqual({ tokenRoles: ['ops_admin'], jitGrantIds: ['g1'] });
    expect(call).toHaveBeenCalledTimes(1);
    await mod.close();
  });

  it('a failed owner read fails closed to zero JIT (base token roles kept, no 503 thrown, no local table fallback)', async () => {
    const payload = { sub: 'admin-merge', kx_roles: ['ops_admin'] };
    const call = jest.fn(async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); });
    const tableTrapPrisma = {
      get controlCenterJitGrant(): never { throw new Error('controlCenterJitGrant table access forbidden in port mode'); },
      auditLog: { create: async () => ({}) },
    };
    @Global()
    @Module({ providers: [{ provide: OutboxService, useValue: {} }, { provide: PrismaService, useValue: tableTrapPrisma }], exports: [OutboxService, PrismaService] })
    class AuthDepsProbeModule {}

    const mod = await Test.createTestingModule({
      imports: [AuthModule, AuthDepsProbeModule, GuardProbeModule, jitGrantPort.JitGrantPortModule.register({ env: remoteEnv(), transport: { call } as never, withReader: true })],
    })
      .overrideProvider(TOKEN_VERIFIER).useValue({ verifyAccess: async () => payload })
      .overrideProvider(AuthSessionService).useValue({ isRevoked: async () => false, touch: async () => undefined })
      .compile();

    const guard = mod.get(JwtAuthGuard);
    const { req, ctx } = ctxFor(payload);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect((req.user as { roles: string[] }).roles).toEqual(['ops_admin']);
    expect(((req.user as { assignments?: Array<{ source?: string }> }).assignments ?? []).filter((a) => a.source === 'jit')).toEqual([]);
    expect(req.controlCenterElevation).toEqual({ tokenRoles: ['ops_admin'], jitGrantIds: [] });
    expect(call).toHaveBeenCalledTimes(1);
    await mod.close();
  });

  it('non-internal Marketplace tokens (patient) never reach the port reader and never touch the table', async () => {
    const payload = { sub: 'patient-1', kx_roles: ['patient'] };
    const call = jest.fn(async () => { throw new Error('reader must not be called for patient traffic'); });
    const tableTrapPrisma = {
      get controlCenterJitGrant(): never { throw new Error('controlCenterJitGrant table access forbidden in port mode'); },
      auditLog: { create: async () => ({}) },
    };
    @Global()
    @Module({ providers: [{ provide: OutboxService, useValue: {} }, { provide: PrismaService, useValue: tableTrapPrisma }], exports: [OutboxService, PrismaService] })
    class AuthDepsProbeModule {}

    const mod = await Test.createTestingModule({
      imports: [AuthModule, AuthDepsProbeModule, GuardProbeModule, jitGrantPort.JitGrantPortModule.register({ env: remoteEnv(), transport: { call } as never, withReader: true })],
    })
      .overrideProvider(TOKEN_VERIFIER).useValue({ verifyAccess: async () => payload })
      .overrideProvider(AuthSessionService).useValue({ isRevoked: async () => false, touch: async () => undefined })
      .compile();
    const guard = mod.get(JwtAuthGuard);
    const { req, ctx } = ctxFor(payload);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect((req.user as { roles: string[] }).roles).toEqual(['patient']);
    expect(call).not.toHaveBeenCalled();
    expect(req.controlCenterElevation).toEqual({ tokenRoles: ['patient'], jitGrantIds: [] });
    await mod.close();
  });
});

describe('JitGrantPortModule remote config refusals (fail closed at boot, names only)', () => {
  it('missing SEPARATION_PEER_SHARED_URL or short secret refuses at register() and never echoes a value', () => {
    expect(() => jitGrantPort.JitGrantPortModule.register({ env: remoteEnv({ SEPARATION_PEER_SHARED_URL: undefined }), withReader: true })).toThrow(/SEPARATION_PEER_SHARED_URL/);
    expect(() => jitGrantPort.JitGrantPortModule.register({ env: remoteEnv({ SEPARATION_PORT_SECRET: 'short' }), withReader: true })).toThrow(/SEPARATION_PORT_SECRET/);
    try { jitGrantPort.JitGrantPortModule.register({ env: remoteEnv({ SEPARATION_PORT_SECRET: 'short' }), withReader: true }); } catch (e) { expect(String((e as Error).message)).not.toContain('short'); }
    expect(jitGrantPort.JitGrantPortModule.register({ env: remoteEnv(), withReader: true }).exports).toContain(jitGrantPort.JIT_GRANT_READER);
    expect(jitGrantPort.JitGrantPortModule.register({ env: {} }).exports ?? []).toEqual([]);
  });
});
