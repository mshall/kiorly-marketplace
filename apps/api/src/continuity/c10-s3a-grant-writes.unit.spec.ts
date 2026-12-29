import { ApiError } from '@kiorly/platform/common/errors';
import { CareGrantWrites } from '../common/ports/care-grant-writes';
import { ContinuityService } from './continuity.service';

/**
 * Q-308 C10 slice S3a (Marketplace): `setScopes` and `revokeDelegation` no longer write `careFamilyGrant`; each goes through the owner command client. Synthetic data only.
 * The prisma double has NO `updateMany` on `careFamilyGrant`: a local write throws, so every test below proves "no write into the kernel table" by passing.
 */
const NOW = new Date('2026-12-28T10:00:00Z');
const GRANT = { id: 'kg_1', ownerSub: 'owner-1', memberSub: 'member-1', status: 'ACTIVE', scopes: ['VISITS'], revokedAt: null, expiresAt: new Date(NOW.getTime() + 86_400_000) };

function harness(over: { writes?: Record<string, jest.Mock>; grant?: typeof GRANT | null } = {}) {
  const events: Array<Record<string, unknown>> = [];
  const careFamilyGrant = {
    findUnique: jest.fn(async () => (over.grant === undefined ? GRANT : over.grant)),
    updateMany: jest.fn(async () => { throw new Error('LOCAL careFamilyGrant.updateMany must not be called'); }),
    update: jest.fn(async () => { throw new Error('LOCAL careFamilyGrant.update must not be called'); }),
    upsert: jest.fn(async () => { throw new Error('LOCAL careFamilyGrant.upsert must not be called'); }),
  };
  const prisma = { careFamilyGrant, recordAccessEvent: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { events.push(data); return data; }) } };
  const writes = over.writes ?? {
    setScopes: jest.fn(async (_s: string, id: string, scopes: string[]) => ({ id, scopes })),
    revoke: jest.fn(async (_s: string, id: string) => ({ id, revoked: true })),
  };
  const svc = new ContinuityService(
    prisma as never, { assertEnabled: jest.fn(async () => undefined) } as never, { registerExport: () => undefined, registerAnonymizer: () => undefined } as never,
    { findMany: async () => [] } as never, {} as never, { listBySubject: async () => ({ items: [] }) } as never, writes as never,
  );
  return { svc, prisma, careFamilyGrant, writes, events };
}
const status = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as ApiError).getStatus(); } };

describe('ContinuityService.setScopes through the owner command', () => {
  it('owner narrows scopes: one owner command, no local write, access event after the owner answered', async () => {
    const h = harness();
    await expect(h.svc.setScopes('owner-1', 'kg_1', ['VISITS', 'RESULTS', 'VISITS'])).resolves.toEqual({ id: 'kg_1', scopes: ['VISITS', 'RESULTS'] });
    expect(h.writes.setScopes).toHaveBeenCalledTimes(1);
    expect(h.writes.setScopes).toHaveBeenCalledWith('owner-1', 'kg_1', ['VISITS', 'RESULTS']);
    expect(h.careFamilyGrant.updateMany).not.toHaveBeenCalled();
    expect(h.events.map((e) => e.action)).toEqual(['GRANT_CREATED']);
  });

  it('caller without a grant (not the owner) cannot write: the owner refuses 404, nothing is audited as allowed, no local write', async () => {
    const h = harness({ writes: { setScopes: jest.fn(async () => { throw new ApiError(404, 'GRANT_NOT_FOUND', 'Unknown grant'); }), revoke: jest.fn() } });
    expect(await status(h.svc.setScopes('stranger', 'kg_1', ['VISITS']))).toBe(404);
    expect(h.events).toEqual([]);
    expect(h.careFamilyGrant.updateMany).not.toHaveBeenCalled();
  });

  it('invalid scopes are refused locally (400) before any owner call', async () => {
    const h = harness();
    expect(await status(h.svc.setScopes('owner-1', 'kg_1', []))).toBe(400);
    expect(await status(h.svc.setScopes('owner-1', 'kg_1', ['NOT_A_CATEGORY']))).toBe(400);
    expect(h.writes.setScopes).not.toHaveBeenCalled();
  });

  it('owner timeout or failure is 503 and never a silent success: no access event, no local fallback write', async () => {
    const h = harness({ writes: { setScopes: jest.fn(async () => { throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); }), revoke: jest.fn() } });
    expect(await status(h.svc.setScopes('owner-1', 'kg_1', ['VISITS']))).toBe(503);
    expect(h.events).toEqual([]);
    expect(h.careFamilyGrant.updateMany).not.toHaveBeenCalled();
  });

  it('duplicate command: the same request twice is two owner commands with the same absolute scopes (idempotent), each answered the same', async () => {
    const h = harness();
    const a = await h.svc.setScopes('owner-1', 'kg_1', ['VISITS']);
    const b = await h.svc.setScopes('owner-1', 'kg_1', ['VISITS']);
    expect(a).toEqual(b);
    expect(h.writes.setScopes.mock.calls.map((c) => (c as unknown[]).slice(0, 3))).toEqual([['owner-1', 'kg_1', ['VISITS']], ['owner-1', 'kg_1', ['VISITS']]]);
  });
});

