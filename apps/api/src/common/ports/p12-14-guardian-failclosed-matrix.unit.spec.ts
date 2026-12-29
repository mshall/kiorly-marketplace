import { PortError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { GuardianReads } from './guardian-reads';
import { ContinuityService } from '../../continuity/continuity.service';
import { WalletService } from '../../diagnostics/wallet.service';
import { JourneyRunnerService } from '../../growth/lifecycle/journey-runner.service';
import { LifecycleStateService } from '../../growth/lifecycle/lifecycle-state.service';
import { RewardExpiryJob } from '../../growth/rewards/reward-expiry.job';
import { RewardHouseholdService } from '../../growth/rewards/reward-household.service';
import { RewardRedemptionService } from '../../growth/rewards/reward-redemption.service';
import { PassportCoverageService } from '../../passport-finance/passport-coverage.service';
import { PatientAcquisitionService } from '../../patient-acquisition/patient-acquisition.service';
import { PatientExpensesService } from '../../patient-expenses/patient-expenses.service';
import { PatientOrganizerService } from '../../patient-organizer/patient-organizer.service';
import { CareHubService } from '../../care-hub/care-hub.service';

/**
 * AH-C2 P12-14 (tests only) — fail-closed matrix for the 14 Marketplace `Dependant` sites converted by PR 629 (P12-12b)
 * to the `patient-identity` guardian read ops (G1 `guardianFacts`, G2 `guardianSummary`, G3 `dependantsLive`,
 * G4 `guardianDependantIds`, existing `guardianCheck`).
 *
 * Every cell drives the REAL `GuardianReads` client over a scripted port handler (the boundary the signed-HTTP or
 * in-process port presents) and then the real converted service. The five conditions of the P12-14 task table are:
 *   ownerDown        the port cannot answer: PORT_NETWORK -> typed 503 OWNER_PORT_UNAVAILABLE
 *   ownerSlow        the port exceeded its deadline: PORT_TIMEOUT -> typed 503 OWNER_PORT_UNAVAILABLE
 *   staleAnswer      the owner answers from an outdated snapshot / old protocol shape (truthy non-boolean `allowed`,
 *                    facts without `expired`, a negative count, a changed member set, an item without `expired`):
 *                    refused by the client shape check (503 OWNER_PORT_UNAVAILABLE, or `allowed:false` -> domain refusal),
 *                    never read as "allowed", zero or "not live"
 *   wrongSubject     the owner answers for another guardian's dependant (`linked:false` / `allowed:false` /
 *                    another guardian's member ids): the site refuses with its domain code or the client's shape refusal
 *   replayedRequest  the owner refuses a replayed signed request (409 REPLAYED): the client keeps the owner's 4xx
 *                    status and code (API 409 REPLAYED); a sweep skips instead of ending members
 *
 * A cell with no expected outcome is NOT APPLICABLE and is listed in `NOT_APPLICABLE` below with its reason.
 * `ownerDown` for every site is also pinned independently in `guardian-callsites.unit.spec.ts`; the self-check at the
 * end of this file asserts the number of cells and that ZERO outcomes were permissive.
 *
 * Synthetic ids only; no database, no network.
 */
const NOW = new Date('2026-12-27T00:00:00.000Z');
type Ops = 'guardianCheck' | 'guardianFacts' | 'guardianSummary' | 'dependantsLive' | 'guardianDependantIds';
type Condition = 'ownerDown' | 'ownerSlow' | 'staleAnswer' | 'wrongSubject' | 'replayedRequest';
const CONDITIONS: Condition[] = ['ownerDown', 'ownerSlow', 'staleAnswer', 'wrongSubject', 'replayedRequest'];
const OPS: Ops[] = ['guardianCheck', 'guardianFacts', 'guardianSummary', 'dependantsLive', 'guardianDependantIds'];

type Outcome =
  | { kind: 'refused'; status: number | undefined; code: string | undefined }
  | { kind: 'skip-sweep'; ended: number; writes: number }
  | { kind: 'plan-not-enabled'; notApplicable: string[] }
  | { kind: 'unexpected-success'; value: unknown };

const refusalOf = (e: unknown): Outcome => {
  const ae = e as { getStatus?: () => number; status?: number; code?: string; getResponse?: () => unknown };
  const body = typeof ae.getResponse === 'function' ? (ae.getResponse() as { code?: string } | undefined) : undefined;
  return { kind: 'refused', status: typeof ae.getStatus === 'function' ? ae.getStatus() : ae.status, code: ae.code ?? body?.code };
};
const refused = async (p: Promise<unknown>): Promise<Outcome> => {
  try { const value = await p; return { kind: 'unexpected-success', value }; } catch (e) { return refusalOf(e); }
};
const refused503 = { kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' } as const;
const replayed409 = { kind: 'refused', status: 409, code: 'REPLAYED' } as const;
const refusal = (status: number, code: string) => ({ kind: 'refused', status, code } as const);

/** The healthy owner answers (in-process port shapes) each condition starts from. */
const healthyPort = (): Record<Ops, jest.Mock> => ({
  guardianCheck: jest.fn(async () => ({ allowed: true })),
  guardianFacts: jest.fn(async () => ({ linked: true, expired: false, code: 'OK' })),
  guardianSummary: jest.fn(async () => ({ count: 1, countSince: 1 })),
  dependantsLive: jest.fn(async ({ ids: asked }: { ids: string[] }) => ({ items: asked.map((id) => ({ id, live: !id.startsWith('gone') })) })),
  guardianDependantIds: jest.fn(async () => ({ items: [{ id: 'dep_1', expired: false }, { id: 'dep_old', expired: true }] })),
});

/**
 * What the owner port answers under each condition, BEFORE the real `GuardianReads` validates it.
 * This is the only place the five conditions are defined; every site row below consumes these answers through the real client.
 */
function portFor(condition: Condition): Record<Ops, jest.Mock> {
  const h = healthyPort();
  const every = (fn: jest.Mock) => { for (const op of OPS) h[op] = jest.fn((...a: unknown[]) => (fn as (...x: unknown[]) => unknown)(...a)); };
  if (condition === 'ownerDown') every(jest.fn(async () => { throw new PortUnavailableError('PORT_NETWORK', 'owner unreachable'); }));
  else if (condition === 'ownerSlow') every(jest.fn(async () => { throw new PortUnavailableError('PORT_TIMEOUT', 'owner exceeded the op deadline'); }));
  else if (condition === 'replayedRequest') every(jest.fn(async () => { throw new PortError(409, 'REPLAYED', 'the signed request nonce was already used'); }));
  else if (condition === 'staleAnswer') {
    h.guardianCheck = jest.fn(async () => ({ allowed: 'true' })); // stale protocol: truthy string, never the literal true the client allows
    h.guardianFacts = jest.fn(async () => ({ linked: true })); // stale snapshot: the `expired` field is missing
    h.guardianSummary = jest.fn(async () => ({ count: -1, countSince: -1 })); // stale/corrupt counts are not non-negative integers
    h.dependantsLive = jest.fn(async () => ({ items: [{ id: 'dep_stale', live: true }] })); // outdated member set
    h.guardianDependantIds = jest.fn(async () => ({ items: [{ id: 'dep_1' }] })); // stale item shape: no `expired` boolean
  } else { // wrongSubject: the owner answers for another guardian's dependants
    h.guardianCheck = jest.fn(async () => ({ allowed: false }));
    h.guardianFacts = jest.fn(async () => ({ linked: false, expired: false, code: 'NOT_GUARDIAN' }));
    h.guardianSummary = jest.fn(async () => ({ count: 0, countSince: 0 }));
    h.dependantsLive = jest.fn(async () => ({ items: [{ id: 'dep_of_another_guardian', live: true }] }));
    h.guardianDependantIds = jest.fn(async () => ({ items: [{ id: 'dep_of_another_guardian', expired: false }] }));
  }
  return h;
}

/** The REAL Marketplace client wired to the scripted port. Same wiring as `GuardianReads` in `runService('marketplace')`. */
function clientFor(condition: Condition): GuardianReads {
  const handlers = portFor(condition);
  return new GuardianReads({} as never, { get: () => ({ get: (port: string) => { if (port !== 'patient-identity') throw new Error('wrong port'); return handlers; } }) } as never);
}

const noDelegate = (name = 'dependant') => ({ get: (_t: object, k: string) => { if (k === name) throw new Error(`the ${name} delegate must not be read by a converted site`); return undefined; } });

interface SiteRow {
  id: string;
  op: Ops;
  expected: Partial<Record<Condition, Outcome>>;
  run: (g: GuardianReads, condition: Condition) => Promise<Outcome>;
}

const rows: SiteRow[] = [];

// ── D1: continuity.acting (G1) ───────────────────────────────────────────────────────────────────────────────
rows.push({
  id: 'D1 continuity.acting', op: 'guardianFacts',
  expected: {
    ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503,
    wrongSubject: refusal(404, 'PERSON_NOT_AVAILABLE'), replayedRequest: replayed409,
  },
  run: async (g, condition) => {
    const record = jest.fn(async () => ({}));
    const prisma = {
      dependant: { findFirst: jest.fn(async () => ({ expiresAt: new Date('2030-01-01T00:00:00.000Z') })), findMany: jest.fn(async () => []) },
      careFamilyGrant: { findMany: jest.fn(async () => []) },
      recordAccessEvent: { create: record },
    };
    const svc = new ContinuityService(prisma as never, { assertEnabled: async () => undefined } as never, { registerExport: jest.fn(), registerAnonymizer: jest.fn() } as never, { findMany: async () => [] } as never, g, { listBySubject: async () => ({ items: [] }) } as never);
    const out = await refused(svc.acting('sub_mum', { dependantId: 'dep_1' }, NOW));
    if (condition === 'wrongSubject') {
      // the uniform 404 carries the D1 history code for another guardian's dependant, never an access grant
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ outcome: 'DENIED', code: 'NOT_GUARDIAN' }) }));
    } else {
      expect(record).not.toHaveBeenCalled(); // no timeline, no access-history write on an unavailable/stale/replayed owner
    }
    return out;
  },
});

