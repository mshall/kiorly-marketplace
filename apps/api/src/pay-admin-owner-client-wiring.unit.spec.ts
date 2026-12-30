import 'reflect-metadata';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test, type TestingModule } from '@nestjs/testing';
import { payAdminOwnerPort } from '@kiorly/platform/pay-admin-owner-port';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { PayService, PayWebhookInboxService, PspConfigService } from '@kiorly/platform/pay/pay-public';
import { MarketplaceCommissionService } from '@kiorly/platform/commissions/commissions-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AuditDrainPortModule } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { OwnerClientsModule, ServicePortsModule, verifyPortRequest, IDEMPOTENCY_HEADER } from '@kiorly/platform/service-ports/service-ports-public';
import { ServiceHealthModule } from '@kiorly/platform/service-profile/service-profile-public';
import { ProviderRegistryClientModule } from './provider-registry-client/provider-registry-client-public';
import { MarketplaceSearchModule } from './marketplace-search/marketplace-search-public';
import { HelpSourcesModule } from './help/help-sources.module';
import { serviceExtras } from './service-bootstrap';
import { PspIngressGuardModule } from './psp-ingress-guard-root';

/**
 * Q-334 (AH-C2 group 4/5 build plan PR B, T-31/T-32): the Marketplace business role registers the `pay-admin-owner` client (`PayAdminOwnerClientModule`, platform 0.86.0)
 * so the 4 group 4/5 seams (`PayWebhookInboxService.list/drain`, `PspConfigService.view`, `MarketplaceCommissionService.list`) can call the owner when
 * `SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE=true`. Default env: the service extras are exactly today's list (no new module, no new provider). Money stays MOCK; synthetic values only.
 */
const SECRET = Array.from({ length: 48 }, (_, i) => '0123456789abcdef'[(i * 5 + 1) % 16]).join(''); // synthetic test-only pair secret (never a real value)
const LOCAL_ENV: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: SECRET };
const remoteEnv = (sharedUrl = 'http://owner.invalid', extra: Record<string, string | undefined> = {}) => ({
  ...LOCAL_ENV, SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: sharedUrl, SEPARATION_PORT_CALLER: 'marketplace', KIORLY_SERVICE_ROLE: 'marketplace', ...extra,
});

type Dyn = { module?: unknown; providers?: unknown[]; imports?: unknown[]; exports?: unknown[] };
const label = (m: unknown): string => {
  if (typeof m === 'function') return m.name;
  const d = m as Dyn;
  return `dyn:${(d.module as { name?: string } | undefined)?.name ?? '?'}`;
};
const isPayAdminClient = (m: unknown) => m === payAdminOwnerPort.PayAdminOwnerClientModule || (m as Dyn)?.module === payAdminOwnerPort.PayAdminOwnerClientModule;
const payAdminClientEntry = (env: Record<string, string | undefined>) => serviceExtras('marketplace', env).find(isPayAdminClient) as Dyn | undefined;

/** Today's marketplace service extras at origin/main 483f2598, in order. */
// Q-768/Q-769 (PR 749): the PSP ingress fail-closed guard is mounted last on the Marketplace business role; today's list is the 8 modules above plus that guard.
const TODAY = [ServiceHealthModule.name, ServicePortsModule.name, AuditDrainPortModule.name, MarketplaceSearchModule.name, `dyn:${OwnerClientsModule.name}`, ProviderRegistryClientModule.name, `dyn:${payOwnerPort.PayOwnerPortModule.name}`, HelpSourcesModule.name, PspIngressGuardModule.name];

const refusal = (fn: () => unknown): { name?: string; message?: string; missing?: readonly string[] } | undefined => {
  try { fn(); return undefined; } catch (e) { return e as { name?: string; message?: string; missing?: readonly string[] }; }
};

describe('Q-334 T-31 default env: serviceExtras is byte-identical to today (no pay-admin-owner client, no new provider)', () => {
  it('flag unset and flag false: the same 9 modules in the same order, none of them the pay-admin-owner client', () => {
    for (const flag of [undefined, 'false', ' FALSE ']) {
      const env = { ...LOCAL_ENV, ...(flag !== undefined ? { SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: flag } : {}) };
      const extras = serviceExtras('marketplace', env);
      expect(extras.map(label)).toEqual(TODAY);
      expect(extras.some(isPayAdminClient)).toBe(false);
    }
  });

  it('the two dynamic entries keep the providers they had (OwnerClientsModule and PayOwnerPortModule LOCAL); no PAY_ADMIN_OWNER_CLIENT or PAY_ADMIN_OWNER_ENV token anywhere', () => {
    const extras = serviceExtras('marketplace', LOCAL_ENV) as Dyn[];
    const tokens = extras.flatMap((m) => (m.providers ?? []).map((p) => (typeof p === 'object' ? (p as { provide?: unknown }).provide : p)));
    expect(tokens).not.toContain(payAdminOwnerPort.PAY_ADMIN_OWNER_CLIENT);
    expect(tokens).not.toContain(payAdminOwnerPort.PAY_ADMIN_OWNER_ENV);
    const payOwner = extras.find((m) => m.module === payOwnerPort.PayOwnerPortModule)!;
    expect((payOwner.providers ?? []).map((p) => (p as { useClass?: unknown }).useClass).filter(Boolean)).toEqual([payOwnerPort.LocalPayOwnerPort]);
  });
});

