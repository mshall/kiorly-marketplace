import { PortError, PortUnavailableError, OwnerPortRemote, remoteZoneReader, createLocalScopedZoneReader } from '@kiorly/platform/service-ports/service-ports-public';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { PersonaService } from './persona.service';
import { ProviderIdentityService } from './provider-identity.service';
import { ProviderTransitionService } from './provider-transition.service';
import { OffboardingRelationshipRevoker } from './offboarding-relationship-revoke';

/**
 * AH-C2 P12-14 (tests only) — fail-closed matrix for the 4 Marketplace sites converted by PR 631 (P12-13b):
 *   M1/M2  PersonaService.grants          reads IdentityRelationship through ZoneReads (scoped ENTITY_SET)
 *   M3     ProviderIdentityService.siteDecision   reads IdentityRelationship through ZoneReads (scoped ENTITY_SET)
 *   M4     ProviderTransitionService.takeEffect -> OffboardingRelationshipRevoker -> patient-identity.offboardingRevokeRelationships
 *
 * Same five conditions as the PR 629 matrix (`p12-14-guardian-failclosed-matrix.unit.spec.ts`):
 *   ownerDown        remote port cannot answer (PORT_NETWORK) -> 503 OWNER_PORT_UNAVAILABLE / 503 PORT_NETWORK (M4) before any write
 *   ownerSlow        remote port exceeded its deadline (PORT_TIMEOUT) -> 503 OWNER_PORT_UNAVAILABLE / 503 PORT_TIMEOUT (M4) before any write
 *   staleAnswer      the owner's signed-request window is stale (401 STALE_TIMESTAMP) -> typed 401 (M1-M3) / 503 OWNER_PORT_UNAVAILABLE (M4);
 *                    a stale snapshot row outside the caller's ENTITY_SET is refused too (see the local scope row below)
 *   wrongSubject     a row naming another subject than the requested practitioner/account is refused whole with 403 TENANT_SCOPE_MISMATCH
 *                    (local reader policy `enforceEntitySetScope`); M4: the owner's 403 TENANT_SCOPE_MISMATCH aborts before the local tx
 *   replayedRequest  the owner refuses a replayed signed request (409 REPLAYED) -> typed 409 (M1-M3) / 503 OWNER_PORT_UNAVAILABLE (M4), no tx
 *
 * M1-M3 remote failures go through the REAL `OwnerPortRemote` + `remoteZoneReader` mapping (`ownerPortHttpError`), wired on a real
 * `ZoneReads`; wrong-subject goes through the REAL local scoped-reader policy (`createLocalScopedZoneReader`). M4 goes through the REAL
 * `OffboardingRelationshipRevoker` (remote mode, chunked) and real `ProviderTransitionService`. Synthetic ids only; no database, no network.
 */
const AT = new Date('2026-12-27T00:00:00.000Z');
const REL = (over: Record<string, unknown> = {}) => ({
  id: 'rel1', type: 'MEMBER_OF', sourceKind: 'ACCOUNT', sourceId: 'sub-1', targetKind: 'ORGANIZATION', targetId: 'org-1',
  branchId: 'br-1', allBranches: false, permissions: [], restrictions: null, status: 'ACTIVE',
  validFrom: new Date('2026-01-01T00:00:00.000Z'), validTo: new Date('2027-01-01T00:00:00.000Z'), evidenceRef: null, ...over,
});
type Outcome = { kind: 'refused'; status: number | undefined; code: string | undefined } | { kind: 'unexpected-success'; value: unknown };
const refusalOf = (e: unknown): Outcome => {
  const ae = e as { getStatus?: () => number; status?: number; code?: string; getResponse?: () => unknown };
  const body = typeof ae.getResponse === 'function' ? (ae.getResponse() as { code?: string } | undefined) : undefined;
  return { kind: 'refused', status: typeof ae.getStatus === 'function' ? ae.getStatus() : ae.status, code: ae.code ?? body?.code };
};
const refused = async (p: Promise<unknown>): Promise<Outcome> => { try { return { kind: 'unexpected-success', value: await p }; } catch (e) { return refusalOf(e); } };
type Condition = 'ownerDown' | 'ownerSlow' | 'staleAnswer' | 'wrongSubject' | 'replayedRequest';
const CONDITIONS: Condition[] = ['ownerDown', 'ownerSlow', 'staleAnswer', 'wrongSubject', 'replayedRequest'];

