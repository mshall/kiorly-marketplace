import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';
import type { TokenVerifier } from './token-verifier';
import type { AuthSessionService } from './auth-session.service';

const IN_ONE_HOUR = () => new Date(Date.now() + 3_600_000);
const grant = (over: Record<string, unknown> = {}) => ({
  id: 'g1', grantedRoles: ['finance'], expiresAt: IN_ONE_HOUR(), scopeProduct: null, scopeMarket: null, scopeVertical: null, scopeOrgId: null, ...over,
});

function harness(payload: Record<string, unknown>, findMany: jest.Mock, headers: Record<string, string> = {}) {
  const reflector = { getAllAndOverride: () => undefined } as unknown as Reflector;
  const verifier = { verifyAccess: jest.fn().mockResolvedValue(payload) } as unknown as TokenVerifier;
  const sessions = { isRevoked: jest.fn(), touch: jest.fn() } as unknown as AuthSessionService;
  const prisma = { controlCenterJitGrant: { findMany } };
  const guard = new JwtAuthGuard(reflector, verifier, sessions, prisma as never);
  const req: Record<string, unknown> = { headers: { authorization: 'Bearer t', ...headers } };
  const ctx = {
    getHandler: () => function handler() { /* no route metadata */ },
    getClass: () => class Ctl {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { run: () => guard.canActivate(ctx), req };
}

describe('JwtAuthGuard Control Center JIT lookup (P0 §9.6)', () => {
  it('never queries the JIT table for patient or provider tokens', async () => {
    for (const roles of [['patient'], ['provider'], ['provider', 'patient'], []]) {
      const findMany = jest.fn().mockResolvedValue([grant()]);
      const h = harness({ sub: `p-${roles.join('-') || 'none'}`, kx_roles: roles }, findMany);
      await expect(h.run()).resolves.toBe(true);
      expect(findMany).not.toHaveBeenCalled();
      expect((h.req.user as { roles: string[] }).roles).toEqual(roles);
    }
  });

  it('merges an ACTIVE grant into an internal-role token and caches the lookup', async () => {
    const findMany = jest.fn().mockResolvedValue([grant()]);
    const h = harness({ sub: 'admin-merge', kx_roles: ['ops_admin'] }, findMany);
    await h.run();
    expect((h.req.user as { roles: string[] }).roles).toEqual(['ops_admin', 'finance']);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ granteeSub: 'admin-merge', status: 'ACTIVE', revokedAt: null });
    await h.run();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('a lookup failure grants nothing (fail closed) and is not cached', async () => {
    const findMany = jest.fn().mockRejectedValue(new Error('db down'));
    const h = harness({ sub: 'admin-dbdown', kx_roles: ['ops_admin'] }, findMany);
    await expect(h.run()).resolves.toBe(true);
    expect((h.req.user as { roles: string[] }).roles).toEqual(['ops_admin']);
    findMany.mockResolvedValue([grant()]);
    await h.run();
    expect((h.req.user as { roles: string[] }).roles).toEqual(['ops_admin', 'finance']);
  });

  it('does not apply a grant scoped to another market', async () => {
    const findMany = jest.fn().mockResolvedValue([grant({ scopeMarket: 'SA' })]);
    const h = harness({ sub: 'admin-sa', kx_roles: ['ops_admin'] }, findMany);
    await h.run();
    expect((h.req.user as { roles: string[] }).roles).toEqual(['ops_admin']);
  });
});