// ── D2: diagnostics wallet access (G1) ───────────────────────────────────────────────────────────────────────
rows.push({
  id: 'D2 wallet.access', op: 'guardianFacts',
  expected: {
    ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503,
    wrongSubject: refusal(404, 'DEPENDANT_NOT_FOUND'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const prev = process.env.RATE_LIMIT_STORE; process.env.RATE_LIMIT_STORE = 'memory';
    try {
      const svc = new WalletService({ dependant: { findFirst: jest.fn(async () => { throw new Error('D2 must not read dependant rows'); }) } } as never, {} as never, {} as never, {} as never, g, {} as never);
      return await refused(svc.access('sub_mum', { dependantId: 'dep_1' }));
    } finally { if (prev === undefined) delete process.env.RATE_LIMIT_STORE; else process.env.RATE_LIMIT_STORE = prev; }
  },
});

// ── D3: growth lifecycle journey runner stopFacts (G2) ───────────────────────────────────────────────────────
rows.push({
  id: 'D3 journey-runner.stopFacts', op: 'guardianSummary',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  run: async (g) => {
    const prisma = { patientProfile: { findUnique: jest.fn(async () => ({ deletedAt: null })) }, patientLifecycle: { findFirst: jest.fn(async () => null) }, review: { count: jest.fn(async () => 0) } };
    const svc = new JourneyRunnerService(prisma as never, {} as never, {} as never, {} as never, { hasConsent: async () => false } as never, { count: jest.fn(async () => 0) } as never, g, { profileFacts: async () => ({ exists: true, live: true, hasPhone: false, hasEmail: false }) } as never);
    return refused(svc.stopFacts('sub_1', null, NOW));
  },
});

// ── D4: growth lifecycle state factsFor (G2) ─────────────────────────────────────────────────────────────────
rows.push({
  id: 'D4 lifecycle-state.factsFor', op: 'guardianSummary',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  run: async (g) => {
    const prisma = { patientProfile: { findUnique: jest.fn(async () => ({ createdAt: NOW, market: 'EG', preferredLocale: 'en', deletedAt: null })) }, deviceToken: { findFirst: jest.fn(async () => null) } };
    const svc = new LifecycleStateService(prisma as never, { findMany: jest.fn(async () => []) } as never, g, {} as never, { activeDevices: async () => [] } as never);
    return refused(svc.factsFor('sub_1', NOW));
  },
});

// ── D5: reward expiry household-member sweep (G3) — fail closed by SKIPPING the whole sweep ─────────────────
const skipSweep: Outcome = { kind: 'skip-sweep', ended: 0, writes: 0 };
rows.push({
  id: 'D5 reward-expiry.endLeftMembers', op: 'dependantsLive',
  expected: { ownerDown: skipSweep, ownerSlow: skipSweep, staleAnswer: skipSweep, wrongSubject: skipSweep, replayedRequest: skipSweep },
  run: async (g) => {
    const update = jest.fn(async () => ({ count: 1 }));
    const members = [{ householdId: 'h', memberSub: 'dep:dep_1' }, { householdId: 'h', memberSub: 'dep:gone_2' }];
    const prisma = { rewardHouseholdMember: { findMany: jest.fn(async () => members), update } };
    const svc = new RewardExpiryJob(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, g);
    const ended = await svc.endLeftMembers(NOW);
    return { kind: 'skip-sweep', ended, writes: update.mock.calls.length };
  },
});

// ── D7: reward household add (guardianCheck) ─────────────────────────────────────────────────────────────────
rows.push({
  id: 'D7 reward-household.add', op: 'guardianCheck',
  expected: {
    ownerDown: refused503, ownerSlow: refused503,
    staleAnswer: refusal(404, 'DEPENDANT_NOT_FOUND'), wrongSubject: refusal(404, 'DEPENDANT_NOT_FOUND'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const upsert = jest.fn(async () => ({}));
    const prisma = {
      rewardHousehold: { findFirst: jest.fn(async () => ({ id: 'h1', members: [{ memberSub: 'dep:dep_1', addedAt: NOW }] })), create: jest.fn() },
      rewardHouseholdMember: { upsert },
      rewardLot: { updateMany: jest.fn(async () => ({ count: 0 })) },
      dependant: { findFirst: jest.fn(async () => { throw new Error('D7 must use guardianCheck, not the dependant row'); }), findMany: jest.fn(async () => [{ id: 'dep_1', nameEn: 'Child', nameAr: null, relationship: 'CHILD' }]) },
    };
    const svc = new RewardHouseholdService(prisma as never, { familyAvailable: jest.fn(async () => true) } as never, g);
    const out = await refused(svc.add('sub_mum', 'dep_1'));
    if (out.kind === 'refused') expect(upsert).not.toHaveBeenCalled(); // never enable a household member on a refusal
    return out;
  },
});

// ── D8a: reward redemption reserve (guardianCheck BEFORE the transaction) ────────────────────────────────────
const rules = { redemptionMaxBp: 10000, minPayableMinor: 0 } as never;
rows.push({
  id: 'D8a reward-redemption.reserveForDeposit', op: 'guardianCheck',
  expected: { ownerDown: refused503, ownerSlow: refused503, replayedRequest: replayed409 },
  run: async (g) => {
    const tx = { $executeRaw: jest.fn(async () => 0), rewardHouseholdMember: { findFirst: jest.fn(async () => null) } };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)), rewardHouseholdMember: { findFirst: jest.fn(async (): Promise<unknown> => null) } };
    const ledger = { openLots: jest.fn(async () => []), openReservations: jest.fn(async () => []), lock: jest.fn(), append: jest.fn(), refreshStatus: jest.fn() };
    const policy = { rewardRules: jest.fn(async () => ({ rules, versionId: 'v1' })), rewardsOn: jest.fn(async () => true), creditOn: jest.fn(async () => true), familyAvailable: jest.fn(async () => true) };
    const svc = new RewardRedemptionService(prisma as never, ledger as never, policy as never, {} as never, {} as never, g);
    const out = await refused(svc.reserveForDeposit({ sub: 'sub_mum', bookingId: 'bk1', amountMinor: 10000, currency: 'EGP', serviceKind: 'IN_CLINIC', dependantId: 'dep_1' } as never));
    if (out.kind === 'refused') { // a refusal must be BEFORE the transaction opens: no reservation, no lock
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(ledger.lock).not.toHaveBeenCalled();
    }
    return out;
  },
});

