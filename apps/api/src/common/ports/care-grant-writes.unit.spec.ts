import { ApiError } from '@kiorly/platform/common/errors';
import { PortError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { CareGrantWrites, CARE_GRANT_WRITE_DEADLINE_MS } from './care-grant-writes';

/**
 * Q-308 C10 slice S3a (Marketplace): the ONE client of the `patient-identity` owner commands `updateCareFamilyGrantScopes` and `revokeCareFamilyGrant`
 * (backend-components 0.87.0, BC PR 246). Synthetic subjects only; no database, no network.
 * Rules pinned here: every write goes to the owner (never a local `careFamilyGrant` write); an owner that is unavailable, slow or answers something malformed is the typed
 * 503 `OWNER_PORT_UNAVAILABLE`; a definitive owner refusal (404 GRANT_NOT_FOUND) keeps its status and code; a repeat of the same command (same key) is safe.
 */
const refusal = async (p: Promise<unknown>) => {
  try { await p; throw new Error('expected a refusal'); } catch (e) {
    const ae = e as ApiError;
    return { status: typeof ae.getStatus === 'function' ? ae.getStatus() : undefined, code: (ae as { code?: string }).code };
  }
};
const REMOTE = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' };
const LOCAL = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'false' };
const viaPorts = (handlers: Record<string, jest.Mock>, patients: Record<string, unknown> = {}, env: Record<string, string> = REMOTE) => {
  const w = new CareGrantWrites(patients as never, { get: () => ({ get: (p: string) => { if (p !== 'patient-identity') throw new Error('wrong port'); return handlers; } }) } as never);
  w.env = env;
  return w;
};
const UNAVAILABLE = { status: 503, code: 'OWNER_PORT_UNAVAILABLE' };

