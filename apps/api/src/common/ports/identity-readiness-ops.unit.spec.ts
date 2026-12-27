import { ApiError } from '@kiorly/platform/common/errors';
import { PortError, PortNotWiredError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { IdentityReadinessOps } from './identity-readiness-ops';

/**
 * AH-C2 P12-28-E W3 S1 (V22.5 CP-14): the Marketplace client of the `patient-identity` `identityDowngraded` read op (backend-components 0.75.0, BC PR 227 `03d31000cb`).
 * Synthetic subjects only; no database, no network. Fail closed: an unavailable owner is the typed 503 OWNER_PORT_UNAVAILABLE, never `false` ("not downgraded");
 * a definitive owner refusal keeps its status and code; a malformed answer is never read as a default.
 */
const refusal = async (p: Promise<unknown>) => {
  try { await p; throw new Error('expected a refusal'); } catch (e) {
    const ae = e as ApiError;
    const status = typeof ae.getStatus === 'function' ? ae.getStatus() : undefined;
    return { status, code: (ae as { code?: string }).code, body: status !== undefined ? (ae.getResponse() as Record<string, unknown>) : undefined };
  }
};
const viaPorts = (handlers: Record<string, jest.Mock>, prisma: unknown = {}) =>
  new IdentityReadinessOps(prisma as never, { get: () => ({ get: (p: string) => { if (p !== 'patient-identity') throw new Error('wrong port'); return handlers; } }) } as never);
const UNAVAILABLE = { status: 503, code: 'OWNER_PORT_UNAVAILABLE' };
const SYNTH_VERIFIED_AT = new Date(Date.now() - 3_600_000).toISOString();
const evidenceRow = (kind: string, over: Record<string, unknown> = {}) => ({
  evidenceId: 'SYNTH-E1', kupid: 'KUP-SYNTH-1', kind, sourceRef: 'src-synth-active', method: 'synthetic_method', verifierSub: 'prac-synth-1',
  holderBound: false, verifiedAt: SYNTH_VERIFIED_AT, validUntil: null, revokedAt: null, ...over,
});
/** In-memory stand-in for the owner PrismaService: answer the three SELECT shapes of `identityDowngradedForSubject` (subject -> master, evidence count, ACTIVE-source evidence). */
const fakeOwnerDb = (data: { masters?: Array<{ kupid: string; status: string }>; evidence?: Array<Record<string, unknown>> }) => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const $queryRaw = jest.fn(async (q: unknown) => {
    const sql = q as { sql: string; values: unknown[] };
    calls.push({ sql: sql.sql, values: sql.values });
    if (sql.sql.includes('JOIN "EmpiMaster"')) return data.masters ?? [];
    if (sql.sql.includes('SELECT count(*)::int AS n FROM "EmpiEvidence"')) return [{ n: (data.evidence ?? []).length }];
    if (sql.sql.includes('JOIN "EmpiVerifierSource"')) return data.evidence ?? [];
    throw new Error('unexpected owner SQL');
  });
  return { prisma: { $queryRaw }, $queryRaw, calls };
};

describe('IdentityReadinessOps: the one client for the subject-only identityDowngraded readiness read', () => {
  it('uses the patient-identity port when the process has PortClients and sends ONLY { sub }, never a tx/db handle or EMPI field; returns the owner boolean', async () => {
    const handlers: Record<string, jest.Mock> = { identityDowngraded: jest.fn(async () => ({ downgraded: true })) };
    const prisma = { $queryRaw: jest.fn(async () => { throw new Error('the local owner path must not run when the port answered'); }) };
    const o = viaPorts(handlers, prisma);
    await expect(o.identityDowngraded('sub_synth_1')).resolves.toBe(true);
    expect(handlers.identityDowngraded).toHaveBeenCalledTimes(1);
    expect(handlers.identityDowngraded).toHaveBeenCalledWith({ sub: 'sub_synth_1' });
    expect(Object.keys(handlers.identityDowngraded.mock.calls[0]![0] as unknown as object)).toEqual(['sub']);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    handlers.identityDowngraded.mockResolvedValueOnce({ downgraded: false });
    await expect(o.identityDowngraded('sub_synth_2')).resolves.toBe(false);
  });

  it('without PortClients (plain AppModule) calls the same SHARED owner code identityDowngradedRead(prisma, { sub }), never a local EMPI delegate read', async () => {
    const owner = require('@kiorly/platform/patient/patient-public') as { identityDowngradedRead: (...a: unknown[]) => Promise<{ downgraded: boolean }> };
    const spy = jest.spyOn(owner, 'identityDowngradedRead').mockResolvedValueOnce({ downgraded: true });
    const o = new IdentityReadinessOps({} as never); // no ModuleRef at all
    try {
      await expect(o.identityDowngraded('sub_synth_1')).resolves.toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({}, { sub: 'sub_synth_1' });
    } finally { spy.mockRestore(); }
  });

  it('in-process owner code: unknown subject -> false (one read), SUSPENDED master -> true (short-circuit), never verified -> false, IA3 evidence -> false, weak evidence -> true', async () => {
    const none = fakeOwnerDb({ masters: [] });
    await expect(new IdentityReadinessOps(none.prisma as never).identityDowngraded('sub_synth_unknown')).resolves.toBe(false);
    expect(none.$queryRaw).toHaveBeenCalledTimes(1);
    const suspended = fakeOwnerDb({ masters: [{ kupid: 'KUP-SYNTH-S', status: 'SUSPENDED' }], evidence: [evidenceRow('document_examined')] });
    await expect(new IdentityReadinessOps(suspended.prisma as never).identityDowngraded('sub_synth_s')).resolves.toBe(true);
    expect(suspended.$queryRaw).toHaveBeenCalledTimes(1);
    const never = fakeOwnerDb({ masters: [{ kupid: 'KUP-SYNTH-N', status: 'ACTIVE' }], evidence: [] });
    await expect(new IdentityReadinessOps(never.prisma as never).identityDowngraded('sub_synth_n')).resolves.toBe(false);
    const clear = fakeOwnerDb({ masters: [{ kupid: 'KUP-SYNTH-IA3', status: 'ACTIVE' }], evidence: [evidenceRow('document_examined', { kupid: 'KUP-SYNTH-IA3' })] });
    await expect(new IdentityReadinessOps(clear.prisma as never).identityDowngraded('sub_synth_ia3')).resolves.toBe(false);
    const weak = fakeOwnerDb({ masters: [{ kupid: 'KUP-SYNTH-WEAK', status: 'ACTIVE' }], evidence: [evidenceRow('document_captured', { kupid: 'KUP-SYNTH-WEAK' })] });
    await expect(new IdentityReadinessOps(weak.prisma as never).identityDowngraded('sub_synth_weak')).resolves.toBe(true);
    const revoked = fakeOwnerDb({ masters: [{ kupid: 'KUP-SYNTH-REV', status: 'ACTIVE' }], evidence: [evidenceRow('document_examined', { kupid: 'KUP-SYNTH-REV', revokedAt: SYNTH_VERIFIED_AT })] });
    await expect(new IdentityReadinessOps(revoked.prisma as never).identityDowngraded('sub_synth_rev')).resolves.toBe(true);
  });

  it('a process with neither PortClients nor a usable owner binding fails closed (typed 503, never a permissive false)', async () => {
    const o = new IdentityReadinessOps(undefined as never, { get: () => { throw new Error('no PortClients provider'); } } as never);
    expect(await refusal(o.identityDowngraded('sub_synth_1'))).toMatchObject(UNAVAILABLE);
  });
});