describe('Q-334 T-32 REMOTE fails closed at composition with a typed error naming settings only', () => {
  it('flag true without SEPARATION_PEER_SHARED_URL refuses with PayAdminOwnerClientConfigError', () => {
    const e = refusal(() => serviceExtras('marketplace', { ...LOCAL_ENV, SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' }));
    expect(e?.name).toBe('PayAdminOwnerClientConfigError');
    expect(e?.missing).toEqual(['SEPARATION_PEER_SHARED_URL']);
    expect(e?.message).toMatch(/SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE=true .*SEPARATION_PEER_SHARED_URL/);
  });

  it('flag true without a usable pair secret (missing or under 32 characters) refuses with PayAdminOwnerClientConfigError, never echoing the value', () => {
    for (const secret of [undefined, 'short-secret']) {
      const e = refusal(() => serviceExtras('marketplace', remoteEnv(undefined, { SEPARATION_PORT_SECRET: secret })));
      expect(e?.name).toBe('PayAdminOwnerClientConfigError');
      expect(e?.missing).toEqual(['SEPARATION_PORT_SECRET (secret reference, 32+ characters)']);
      if (secret) expect(e?.message).not.toContain(secret);
    }
  });

  it('an invalid flag value and REMOTE together with SERVE refuse with PayAdminOwnerClientConfigError (never silently LOCAL)', () => {
    for (const bad of ['yes', '1', 'ture']) {
      const e = refusal(() => serviceExtras('marketplace', remoteEnv(undefined, { SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: bad })));
      expect(e?.name).toBe('PayAdminOwnerClientConfigError');
      expect(e?.message).not.toContain(bad);
    }
    const both = refusal(() => serviceExtras('marketplace', remoteEnv(undefined, { SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PORT_ALLOWED_CALLERS: 'marketplace' })));
    expect(both?.name).toBe('PayAdminOwnerClientConfigError');
    expect(both?.message).toMatch(/cannot both be true/);
  });
});

/** Loopback stand-in for the PLATFORM owner: verifies the signed request and answers each of the 4 ops with a synthetic, schema-valid result. */
async function startFixtureOwner(answer: (op: string) => { status: number; body: unknown }) {
  const requests: Array<{ op: string; verified: boolean; caller?: string; idempotencyKey?: string; input: unknown }> = [];
  const read = (req: IncomingMessage) => new Promise<string>((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => resolve(s)); });
  const server: Server = createServer(async (req, res) => {
    const body = await read(req);
    const path = req.url ?? '';
    const op = path.split('/').pop() ?? '';
    const v = verifyPortRequest({ headers: req.headers, method: req.method ?? 'POST', path, body, secrets: [SECRET] });
    const key = req.headers[IDEMPOTENCY_HEADER.toLowerCase()];
    requests.push({ op, verified: v.ok, caller: (v as { caller?: string }).caller, idempotencyKey: Array.isArray(key) ? key[0] : key, input: body ? JSON.parse(body) : undefined });
    const a = v.ok ? answer(op) : { status: 401, body: { code: 'BAD_SIGNATURE' } };
    res.writeHead(a.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const INBOX_ROW = {
  id: 'pwi_fixture_1', psp: 'mock', eventId: 'evt_fixture_1', eventType: 'payment.captured', paymentRef: 'pay_fixture_1', state: 'FAILED', result: null, attempts: 2,
  failureClass: null, lastError: 'OUT_OF_ORDER', replays: 0, lastReplayBy: null, lastReplayAt: null, receivedAt: '2026-12-28T09:00:00.000Z', processedAt: null, nextAttemptAt: '2026-12-28T09:05:00.000Z',
};
const OWNER_RESULTS: Record<string, unknown> = {
  payWebhookInboxList: [INBOX_ROW],
  payWebhookInboxDrain: { processed: 1, failed: 0, dead: 0 },
  pspSettingsView: [{ psp: 'mock', settings: { mode: 'mock', enabled: true }, problems: [] }],
  marketplaceCommissionRules: { market: 'EG', editorPath: '/commissions?tab=marketplace', note: 'fixture', rules: [{ id: 'mcr_fixture_1', ruleKey: 'k1', status: 'ACTIVE', version: 1, history: [{ id: 'mcr_fixture_1', version: 1 }] }] },
};

/** Nest probes these on every value provider (thenable check, lifecycle hooks), as well as Object.prototype members; none of them is Prisma use. */
const NEST_PROBES = new Set(['then', 'onModuleInit', 'onModuleDestroy', 'onApplicationBootstrap', 'beforeApplicationShutdown', 'onApplicationShutdown']);
/** Any other access to the local Prisma client is recorded and throws: in REMOTE mode the seams must not read the PLATFORM tables locally. */
const prismaTrap = () => {
  const touched: string[] = [];
  const proxy = new Proxy({}, {
    get: (_t, k) => {
      if (typeof k !== 'string' || NEST_PROBES.has(k) || k in Object.prototype) return undefined;
      touched.push(k);
      return () => { throw new Error(`local prisma ${k} used`); };
    },
  });
  return { proxy, touched };
};

describe('Q-334 T-31 REMOTE with peer URL and pair secret: the client is registered and the 4 group 4/5 seams resolve it', () => {
  const FLAG = 'SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE';
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of [FLAG, 'SEPARATION_PEER_SHARED_URL', 'SEPARATION_PORT_SECRET', 'KIORLY_PORT_TRANSPORT']) { saved[k] = process.env[k]; delete process.env[k]; }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  it('serviceExtras adds exactly one @Global PayAdminOwnerClientModule after PayOwnerPortModule, bound to the composed env', () => {
    const env = remoteEnv();
    const extras = serviceExtras('marketplace', env);
    expect(extras.map(label)).toEqual([...TODAY.slice(0, 7), `dyn:${payAdminOwnerPort.PayAdminOwnerClientModule.name}`, ...TODAY.slice(7)]);
    expect(extras.filter(isPayAdminClient)).toHaveLength(1);
    const entry = payAdminClientEntry(env)!;
    expect(entry.providers).toEqual([{ provide: payAdminOwnerPort.PAY_ADMIN_OWNER_ENV, useValue: env }]);
  });

  it('the global KIORLY_PORT_TRANSPORT=http mode (flag unset) also makes the seams remote, so the client is registered there too', () => {
    const env = { ...remoteEnv(), SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: undefined, KIORLY_PORT_TRANSPORT: 'http' };
    expect(payAdminOwnerPort.payAdminOwnerRemoteMode(env)).toBe(true);
    expect(payAdminClientEntry(env)).toBeDefined();
  });

  it('list, drain, PSP view and commission rules reach the owner over signed HTTP; 0 local Prisma reads; owner refusal is a typed 503, never local', async () => {
    let refuse = false;
    const owner = await startFixtureOwner((op) => (refuse ? { status: 403, body: { code: 'CALLER_NOT_ALLOWED' } } : { status: 200, body: { result: OWNER_RESULTS[op] } }));
    const prisma = prismaTrap();
    let mod: TestingModule | undefined;
    try {
      const env = remoteEnv(owner.url);
      const entry = payAdminClientEntry(env);
      expect(entry).toBeDefined();
      process.env[FLAG] = 'true'; // the seams read process.env, as on the booted service
      mod = await Test.createTestingModule({
        imports: [entry as never],
        providers: [PayWebhookInboxService, PspConfigService, MarketplaceCommissionService, { provide: PrismaService, useValue: prisma.proxy }, { provide: PayService, useValue: {} }],
      }).compile();
      await mod.init();
      expect(mod.get(payAdminOwnerPort.PAY_ADMIN_OWNER_CLIENT, { strict: false })).toBeInstanceOf(payAdminOwnerPort.PayAdminOwnerClient);

      const inbox = mod.get(PayWebhookInboxService);
      const psp = mod.get(PspConfigService);
      const rules = mod.get(MarketplaceCommissionService);
      expect(await inbox.list('FAILED', 10)).toEqual([INBOX_ROW]);
      expect(await inbox.drain(20)).toEqual({ processed: 1, failed: 0, dead: 0 });
      expect(await psp.view('eg')).toEqual(OWNER_RESULTS.pspSettingsView);
      expect(await rules.list('EG')).toEqual(OWNER_RESULTS.marketplaceCommissionRules);

      expect(owner.requests.map((r) => r.op)).toEqual(['payWebhookInboxList', 'payWebhookInboxDrain', 'pspSettingsView', 'marketplaceCommissionRules']);
      expect(owner.requests.every((r) => r.verified)).toBe(true);
      expect(owner.requests.map((r) => r.input)).toEqual([{ state: 'FAILED', take: 10 }, { limit: 20 }, { market: 'EG' }, { market: 'EG' }]);
      expect(owner.requests[1].idempotencyKey).toMatch(/^pay-admin-drain:/);
      expect(prisma.touched).toEqual([]);

      refuse = true;
      const before = owner.requests.length;
      const err = (await inbox.list().then(() => null, (e: unknown) => e)) as { getStatus?: () => number; getResponse?: () => Record<string, unknown> } | null;
      expect(err?.getStatus?.()).toBe(503);
      expect(err?.getResponse?.()).toMatchObject({ code: 'PAY_ADMIN_OWNER_UNAVAILABLE', port: 'pay-admin-owner', retryable: true });
      expect(owner.requests.length).toBe(before + 1);
      expect(prisma.touched).toEqual([]);
    } finally {
      await mod?.close();
      await owner.close();
    }
  });
});