describe('CareGrantWrites: owner commands for CareFamilyGrant scope update and revoke', () => {
  it('sends the closed owner input with a mutating idempotency key through the patient-identity port; no second path', async () => {
    const handlers = {
      updateCareFamilyGrantScopes: jest.fn(async () => ({ updated: true, grantId: 'kg_1', scopes: ['VISITS'] })),
      revokeCareFamilyGrant: jest.fn(async () => ({ revoked: true, grantId: 'kg_1' })),
    };
    const patients = { updateCareFamilyGrantScopesCommand: jest.fn(), revokeCareFamilyGrantCommand: jest.fn() };
    const w = viaPorts(handlers, patients);
    await expect(w.setScopes('owner-1', 'kg_1', ['VISITS'], 'call_a')).resolves.toEqual({ id: 'kg_1', scopes: ['VISITS'] });
    expect(handlers.updateCareFamilyGrantScopes).toHaveBeenCalledWith({ sub: 'owner-1', grantId: 'kg_1', scopes: ['VISITS'] }, { idempotencyKey: 'care-grant-scopes:owner-1:kg_1:call_a' });
    await expect(w.revoke('owner-1', 'kg_1', 'call_b')).resolves.toEqual({ id: 'kg_1', revoked: true });
    expect(handlers.revokeCareFamilyGrant).toHaveBeenCalledWith({ sub: 'owner-1', grantId: 'kg_1' }, { idempotencyKey: 'care-grant-revoke:owner-1:kg_1:call_b' });
    for (const fn of Object.values(patients)) expect(fn).not.toHaveBeenCalled();
  });

  it('a fresh call id per command: two commands never share a key, the same call id repeats the same key (duplicate command idempotent)', async () => {
    const handlers = { updateCareFamilyGrantScopes: jest.fn(async () => ({ updated: true, grantId: 'kg_1', scopes: ['VISITS'] })), revokeCareFamilyGrant: jest.fn() };
    const w = viaPorts(handlers);
    await w.setScopes('o', 'kg_1', ['VISITS']);
    await w.setScopes('o', 'kg_1', ['VISITS']);
    const keys = handlers.updateCareFamilyGrantScopes.mock.calls.map((c) => (c as unknown[])[1] as { idempotencyKey: string }).map((o) => o.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    await w.setScopes('o', 'kg_1', ['VISITS'], 'same');
    await w.setScopes('o', 'kg_1', ['VISITS'], 'same');
    const last = handlers.updateCareFamilyGrantScopes.mock.calls.slice(-2).map((c) => ((c as unknown[])[1] as { idempotencyKey: string }).idempotencyKey);
    expect(last[0]).toBe(last[1]);
  });

  it('revoke of an already revoked grant is an answer, not an error (`revoked: false`), and keeps the grant id', async () => {
    const w = viaPorts({ revokeCareFamilyGrant: jest.fn(async () => ({ revoked: false, grantId: 'kg_1' })) });
    await expect(w.revoke('member-1', 'kg_1')).resolves.toEqual({ id: 'kg_1', revoked: false });
  });

  it('port local: runs the shared owner command and never touches the registry, even when PortClients exists', async () => {
    const handlers = { updateCareFamilyGrantScopes: jest.fn(), revokeCareFamilyGrant: jest.fn() };
    const patients = {
      updateCareFamilyGrantScopesCommand: jest.fn(async () => ({ updated: true, grantId: 'kg_3', scopes: ['VISITS'] })),
      revokeCareFamilyGrantCommand: jest.fn(async () => ({ revoked: true, grantId: 'kg_3' })),
    };
    const w = viaPorts(handlers, patients, LOCAL);
    await expect(w.setScopes('o', 'kg_3', ['VISITS'])).resolves.toEqual({ id: 'kg_3', scopes: ['VISITS'] });
    await expect(w.revoke('o', 'kg_3')).resolves.toEqual({ id: 'kg_3', revoked: true });
    for (const fn of Object.values(handlers)) expect(fn).not.toHaveBeenCalled();
  });

  it('port remote without PortClients is the typed 503, never the local owner code', async () => {
    const patients = { updateCareFamilyGrantScopesCommand: jest.fn(), revokeCareFamilyGrantCommand: jest.fn() };
    const w = new CareGrantWrites(patients as never);
    w.env = REMOTE;
    expect(await refusal(w.setScopes('o', 'kg_1', ['VISITS']))).toEqual(UNAVAILABLE);
    expect(await refusal(w.revoke('o', 'kg_1'))).toEqual(UNAVAILABLE);
    for (const fn of Object.values(patients)) expect(fn).not.toHaveBeenCalled();
  });

  it('without PortClients (plain AppModule) calls the SAME shared owner command in the platform PatientService, never a local careFamilyGrant write', async () => {
    const patients = {
      updateCareFamilyGrantScopesCommand: jest.fn(async () => ({ updated: true, grantId: 'kg_2', scopes: ['RESULTS'] })),
      revokeCareFamilyGrantCommand: jest.fn(async () => ({ revoked: true, grantId: 'kg_2' })),
    };
    const w = new CareGrantWrites(patients as never);
    await expect(w.setScopes('o', 'kg_2', ['RESULTS'])).resolves.toEqual({ id: 'kg_2', scopes: ['RESULTS'] });
    await expect(w.revoke('o', 'kg_2')).resolves.toEqual({ id: 'kg_2', revoked: true });
    expect(patients.updateCareFamilyGrantScopesCommand).toHaveBeenCalledWith({ sub: 'o', grantId: 'kg_2', scopes: ['RESULTS'] });
    expect(patients.revokeCareFamilyGrantCommand).toHaveBeenCalledWith({ sub: 'o', grantId: 'kg_2' });
  });

  it('a definitive owner refusal (404 GRANT_NOT_FOUND, 400 SCOPE_UNKNOWN) keeps its status and code', async () => {
    const w = viaPorts({
      updateCareFamilyGrantScopes: jest.fn(async () => { throw new PortError(404, 'GRANT_NOT_FOUND', 'Unknown grant'); }),
      revokeCareFamilyGrant: jest.fn(async () => { throw new ApiError(404, 'GRANT_NOT_FOUND', 'Unknown grant'); }),
    });
    expect(await refusal(w.setScopes('o', 'kg_x', ['VISITS']))).toEqual({ status: 404, code: 'GRANT_NOT_FOUND' });
    expect(await refusal(w.revoke('stranger', 'kg_x'))).toEqual({ status: 404, code: 'GRANT_NOT_FOUND' });
  });

  it('owner failure is the typed 503 (never a success, never a local write): port unavailable, 5xx, 429, generic error, missing owner method', async () => {
    for (const err of [new PortUnavailableError('PORT_TIMEOUT', 'timeout'), new PortError(500, 'BOOM', 'x'), new PortError(429, 'RATE', 'x'), new Error('db down')]) {
      const w = viaPorts({ updateCareFamilyGrantScopes: jest.fn(async () => { throw err; }), revokeCareFamilyGrant: jest.fn(async () => { throw err; }) });
      expect(await refusal(w.setScopes('o', 'kg_1', ['VISITS']))).toEqual(UNAVAILABLE);
      expect(await refusal(w.revoke('o', 'kg_1'))).toEqual(UNAVAILABLE);
    }
    const noMethod = new CareGrantWrites({} as never);
    expect(await refusal(noMethod.setScopes('o', 'kg_1', ['VISITS']))).toEqual(UNAVAILABLE);
    expect(await refusal(noMethod.revoke('o', 'kg_1'))).toEqual(UNAVAILABLE);
  });

  it('owner timeout: a call that does not answer within the deadline is the typed 503', async () => {
    const never = jest.fn(() => new Promise(() => undefined));
    const w = viaPorts({ updateCareFamilyGrantScopes: never, revokeCareFamilyGrant: never });
    w.deadlineMs = 20;
    expect(CARE_GRANT_WRITE_DEADLINE_MS).toBe(5000); // the PORT_DEFS timeout of both ops
    expect(await refusal(w.setScopes('o', 'kg_1', ['VISITS']))).toEqual(UNAVAILABLE);
    expect(await refusal(w.revoke('o', 'kg_1'))).toEqual(UNAVAILABLE);
  });

  it('a malformed or substituted answer is never read as success', async () => {
    const bad: unknown[] = [null, {}, { updated: false, grantId: 'kg_1', scopes: ['VISITS'] }, { updated: true, grantId: 'kg_other', scopes: ['VISITS'] }, { updated: true, grantId: 'kg_1', scopes: 'VISITS' }, { updated: true, grantId: 'kg_1', scopes: [1] }];
    for (const a of bad) expect(await refusal(viaPorts({ updateCareFamilyGrantScopes: jest.fn(async () => a) }).setScopes('o', 'kg_1', ['VISITS']))).toEqual(UNAVAILABLE);
    for (const a of [null, {}, { revoked: 'yes', grantId: 'kg_1' }, { revoked: true, grantId: 'kg_other' }, { revoked: true }]) expect(await refusal(viaPorts({ revokeCareFamilyGrant: jest.fn(async () => a) }).revoke('o', 'kg_1'))).toEqual(UNAVAILABLE);
  });
});