describe('IdentityReadinessOps: the owner answer is checked; a missing, widened or malformed answer is the typed 503', () => {
  it.each([null, undefined, {}, { downgraded: 'true' }, { downgraded: 1 }, { downgraded: null }, { downgraded: false, kupid: 'KUP-SYNTH-1' }, true, 'false', [], [{ downgraded: false }]])(
    'refuses %j as OWNER_PORT_UNAVAILABLE BAD_RESPONSE', async (raw) => {
      const got = await refusal(viaPorts({ identityDowngraded: jest.fn(async () => raw) }).identityDowngraded('sub_synth_1'));
      expect(got).toMatchObject(UNAVAILABLE);
      expect(got.body).toMatchObject({ port: 'patient-identity', reason: 'BAD_RESPONSE' });
    });
  it('accepts exactly { downgraded: boolean }', async () => {
    await expect(viaPorts({ identityDowngraded: jest.fn(async () => ({ downgraded: false })) }).identityDowngraded('sub_synth_1')).resolves.toBe(false);
    await expect(viaPorts({ identityDowngraded: jest.fn(async () => ({ downgraded: true })) }).identityDowngraded('sub_synth_1')).resolves.toBe(true);
  });
});

describe('IdentityReadinessOps: owner failures are fail-closed', () => {
  it('an unavailable owner (timeout, circuit open, port not wired, 5xx/504) is the typed 503 OWNER_PORT_UNAVAILABLE on every failure mode', async () => {
    for (const err of [new PortUnavailableError('PORT_TIMEOUT'), new PortNotWiredError('patient-identity', 'identityDowngraded'), new PortError(502, 'BAD_GATEWAY', 'upstream'), new PortError(504, 'TIMEOUT', 'slow')]) {
      const got = await refusal(viaPorts({ identityDowngraded: jest.fn(async () => { throw err; }) }).identityDowngraded('sub_synth_1'));
      expect(got).toMatchObject(UNAVAILABLE);
      expect(got.body).toMatchObject({ port: 'patient-identity' });
      expect(typeof got.body?.reason).toBe('string');
    }
  });

  it('an unreadable in-process owner (unexpected read error, undefined binding) is the typed 503, never false and never a generic 500', async () => {
    const { prisma } = fakeOwnerDb({});
    prisma.$queryRaw.mockRejectedValueOnce(new Error('connection refused'));
    const got = await refusal(new IdentityReadinessOps(prisma as never).identityDowngraded('sub_synth_1'));
    expect(got).toMatchObject(UNAVAILABLE);
    expect(got.body).toMatchObject({ port: 'patient-identity', reason: 'OWNER_ERROR' });
  });

  it('a definitive owner refusal (4xx) keeps its status and code: a bad subject is INVALID_INPUT 400, never "not downgraded"', async () => {
    const fromPort = await refusal(viaPorts({ identityDowngraded: jest.fn(async () => { throw new PortError(400, 'INVALID_INPUT', 'bad'); }) }).identityDowngraded('sub_synth_1'));
    expect(fromPort).toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    const db = fakeOwnerDb({});
    const inProcess = await refusal(new IdentityReadinessOps(db.prisma as never).identityDowngraded('   '));
    expect(inProcess).toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    expect(db.$queryRaw).not.toHaveBeenCalled(); // the owner validates the subject before any read
  });

  it('retryable 4xx (408, 425, 429) from the owner reads as unavailable: the caller retries, never a silent answer', async () => {
    for (const status of [408, 425, 429]) {
      const got = await refusal(viaPorts({ identityDowngraded: jest.fn(async () => { throw new PortError(status, 'RETRY', 'try again'); }) }).identityDowngraded('sub_synth_1'));
      expect(got).toMatchObject(UNAVAILABLE);
    }
  });
});