/** Transport outcome of the signed read port (`owner-read-platform.zoneRead`) for each condition. */
const transport = (condition: Condition) => ({
  call: jest.fn(async () => {
    if (condition === 'ownerDown') throw new PortUnavailableError('PORT_NETWORK', 'owner unreachable');
    if (condition === 'ownerSlow') throw new PortUnavailableError('PORT_TIMEOUT', 'owner exceeded the deadline');
    if (condition === 'staleAnswer') throw new PortError(401, 'STALE_TIMESTAMP', 'the signed request timestamp is stale');
    if (condition === 'replayedRequest') throw new PortError(409, 'REPLAYED', 'the signed request nonce was already used');
    throw new Error('wrongSubject is driven through the local scoped-reader policy, not the transport');
  }),
});
/** Real `ZoneReads` with the real remote scoped reader over a real `OwnerPortRemote` mapping a scripted transport. */
const remoteZoneReads = (condition: Condition): ZoneReads => {
  const zr = new ZoneReads();
  const remote = new OwnerPortRemote(transport(condition) as never);
  zr.provide('IdentityRelationship', remoteZoneReader(remote, 'IdentityRelationship') as never);
  return zr;
};
/** Real `ZoneReads` with the real local scoped reader policy over a fake Prisma returning the given rows. */
const localZoneReads = (rows: unknown[]): ZoneReads => {
  const zr = new ZoneReads();
  zr.provide('IdentityRelationship', createLocalScopedZoneReader({ identityRelationship: { findMany: jest.fn(async () => rows) } } as never) as never);
  return zr;
};

function noDelegatePrisma(extra: Record<string, unknown> = {}) {
  const directCalls: string[] = [];
  const proxy = new Proxy({ ...extra } as Record<string, unknown>, {
    get(target, prop: string) { if (prop === 'identityRelationship') { directCalls.push(prop); throw new Error('DIRECT_DELEGATE_USED'); } return target[prop]; },
  });
  return { proxy, directCalls };
}