// ── D8b: reward redemption plan with a household member (guardianCheck outside the transaction) ──────────────
rows.push({
  id: 'D8b reward-redemption.plan', op: 'guardianCheck',
  expected: {
    ownerDown: refused503, ownerSlow: refused503,
    staleAnswer: { kind: 'plan-not-enabled', notApplicable: ['DEPENDANT_NOT_ENABLED'] },
    wrongSubject: { kind: 'plan-not-enabled', notApplicable: ['DEPENDANT_NOT_ENABLED'] },
    replayedRequest: replayed409,
  },
  run: async (g) => {
    const prisma = { $transaction: jest.fn(), rewardHouseholdMember: { findFirst: jest.fn(async () => ({ memberSub: 'dep:dep_1' })) } };
    const ledger = { openLots: jest.fn(async () => []), openReservations: jest.fn(async () => []), lock: jest.fn(), append: jest.fn(), refreshStatus: jest.fn() };
    const policy = { rewardRules: jest.fn(async () => ({ rules, versionId: 'v1' })), rewardsOn: jest.fn(async () => true), creditOn: jest.fn(async () => true), familyAvailable: jest.fn(async () => true) };
    const svc = new RewardRedemptionService(prisma as never, ledger as never, policy as never, {} as never, {} as never, g);
    const pre = { rewardsOn: true, creditOn: true, familyAvailable: true, rules, versionId: 'v1' };
    try {
      const plan = await svc.plan({ sub: 'sub_mum', amountMinor: 10000, serviceKind: 'IN_CLINIC', dependantId: 'dep_1' }, undefined, pre);
      if (plan.notApplicable?.includes('DEPENDANT_NOT_ENABLED')) { expect(ledger.openLots).not.toHaveBeenCalled(); return { kind: 'plan-not-enabled', notApplicable: plan.notApplicable }; }
      return { kind: 'unexpected-success', value: plan };
    } catch (e) { return refusalOf(e); }
  },
});