describe('ContinuityService.revokeDelegation through the owner command', () => {
  it('owner revokes: one owner command with the caller as subject, REVOKED answer, no local write, access event as SELF', async () => {
    const h = harness();
    await expect(h.svc.revokeDelegation('owner-1', 'kg_1')).resolves.toEqual({ id: 'kg_1', status: 'REVOKED' });
    expect(h.writes.revoke).toHaveBeenCalledWith('owner-1', 'kg_1');
    expect(h.careFamilyGrant.updateMany).not.toHaveBeenCalled();
    expect(h.events.map((e) => [e.action, e.actorRole])).toEqual([['GRANT_REVOKED', 'SELF']]);
  });

  it('the grant member may revoke too (DELEGATE audit), still through the owner', async () => {
    const h = harness();
    await h.svc.revokeDelegation('member-1', 'kg_1');
    expect(h.writes.revoke).toHaveBeenCalledWith('member-1', 'kg_1');
    expect(h.events.map((e) => e.actorRole)).toEqual(['DELEGATE']);
  });

  it('caller without a grant (neither owner nor member) cannot write: 404, no owner command, no local write, no access event', async () => {
    const h = harness();
    expect(await status(h.svc.revokeDelegation('stranger', 'kg_1'))).toBe(404);
    expect(await status(harness({ grant: null }).svc.revokeDelegation('owner-1', 'kg_missing'))).toBe(404);
    expect(h.writes.revoke).not.toHaveBeenCalled();
    expect(h.careFamilyGrant.updateMany).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('owner refusal keeps its status and writes no allowed access event; owner timeout or failure is 503, no local fallback', async () => {
    const refused = harness({ writes: { setScopes: jest.fn(), revoke: jest.fn(async () => { throw new ApiError(404, 'GRANT_NOT_FOUND', 'Unknown grant'); }) } });
    expect(await status(refused.svc.revokeDelegation('owner-1', 'kg_1'))).toBe(404);
    const down = harness({ writes: { setScopes: jest.fn(), revoke: jest.fn(async () => { throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); }) } });
    expect(await status(down.svc.revokeDelegation('owner-1', 'kg_1'))).toBe(503);
    expect([...refused.events, ...down.events]).toEqual([]);
    expect(refused.careFamilyGrant.updateMany).not.toHaveBeenCalled();
    expect(down.careFamilyGrant.updateMany).not.toHaveBeenCalled();
  });

  it('duplicate command: revoking an already revoked grant is REVOKED again (the owner answers revoked:false), still no local write', async () => {
    const h = harness({ writes: { setScopes: jest.fn(), revoke: jest.fn(async (_s: string, id: string) => ({ id, revoked: false })) } });
    await expect(h.svc.revokeDelegation('owner-1', 'kg_1')).resolves.toEqual({ id: 'kg_1', status: 'REVOKED' });
    await expect(h.svc.revokeDelegation('owner-1', 'kg_1')).resolves.toEqual({ id: 'kg_1', status: 'REVOKED' });
    expect(h.careFamilyGrant.updateMany).not.toHaveBeenCalled();
  });
});

describe('ContinuityService wiring', () => {
  it('the Nest container injects the CareGrantWrites class (a Pick or interface type would erase to Object and fall back to a client without PortClients)', () => {
    const types = Reflect.getMetadata('design:paramtypes', ContinuityService) as unknown[];
    expect(types[6]).toBe(CareGrantWrites);
  });
});