const EMPTY_OUTCOME = { kind: 'refused', status: 403, code: 'TENANT_SCOPE_MISMATCH' } as const;
const REFUSED_503 = { kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' } as const;
const STALE_401 = { kind: 'refused', status: 401, code: 'STALE_TIMESTAMP' } as const;
const REPLAYED_409 = { kind: 'refused', status: 409, code: 'REPLAYED' } as const;

type Row = { id: string; expected: Record<Condition, Outcome>; run: (condition: Condition) => Promise<Outcome> };
const rows: Row[] = [];

// ── M1/M2: PersonaService.grants (two scoped reads: ACCOUNT rels by sub, then PRACTITIONER rels by practitioner id) ─────
rows.push({
  id: 'M1/M2 persona.grants',
  expected: { ownerDown: REFUSED_503, ownerSlow: REFUSED_503, staleAnswer: STALE_401, wrongSubject: EMPTY_OUTCOME, replayedRequest: REPLAYED_409 },
  run: async (condition) => {
    const zoneReads = condition === 'wrongSubject'
      ? localZoneReads([REL({ id: 'stale', sourceKind: 'ACCOUNT', sourceId: 'sub-other', targetId: 'org-other' })]) // a row for another subject
      : remoteZoneReads(condition);
    const providerOwned = { registryPractitioner: { findFirst: jest.fn(async () => null) } };
    const { proxy: prisma, directCalls } = noDelegatePrisma();
    const svc: any = new PersonaService(prisma as never, providerOwned as never, zoneReads as never);
    const out = await refused(svc.grants({ sub: 'sub-1', roles: [], clientId: 'c1' }, AT));
    expect(directCalls).toEqual([]); // never a direct identityRelationship delegate fallback
    return out;
  },
});

// ── M3: ProviderIdentityService.siteDecision (one scoped read for the practitioner) ─────────────────────────────────
rows.push({
  id: 'M3 provider-identity.siteDecision',
  expected: { ownerDown: REFUSED_503, ownerSlow: REFUSED_503, staleAnswer: STALE_401, wrongSubject: EMPTY_OUTCOME, replayedRequest: REPLAYED_409 },
  run: async (condition) => {
    const zoneReads = condition === 'wrongSubject'
      ? localZoneReads([REL({ id: 'stale', sourceKind: 'PRACTITIONER', sourceId: 'prac-other', targetId: 'fac-1' })]) // a row for another practitioner
      : remoteZoneReads(condition);
    const { proxy: prisma, directCalls } = noDelegatePrisma({
      identityCredential: { findMany: async () => [] },
      pv2PublicationConsent: { findUnique: async () => null },
    });
    const providerOwned = { registryFacility: { findUnique: async () => ({ id: 'fac-1', market: 'EG', status: 'ACTIVE', organizationId: 'org-1' }) } };
    const providerAccess = {
      registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', status: 'ACTIVE' }) }),
      registryAffiliation: () => ({ findFirst: async () => null }),
    };
    const svc: any = new ProviderIdentityService(prisma as never, providerOwned as never, providerAccess as never, zoneReads as never, undefined);
    const out = await refused(svc.siteDecision('prac-1', 'fac-1', AT));
    expect(directCalls).toEqual([]);
    return out;
  },
});

// ── M4: ProviderTransitionService.takeEffect -> OffboardingRelationshipRevoker (remote signed port) ─────────────────
const M4_REFUSALS: Record<Exclude<Condition, 'wrongSubject'>, { status: number; code: string }> = {
  ownerDown: { status: 503, code: 'PORT_NETWORK' },
  ownerSlow: { status: 503, code: 'PORT_TIMEOUT' },
  staleAnswer: { status: 503, code: 'OWNER_PORT_UNAVAILABLE' }, // owner 401 STALE_TIMESTAMP -> revoker wraps non-5xx into its typed refusal
  replayedRequest: { status: 503, code: 'OWNER_PORT_UNAVAILABLE' }, // owner 409 REPLAYED -> revoker wraps
};
rows.push({
  id: 'M4 transition.takeEffect (offboardingRevokeRelationships)',
  expected: {
    ownerDown: { kind: 'refused', ...M4_REFUSALS.ownerDown },
    ownerSlow: { kind: 'refused', ...M4_REFUSALS.ownerSlow },
    staleAnswer: { kind: 'refused', ...M4_REFUSALS.staleAnswer },
    wrongSubject: { kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' }, // owner 403 TENANT_SCOPE_MISMATCH -> revoker wraps, no tx
    replayedRequest: { kind: 'refused', ...M4_REFUSALS.replayedRequest },
  },
  run: async (condition) => {
    const fn = jest.fn(async () => {
      if (condition === 'ownerDown') throw new PortUnavailableError('PORT_NETWORK', 'peer down');
      if (condition === 'ownerSlow') throw new PortUnavailableError('PORT_TIMEOUT', 'peer slow');
      if (condition === 'wrongSubject') throw new PortError(403, 'TENANT_SCOPE_MISMATCH', 'a row is outside the requested scope');
      if (condition === 'staleAnswer') throw new PortError(401, 'STALE_TIMESTAMP', 'stale signed request');
      if (condition === 'replayedRequest') throw new PortError(409, 'REPLAYED', 'replayed nonce');
      throw new Error('unreachable');
    });
    const auditCreate = jest.fn(async (_arg?: Record<string, unknown>) => ({}));
    const transitionUpdate = jest.fn(async () => ({ id: 'tr-1', state: 'EFFECTIVE' }));
    const tx = new Proxy({ pv2G4Audit: { create: auditCreate }, pv2ProviderTransition: { update: transitionUpdate }, pv2ActingSession: { updateMany: async () => ({ count: 1 }) }, pv2PublicationConsent: { updateMany: async () => ({ count: 1 }) } } as Record<string, unknown>, {
      get(target, prop: string) { if (prop === 'identityRelationship') throw new Error('TX_DIRECT_DELEGATE_USED'); return target[prop]; },
    });
    const prisma = {
      pv2ProviderTransition: { findUnique: async () => ({ id: 'tr-1', kind: 'PRACTITIONER_DEPARTURE', state: 'SCHEDULED', subjectRef: 'prac-1', orgId: 'org-1', market: 'EG' }) },
      pv2CustodyPlan: { findUnique: async () => null },
      pv2TransitionTask: { findMany: async () => [] },
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    };
    const providerAccess = {
      registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', accountSub: 'sub-1' }) }),
      registryAffiliation: () => ({ updateMany: async () => ({ count: 3 }) }),
      registryFacility: () => ({ findMany: async () => [{ id: 'fac-1' }, { id: 'fac-2' }] }),
    };
    const moduleRef = { get: jest.fn(() => ({ get: () => ({ offboardingRevokeRelationships: fn }) })) };
    const revoker = new OffboardingRelationshipRevoker(prisma as never, moduleRef as never);
    revoker.env = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' };
    const svc: any = new ProviderTransitionService(prisma as never, {} as never, providerAccess as never, revoker as never, undefined);
    const out = await refused(svc.takeEffect('tr-1', 'actor-1', new Date('2026-12-27T10:00:00.000Z')));
    // every refusal aborts BEFORE the local transaction and before any transition/audit write
    expect(fn).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(transitionUpdate).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
    return out;
  },
});

describe('P12-14 fail-closed matrix — PR 631 / P12-13b converted sites', () => {
  const permissive: string[] = [];
  let cells = 0;
  for (const row of rows) {
    for (const condition of CONDITIONS) {
      cells++;
      it(`${row.id} ${condition} -> typed refusal`, async () => {
        const outcome = await row.run(condition);
        if (outcome.kind === 'unexpected-success') permissive.push(`${row.id}/${condition}`);
        expect(outcome).toEqual(row.expected[condition]);
      });
    }
  }
  it('matrix self-check: 3 site rows x 5 conditions = 15 cells, 0 permissive outcomes', () => {
    expect(rows.map((r) => r.id)).toEqual(['M1/M2 persona.grants', 'M3 provider-identity.siteDecision', 'M4 transition.takeEffect (offboardingRevokeRelationships)']);
    expect(cells).toBe(15);
    expect(permissive).toEqual([]);
  });

  it('owner down, local monolith: a process with no registered IdentityRelationship reader refuses 503 ZONE_READ_UNAVAILABLE (never an empty grants/personas answer)', async () => {
    const zoneReads = new ZoneReads(); // no local reader, no remote resolver
    const { proxy: prisma } = noDelegatePrisma();
    const svc: any = new PersonaService(prisma as never, { registryPractitioner: { findFirst: async () => null } } as never, zoneReads as never);
    const out = await refused(svc.grants({ sub: 'sub-1', roles: [], clientId: 'c1' }, AT));
    expect(out).toMatchObject({ kind: 'refused', status: 503, code: 'ZONE_READ_UNAVAILABLE' });
  });

  it('M4 slow owner still in flight (PORT_IN_FLIGHT, outcome uncertain) aborts before the local tx: no transition, no audit', async () => {
    const fn = jest.fn(async () => { throw new PortUnavailableError('PORT_IN_FLIGHT', 'first call with this key still running'); });
    const transitionUpdate = jest.fn(async () => ({ id: 'tr-1' }));
    const auditCreate = jest.fn(async () => ({}));
    const prisma = {
      pv2ProviderTransition: { findUnique: async () => ({ id: 'tr-1', kind: 'PRACTITIONER_DEPARTURE', state: 'SCHEDULED', subjectRef: 'prac-1', orgId: 'org-1', market: 'EG' }) },
      pv2CustodyPlan: { findUnique: async () => null },
      pv2TransitionTask: { findMany: async () => [] },
      $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb({ pv2G4Audit: { create: auditCreate }, pv2ProviderTransition: { update: transitionUpdate } })),
    };
    const providerAccess = {
      registryPractitioner: () => ({ findUnique: async () => ({ id: 'prac-1', accountSub: 'sub-1' }) }),
      registryAffiliation: () => ({ updateMany: async () => ({ count: 3 }) }),
      registryFacility: () => ({ findMany: async () => [{ id: 'fac-1' }] }),
    };
    const moduleRef = { get: jest.fn(() => ({ get: () => ({ offboardingRevokeRelationships: fn }) })) };
    const revoker = new OffboardingRelationshipRevoker(prisma as never, moduleRef as never);
    revoker.env = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' };
    const svc: any = new ProviderTransitionService(prisma as never, {} as never, providerAccess as never, revoker as never, undefined);
    const out = await refused(svc.takeEffect('tr-1', 'actor-1', new Date('2026-12-27T10:00:00.000Z')));
    expect(out).toMatchObject({ kind: 'refused', status: 503, code: 'PORT_IN_FLIGHT' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