// ── D9: passport coverage add (G1, linked only) ──────────────────────────────────────────────────────────────
rows.push({
  id: 'D9 passport-coverage.add', op: 'guardianFacts',
  expected: {
    ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503,
    wrongSubject: refusal(404, 'DEPENDANT_NOT_FOUND'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cov1', source: 'PATIENT_ENTERED', recordedAt: NOW, ...data }));
    const prisma = { passportCoverage: { create } };
    const svc = new PassportCoverageService(prisma as never, { assertEnabled: async () => undefined } as never, {} as never, g);
    const out = await refused(svc.add('sub_mum', { insurerName: 'Synthetic Insurer', dependantId: 'dep_1' } as never));
    if (out.kind === 'refused') expect(create).not.toHaveBeenCalled(); // no coverage row on a refusal
    return out;
  },
});

// ── D11: patient acquisition delegation (guardianCheck) ──────────────────────────────────────────────────────
rows.push({
  id: 'D11 patient-acquisition.assertDependant', op: 'guardianCheck',
  expected: {
    ownerDown: refused503, ownerSlow: refused503,
    staleAnswer: refusal(403, 'DEPENDANT_NOT_ALLOWED'), wrongSubject: refusal(403, 'DEPENDANT_NOT_ALLOWED'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const svc = new PatientAcquisitionService({} as never, {} as never, g) as unknown as { assertDependant: (sub: string, dependantId: string | null) => Promise<void> };
    return refused(svc.assertDependant('sub_mum', 'dep_1'));
  },
});

// ── D12: patient expenses single person (G1, linked only) ────────────────────────────────────────────────────
rows.push({
  id: 'D12 patient-expenses.person', op: 'guardianFacts',
  expected: {
    ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503,
    wrongSubject: refusal(404, 'PERSON_NOT_FOUND'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const svc = new PatientExpensesService({ dependant: noDelegate() } as never, {} as never, {} as never, g) as unknown as { person: (sub: string, d?: string | null) => Promise<string> };
    return refused(svc.person('sub_mum', 'dep_1'));
  },
});

// ── D13: patient expenses visible persons (G4, owner-keyed by sub) ──────────────────────────────────────────
rows.push({
  id: 'D13 patient-expenses.visiblePersons', op: 'guardianDependantIds',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  run: async (g) => {
    const svc = new PatientExpensesService({ dependant: noDelegate() } as never, {} as never, {} as never, g) as unknown as { visiblePersons: (sub: string) => Promise<Set<string>> };
    return refused(svc.visiblePersons('sub_mum'));
  },
});

// ── D16: patient organizer subject check (G1, linked only) ───────────────────────────────────────────────────
rows.push({
  id: 'D16 patient-organizer.requireSubject', op: 'guardianFacts',
  expected: {
    ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503,
    wrongSubject: refusal(403, 'SUBJECT_NOT_AUTHORISED'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const svc = new PatientOrganizerService({ dependant: noDelegate() } as never, {} as never, {} as never, g) as unknown as { requireSubject: (sub: string, ref: unknown) => Promise<string> };
    return refused(svc.requireSubject('sub_mum', 'dep_1'));
  },
});

// ── care-hub:57 medication reminder (G1) ─────────────────────────────────────────────────────────────────────
rows.push({
  id: 'care-hub:57 care-hub.addReminder', op: 'guardianFacts',
  expected: {
    ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503,
    wrongSubject: refusal(403, 'NOT_GUARDIAN'), replayedRequest: replayed409,
  },
  run: async (g) => {
    const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: 'rem1', active: true }));
    const prisma = { medicationReminder: { count: jest.fn(async () => 0), create } };
    const svc = new CareHubService(prisma as never, { assertEnabled: async () => undefined } as never, {} as never, {} as never, g, {} as never);
    (svc as unknown as { reminder: (r: unknown) => unknown }).reminder = (r) => r;
    const out = await refused(svc.addReminder('sub_mum', { name: 'Synthetic medicine', times: ['08:00'], startsOn: '2027-01-01', dependantId: 'dep_1' }));
    if (out.kind === 'refused') expect(create).not.toHaveBeenCalled(); // no reminder on a refusal
    return out;
  },
});

describe('P12-14 fail-closed matrix — PR 629 / P12-12b converted sites (real GuardianReads over a scripted owner port)', () => {
  const permissive: string[] = [];
  let cells = 0;

  for (const row of rows) {
    for (const condition of CONDITIONS) {
      const expected = row.expected[condition];
      if (!expected) continue;
      cells++;
      it(`${row.id} [${row.op}] ${condition} -> typed refusal`, async () => {
        const outcome = await row.run(clientFor(condition), condition);
        if (outcome.kind === 'unexpected-success') permissive.push(`${row.id}/${condition}`);
        expect(outcome).toEqual(expected);
      });
    }
  }

  it.each(['staleAnswer', 'wrongSubject'] as const)('D8a reserveForDeposit with %s never applies family credit: zero applied minor, no lock, no ledger write (the plan carries the typed DEPENDANT_NOT_ENABLED code)', async (condition) => {
    const tx = { $executeRaw: jest.fn(async () => 0), rewardHouseholdMember: { findFirst: jest.fn(async () => ({ memberSub: 'dep:dep_1' })) } };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)), rewardHouseholdMember: { findFirst: jest.fn(async (): Promise<unknown> => null) } };
    const ledger = { openLots: jest.fn(async () => []), openReservations: jest.fn(async () => []), lock: jest.fn(), append: jest.fn(), refreshStatus: jest.fn() };
    const policy = { rewardRules: jest.fn(async () => ({ rules, versionId: 'v1' })), rewardsOn: jest.fn(async () => true), creditOn: jest.fn(async () => true), familyAvailable: jest.fn(async () => true) };
    const svc = new RewardRedemptionService(prisma as never, ledger as never, policy as never, {} as never, {} as never, clientFor(condition));
    const r = await svc.reserveForDeposit({ sub: 'sub_mum', bookingId: 'bk1', amountMinor: 10000, currency: 'EGP', serviceKind: 'IN_CLINIC', dependantId: 'dep_1' } as never);
    expect(r.appliedMinor).toBe(0);
    expect(r.lots).toEqual([]);
    expect(ledger.lock).not.toHaveBeenCalled();
    expect(ledger.append).not.toHaveBeenCalled();
  });

  it('matrix self-check: every converted site is present, only the documented cells are not applicable, 0 permissive outcomes', () => {
    expect(rows.map((r) => r.id)).toEqual([
      'D1 continuity.acting', 'D2 wallet.access', 'D3 journey-runner.stopFacts', 'D4 lifecycle-state.factsFor',
      'D5 reward-expiry.endLeftMembers', 'D7 reward-household.add', 'D8a reward-redemption.reserveForDeposit',
      'D8b reward-redemption.plan', 'D9 passport-coverage.add', 'D11 patient-acquisition.assertDependant',
      'D12 patient-expenses.person', 'D13 patient-expenses.visiblePersons', 'D16 patient-organizer.requireSubject',
      'care-hub:57 care-hub.addReminder',
    ]);
    // D3/D4 (G2 counts) and D13 (G4 list) are keyed ONLY by the authenticated `sub`: no other subject identifier crosses the boundary,
    // so a "wrong subject" answer cannot be expressed for them. D8a delegates stale/wrong-subject answers to the D8b plan row (the
    // reservation itself does not throw for them: it applies zero family credit; the plan carries the typed DEPENDANT_NOT_ENABLED code).
    const notApplicable = rows.flatMap((r) => CONDITIONS.filter((c) => !r.expected[c]).map((c) => `${r.id.split(' ')[0]}:${c}`));
    expect(notApplicable).toEqual([
      'D3:wrongSubject', 'D4:wrongSubject', 'D8a:staleAnswer', 'D8a:wrongSubject', 'D13:wrongSubject',
    ]);
    expect(cells).toBe(65);
    expect(permissive).toEqual([]); // 0 permissive outcomes across the whole matrix
  });
});
