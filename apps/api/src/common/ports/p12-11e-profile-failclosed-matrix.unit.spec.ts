import { ApiError } from '@kiorly/platform/common/errors';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { PortError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { PatientProfileReads } from '../patient-profile-reads';
import { patientMarketSignal } from '../patient-market-signal';
import { PatientProfileOps } from './patient-profile-ops';
import { JourneyRunnerService } from '../../growth/lifecycle/journey-runner.service';
import { LifecycleStateService } from '../../growth/lifecycle/lifecycle-state.service';
import { ReferralQualificationService } from '../../growth/referral/referral-qualification.service';
import { PatientNoticeService } from '../../patient-trust/patient-notice.service';
import { NOTICE_CATALOGUE } from '../../patient-trust/patient-notice.catalogue';
import { SurgicalCareService } from '../../surgical-care/surgical-care.service';
import { surgicalIntakeRequiredFields } from '../../surgical-care/surgical-intake-registration';
import { RecallService } from '../../continuity/recall.service';
import { WalletService } from '../../diagnostics/wallet.service';
import { LabIdentityService } from '../../diagnostics/lab-identity.service';
import { DiagnosticsService } from '../../diagnostics/diagnostics.service';
import { RecordsService } from '../../records/records.service';
import { CohortDataService } from '../../growth/cohorts/cohort-data.service';

/**
 * AH-C2 P12-11e / P12-14 fail-closed matrix (tests only) for the Marketplace sites converted by P12-11a (merged PR 639)
 * and P12-11b (merged PR 642) — same shape as merged PR 649 (`p12-14-guardian-failclosed-matrix.unit.spec.ts`).
 *
 * Every P12-11b cell drives the REAL `PatientProfileOps` client over a scripted `patient-identity` port (`PortClients`
 * boundary); every P12-11a cell drives the REAL `ZoneReads` and `PatientProfileReads` over a scripted remote read port,
 * and then the REAL converted service method. Class F sites (`P12-11c`: displayNames, resolveSubByPhone, address/opt-out
 * writes and `createdAt`) are NOT in scope and a test pins the exact client prototype surfaces so no class F op sneaks in.
 *
 * Conditions: `ownerDown` (network failure), `ownerSlow` (deadline exceeded), `staleAnswer` (outdated protocol or corrupt
 * answer refused by the client envelope/shape checks — for ZoneReads remote reads the signed remote adapter rejects the
 * stale envelope with typed 503), `wrongSubject`, `replayedRequest` (owner refuses nonce replay with 409 REPLAYED).
 *
 * Most lookups are keyed ONLY by `sub`: a "wrong subject" payload is not expressible without inventing an answer the port
 * contract does not produce, so `wrongSubject` cells are NOT APPLICABLE with an explicit per-row reason (same rule as PR 649)
 * and are separately covered by the unknown/absent-subject domain-refusal tests below. Self-check asserts 0 silent skips and
 * 0 permissive outcomes. Synthetic ids only; no database, no network, money MOCK.
 */
const NOW = new Date('2027-01-05T12:00:00.000Z');
type Condition = 'ownerDown' | 'ownerSlow' | 'staleAnswer' | 'wrongSubject' | 'replayedRequest';
const CONDITIONS: Condition[] = ['ownerDown', 'ownerSlow', 'staleAnswer', 'wrongSubject', 'replayedRequest'];

type Outcome =
  | { kind: 'refused'; status: number | undefined; code: string | undefined }
  | { kind: 'not-enrolled'; reason?: string }
  | { kind: 'restrictive-notice'; channels: string[]; outerSkipped: string | null }
  | { kind: 'signal-empty' }
  | { kind: 'unexpected-success'; value: unknown };

const refusalOf = (e: unknown): Outcome => {
  const ae = e as { getStatus?: () => number; status?: number; code?: string; getResponse?: () => unknown };
  const rawBody = typeof ae.getResponse === 'function' ? ae.getResponse() : undefined;
  const body = rawBody && typeof rawBody === 'object' ? (rawBody as { code?: string }) : undefined;
  return { kind: 'refused', status: typeof ae.getStatus === 'function' ? ae.getStatus() : ae.status, code: ae.code ?? body?.code };
};
const runOutcome = async (fn: () => Promise<unknown>): Promise<Outcome> => {
  try { const value = await fn(); return { kind: 'unexpected-success', value }; } catch (e) { return refusalOf(e); }
};

const refused503 = { kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' } as const;
const replayed409 = { kind: 'refused', status: 409, code: 'REPLAYED' } as const;

/** Factories for a subject-level refusal (unknown/absent subject domain outcome tests below). */
const FACTS_OK = { exists: true, live: true, hasPhone: true, hasEmail: true, market: 'EG', preferredLocale: 'ar' };
const FACTS_ABSENT = { exists: false, live: false, hasPhone: false, hasEmail: false };

/** PatientProfileOps port handlers before the real client validates shapes. */
function portHandlersFor(condition: Condition): Record<string, jest.Mock> {
  if (condition === 'ownerDown') {
    return Object.fromEntries(['profileFacts', 'surgicalIntakeMissing', 'scanProfiles'].map((k) => [k, jest.fn(async () => { throw new PortUnavailableError('PORT_NETWORK', 'owner unreachable'); })]));
  }
  if (condition === 'ownerSlow') {
    return Object.fromEntries(['profileFacts', 'surgicalIntakeMissing', 'scanProfiles'].map((k) => [k, jest.fn(async () => { throw new PortUnavailableError('PORT_TIMEOUT', 'owner exceeded deadline'); })]));
  }
  if (condition === 'replayedRequest') {
    return Object.fromEntries(['profileFacts', 'surgicalIntakeMissing', 'scanProfiles'].map((k) => [k, jest.fn(async () => { throw new PortError(409, 'REPLAYED', 'signed request nonce already used'); })]));
  }
  if (condition === 'staleAnswer') {
    return {
      profileFacts: jest.fn(async () => ({ ...FACTS_OK, exists: 'true' })), // truthy string is never boolean exists
      surgicalIntakeMissing: jest.fn(async () => ({ missing: ['field_not_in_caller_required_list'] })), // invented field name refused
      scanProfiles: jest.fn(async () => ({ items: [{ id: 'row_without_sub' }], next: 'x' })), // missing sub in page items refused
    };
  }
  // wrongSubject (only used by rows where an explicit expected outcome is declared): owner answers subject-unknown/absent for this sub
  return {
    profileFacts: jest.fn(async () => FACTS_ABSENT),
    surgicalIntakeMissing: jest.fn(async () => ({ missing: [] })),
    scanProfiles: jest.fn(async () => ({ items: [], next: null })),
  };
}

function opsFor(condition: Condition): { ops: PatientProfileOps; handlers: Record<string, jest.Mock>; inProcess: Record<string, jest.Mock> } {
  const handlers = portHandlersFor(condition);
  const inProcess = {
    profileFacts: jest.fn(async () => FACTS_OK),
    surgicalIntakeMissing: jest.fn(async () => ({ missing: [] })),
    scanProfiles: jest.fn(async () => ({ items: [], next: null })),
  };
  const ref = { get: () => ({ get: (p: string) => { if (p !== 'patient-identity') throw new Error('wrong port requested'); return handlers; } }) };
  return { ops: new PatientProfileOps(inProcess as never, ref as never), handlers, inProcess };
}

/** Real ZoneReads with a scripted remote reader registered under the read-only view interface (no local Prisma delegate). */
function zoneProfilesFor(condition: Condition): { reads: PatientProfileReads; delegate: { findUnique: jest.Mock; findMany: jest.Mock } } {
  const makeFail = (msg: string) => {
    if (condition === 'ownerDown') return new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'owner network failure: ' + msg);
    if (condition === 'ownerSlow') return new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'owner deadline: ' + msg);
    if (condition === 'replayedRequest') return new ApiError(409, 'REPLAYED', 'nonce replayed: ' + msg);
    return new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'remote reader rejected stale/unreadable snapshot envelope: ' + msg);
  };
  const delegate = {
    findUnique: jest.fn(async (_args: unknown) => { throw makeFail('findUnique'); }),
    findMany: jest.fn(async (_args: unknown) => { throw makeFail('findMany'); }),
  };
  if (condition === 'wrongSubject') {
    // Used only by rows declaring an explicit wrongSubject outcome (none here for sub-keyed narrow reads); default safe subject-absent row.
    delegate.findUnique = jest.fn(async () => null) as unknown as jest.Mock;
    delegate.findMany = jest.fn(async () => []) as unknown as jest.Mock;
  }
  const z = new ZoneReads();
  z.provide('PatientProfile', delegate as never);
  return { reads: new PatientProfileReads(z), delegate };
}

interface Row {
  id: string;
  op: string;
  expected: Partial<Record<Condition, Outcome>>;
  naReason: Partial<Record<Condition, string>>;
  run: (condition: Condition) => Promise<Outcome>;
}

const SUB_KEYED_NA = 'lookup is keyed only by the caller sub and selects no sub/identity field back, so a foreign-subject answer is not expressible; subject filter pinned in spy check and unknown-subject refusal pinned separately';

const rows: Row[] = [];

// ───────────────────────── P12-11b converted sites (real PatientProfileOps over scripted port) ─────────────────────────

rows.push({
  id: 'B1 journey-runner.enrol', op: 'profileFacts',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { ops, inProcess } = opsFor(condition);
    const createRun = jest.fn(async () => ({ id: 'run_should_not_exist' }));
    const svc = new (JourneyRunnerService as any)({ journeyRun: { create: createRun } }, {}, {}, {}, {}, {}, {}, ops) as any;
    svc.defFor = async () => ({ key: iKey('J'), custom: null });
    const out = await runOutcome(() => svc.enrol({ sub: 'sub_1', journeyKey: 'J', now: NOW }));
    if (out.kind === 'refused') {
      expect(createRun).not.toHaveBeenCalled();
      for (const fn of Object.values(inProcess)) expect(fn).not.toHaveBeenCalled(); // port boundary used, never in-process fallback
    }
    return out;
  },
});
function iKey(k: string) { return k; }

rows.push({
  id: 'B2 journey-runner.stopFacts', op: 'profileFacts',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { ops } = opsFor(condition);
    const prisma = { patientLifecycle: { findFirst: jest.fn(async () => null) }, review: { count: jest.fn(async () => 0) } };
    const bookingReads = { count: jest.fn(async () => 0), findUnique: jest.fn(async () => null) };
    const guardians = { guardianSummary: jest.fn(async () => ({ count: 0, countSince: 0 })) };
    const consents = { hasConsent: jest.fn(async () => false) };
    const svc = new (JourneyRunnerService as any)(prisma, {}, {}, {}, consents, bookingReads, guardians, ops) as any;
    return runOutcome(() => svc.stopFacts('sub_1', null, NOW));
  },
});

rows.push({
  id: 'B3 lifecycle-state.reconcileBatch', op: 'scanLiveSubs (N6 scanProfiles)',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { ops, inProcess } = opsFor(condition);
    const svc = new (LifecycleStateService as any)({}, {}, {}, ops) as any;
    const refreshSpy = jest.fn(async () => ({ changed: false }));
    svc.refresh = refreshSpy;
    const out = await runOutcome(() => svc.reconcileBatch(null, 100, NOW));
    if (out.kind === 'refused') {
      expect(refreshSpy).not.toHaveBeenCalled(); // a failed scan never reconciles an empty/guessed page
      for (const fn of Object.values(inProcess)) expect(fn).not.toHaveBeenCalled();
    }
    return out;
  },
});

rows.push({
  id: 'B4 referral-qualification.evaluate', op: 'profileFacts (hasPhone R21)',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { ops } = opsFor(condition);
    const prisma = {
      referralRelationship: {
        findUnique: jest.fn(async () => ({ id: 'rel_1', status: 'PENDING', reviewState: 'NONE', referrerSub: 'sub_r', refereeSub: 'sub_f', firstBookingId: null, createdAt: NOW, completedAt: null, code: { status: 'ACTIVE' } })),
        count: jest.fn(async () => 0),
      },
      patientProfile: { findUnique: jest.fn(async () => ({ createdAt: new Date('2026-01-01T00:00:00Z') })) }, // pre-existing class F R20 createdAt column is NOT touched by this test's profile client
    };
    const policy = { referralRules: jest.fn(async () => ({ rules: {} })), rewardRules: jest.fn(async () => ({ rules: {}, versionId: 'v1' })) };
    const identity = { hashesOf: jest.fn(async () => []) };
    const svc = new (ReferralQualificationService as any)(prisma, policy, {}, identity, {}, {}, {}, {}, {}, ops) as any;
    const out = await runOutcome(() => svc.evaluate('rel_1', { now: NOW }));
    if (out.kind === 'refused') expect(identity.hashesOf).not.toHaveBeenCalled(); // phone capability failure stops evaluation before downstream identity facts
    return out;
  },
});

rows.push({
  id: 'B5 patient-notice.send', op: 'profileFacts (hasEmail; restrictive catch)',
  expected: {
    ownerDown: { kind: 'restrictive-notice', channels: ['INAPP'], outerSkipped: 'NO_CHANNEL' },
    ownerSlow: { kind: 'restrictive-notice', channels: ['INAPP'], outerSkipped: 'NO_CHANNEL' },
    staleAnswer: { kind: 'restrictive-notice', channels: ['INAPP'], outerSkipped: 'NO_CHANNEL' },
    replayedRequest: { kind: 'restrictive-notice', channels: ['INAPP'], outerSkipped: 'NO_CHANNEL' },
  },
  naReason: { wrongSubject: 'outer channels only decide from hasEmail boolean of this sub; restrictive email exclusion on failure is the pinned outcome' },
  run: async (condition) => {
    const { ops } = opsFor(condition);
    const prisma = { message: { findUnique: jest.fn(async () => null) } };
    const notify = jest.fn(async (_sub: string, _args: { channels?: string[] }) => ['msg_1']);
    const engagement = { listDevices: jest.fn(async () => []), notify, registerDeliveryGuard: jest.fn() };
    const svc = new (PatientNoticeService as any)(prisma, engagement, ops) as any;
    svc.preferenceMap = async () => new Proxy({}, { get: () => true });
    svc.refAllowed = async () => true;
    svc.counts = async () => ({ day: 0, week: 0, burst: 0 });
    const kind = Object.keys(NOTICE_CATALOGUE)[0] as never;
    const out = await svc.send('sub_1', kind, { refId: 'ref_1', eventKey: `ev_${condition}` });
    if (out.status !== 'QUEUED') return { kind: 'unexpected-success', value: out };
    if (out.channels.includes('EMAIL') || out.channels.includes('PUSH')) return { kind: 'unexpected-success', value: out };
    const sentChannels = notify.mock.calls.at(-1)?.[1]?.channels;
    if (JSON.stringify(sentChannels) !== JSON.stringify(out.channels)) return { kind: 'unexpected-success', value: out };
    return { kind: 'restrictive-notice', channels: out.channels, outerSkipped: out.outerSkipped };
  },
});

rows.push({
  id: 'B6 surgical-care.assertIntakeComplete', op: 'surgicalIntakeMissing (R28)',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { ops } = opsFor(condition);
    const svc = Object.create(SurgicalCareService.prototype) as Record<string, unknown>;
    (svc as { profiles: unknown }).profiles = ops;
    return runOutcome(() => (svc as unknown as { assertIntakeComplete: (s: string) => Promise<void> }).assertIntakeComplete('sub_1'));
  },
});

// ───────────────────────── P12-11a converted sites (real ZoneReads + real PatientProfileReads) ─────────────────────────

const naSub = { wrongSubject: SUB_KEYED_NA };

rows.push({
  id: 'A1 recall.instruct', op: 'exists',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: naSub,
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const upsert = jest.fn(async () => ({ id: 'rec_1' }));
    const prisma = { recallItem: { upsert } };
    const flags = { assertEnabled: jest.fn(async () => undefined) };
    const svc = new (RecallService as any)(prisma, flags, {}, {}, {}, reads) as any;
    const out = await runOutcome(() => svc.instruct('actor_1', { sub: 'sub_1', kind: 'FOLLOW_UP', dueAt: '2027-02-01T00:00:00Z', approvalRef: 'approval:123456' }));
    if (out.kind === 'refused') expect(upsert).not.toHaveBeenCalled();
    return out;
  },
});

rows.push({
  id: 'A2 wallet.grantCaregiver', op: 'exists',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: naSub,
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const create = jest.fn(async () => ({ id: 'g_1', status: 'ACTIVE', expiresAt: NOW, scope: 'READ' }));
    const auditCreate = jest.fn(async () => ({}));
    const prisma = { walletCaregiver: { create }, auditLog: { create: auditCreate } };
    const svc = new (WalletService as any)(prisma, {}, {}, {}, {}, reads) as any;
    const out = await runOutcome(() => svc.grantCaregiver('sub_owner', { caregiverSub: 'sub_care' }));
    if (out.kind === 'refused') { expect(create).not.toHaveBeenCalled(); expect(auditCreate).not.toHaveBeenCalled(); }
    return out;
  },
});

rows.push({
  id: 'A3 lab-identity.namedSubs', op: 'exists',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: naSub,
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const linkFind = jest.fn(async () => []);
    const providerOwned = { kiorlyPatientLink: { findMany: linkFind } };
    const svc = new (LabIdentityService as any)({}, {}, {}, {}, providerOwned, reads) as any;
    const out = await runOutcome(() => (svc as { namedSubs: (r: string) => Promise<string[]> }).namedSubs('sub_ref'));
    if (out.kind === 'refused') expect(linkFind).not.toHaveBeenCalled();
    return out;
  },
});

rows.push({
  id: 'A4 diagnostics.compare market flag gate', op: 'marketOf',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: naSub,
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const assertEnabled = jest.fn(async () => undefined);
    const flags = { assertEnabled };
    const svc = new (DiagnosticsService as any)({}, {}, flags, {}, {}, reads) as any;
    const out = await runOutcome(() => svc.compare('sub_1', {}));
    if (out.kind === 'refused') expect(assertEnabled).not.toHaveBeenCalled(); // market lookup failure never falls through to 'EG' flag evaluation
    return out;
  },
});

rows.push({
  id: 'A5 records.vaultWritable market flag gate', op: 'marketOf',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: naSub,
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const isEnabled = jest.fn(async () => true);
    const svc = Object.create(RecordsService.prototype) as Record<string, unknown>;
    (svc as { profiles: unknown; flags: unknown }).profiles = reads;
    (svc as { profiles: unknown; flags: unknown }).flags = { isEnabled };
    const out = await runOutcome(() => (svc as unknown as { vaultWritable: (s: string) => Promise<boolean> }).vaultWritable('sub_1'));
    if (out.kind === 'refused') expect(isEnabled).not.toHaveBeenCalled();
    return out;
  },
});

rows.push({
  id: 'A6 cohort-data.languagesOf', op: 'localesOf (factsOf)',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: naSub,
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const inst = Object.create(CohortDataService.prototype) as { profiles: unknown };
    inst.profiles = reads;
    return runOutcome(() => (inst as unknown as { languagesOf: (m: string, s: string[]) => Promise<Map<string, string>> }).languagesOf('EG', ['sub_a']));
  },
});

rows.push({
  id: 'A7 patientMarketSignal (whatsapp-booking / assistant booking signal)', op: 'marketOf',
  expected: {
    ownerDown: { kind: 'signal-empty' }, ownerSlow: { kind: 'signal-empty' }, staleAnswer: { kind: 'signal-empty' }, replayedRequest: { kind: 'signal-empty' },
  },
  naReason: { wrongSubject: 'signal carries market only for this sub when owner answers; failure path pinned to {} so provider strict market rule decides' },
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const out = await runOutcome(() => patientMarketSignal(reads, 'sub_1', {}));
    if (out.kind !== 'unexpected-success') return out;
    const v = out.value as Record<string, unknown>;
    if (v && typeof v === 'object' && Object.keys(v).length === 0) return { kind: 'signal-empty' };
    return out;
  },
});

describe('P12-11e fail-closed matrix — P12-11a (PR 639) and P12-11b (PR 642) converted sites (tests only, no class F)', () => {
  const permissive: string[] = [];
  let cells = 0;
  let skipped = 0;

  for (const row of rows) {
    for (const condition of CONDITIONS) {
      const expected = row.expected[condition];
      if (!expected) {
        skipped++;
        it(`${row.id} [${condition}] NOT APPLICABLE — documented reason recorded`, () => {
          expect(row.naReason[condition] && row.naReason[condition]!.length).toBeGreaterThan(10);
        });
        continue;
      }
      cells++;
      it(`${row.id} [${row.op}] ${condition} -> non-permissive outcome`, async () => {
        const outcome = await row.run(condition);
        if (outcome.kind === 'unexpected-success') permissive.push(`${row.id}/${condition}`);
        expect(outcome).toEqual(expected);
      });
    }
  }

  it('client surface pins: NO class F op exists on the tested clients; only class A/B ops and narrow ZoneReads helper methods', () => {
    const { ops } = opsFor('wrongSubject');
    const reads = zoneProfilesFor('wrongSubject').reads;
    expect([typeof ops.profileFacts, typeof ops.scanLiveSubs, typeof ops.surgicalIntakeMissing]).toEqual(['function', 'function', 'function']);
    expect([typeof reads.exists, typeof reads.factsOf, typeof reads.localesOf, typeof reads.marketOf]).toEqual(['function', 'function', 'function', 'function']);
    const opsAny = ops as unknown as Record<string, unknown>;
    const readsAny = reads as unknown as Record<string, unknown>;
    for (const classF of ['displayNames', 'resolveSubByPhone', 'confirmAddressPhone', 'liftOwnOptOut', 'profileCreatedAt', 'listDisplayNames']) {
      expect(opsAny[classF]).toBeUndefined();
      expect(readsAny[classF]).toBeUndefined();
    }
    // class F candidate strings never passed to the port handlers: for scanProfiles only `mode`, `liveOnly`, `limit`, `afterSub` keys go over the wire
    return (async () => {
      const { ops, handlers } = opsFor('wrongSubject');
      handlers.scanProfiles.mockImplementationOnce(async () => ({ items: [], next: null }));
      await ops.scanLiveSubs(null, 10);
      const sent = handlers.scanProfiles.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(Object.keys(sent).sort()).toEqual(['limit', 'liveOnly', 'mode']);
    })();
  });

  it('caller subject filter pinned on ZoneReads calls even when owner fails (no unscoped read)', async () => {
    for (const condition of ['ownerDown', 'ownerSlow', 'replayedRequest'] as const) {
      const { reads, delegate } = zoneProfilesFor(condition);
      await runOutcome(() => reads.exists('sub_expected_42'));
      expect(delegate.findUnique.mock.calls[0]?.[0]).toEqual({ where: { sub: 'sub_expected_42' }, select: { sub: true } });
    }
  });

  it('unregistered ZoneReads reader refuses 503 ZONE_READ_UNAVAILABLE through converted recall.instruct (no silent empty/exists default)', async () => {
    const z = new ZoneReads(); // nobody registered PatientProfile reader and no remote resolver -> ZoneReads.of throws 503
    const profiles = new PatientProfileReads(z);
    const upsert = jest.fn();
    const svc = new (RecallService as any)({ recallItem: { upsert } }, { assertEnabled: async () => undefined }, {}, {}, {}, profiles) as any;
    const out = await runOutcome(() => svc.instruct('actor_1', { sub: 'sub_1', kind: 'FOLLOW_UP', dueAt: '2027-02-01T00:00:00Z', approvalRef: 'approval:123456' }));
    expect(out).toMatchObject({ kind: 'refused', status: 503 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('chunked factsOf never returns a partial map when a later chunk fails (105 subs -> chunk 1 OK, chunk 2 down)', async () => {
    let call = 0;
    const z = new ZoneReads();
    z.provide('PatientProfile', {
      findMany: jest.fn(async (args: { where: { sub: { in: string[] } } }) => {
        call++;
        if (call === 2) throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'chunk 2 owner down');
        return args.where.sub.in.map((sub) => ({ sub, market: 'EG', preferredLocale: 'ar' }));
      }),
    } as never);
    const profiles = new PatientProfileReads(z);
    const subs = Array.from({ length: 105 }, (_, i) => `sub_${i}`);
    await expect(profiles.factsOf(subs)).rejects.toMatchObject({ status: 503 });
    expect(call).toBe(2);
  });

  // Positive controls: distinguish healthy owner from failure outcomes (proves matrix is not vacuously red everywhere)
  it('positive control A: healthy owner lets recall.instruct upsert and returns row (contrast with refusal cells)', async () => {
    const z = new ZoneReads();
    z.provide('PatientProfile', { findUnique: jest.fn(async () => ({ sub: 'sub_1' })), findMany: jest.fn(async () => []) } as never);
    const upsert = jest.fn(async () => ({ id: 'rec_ok' }));
    const svc = new (RecallService as any)({ recallItem: { upsert }, auditLog: { create: jest.fn(async () => ({})) } }, { assertEnabled: async () => undefined }, {}, {}, {}, new PatientProfileReads(z)) as any;
    const r = await svc.instruct('actor_1', { sub: 'sub_1', kind: 'FOLLOW_UP', dueAt: '2027-02-01T00:00:00Z', approvalRef: 'approval:123456' });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(r).toBeDefined();
  });

  it('positive control B: healthy profile with hasEmail=true adds EMAIL outer channel in patient-notice.send (contrast with restrictive cells)', async () => {
    const handlers = { profileFacts: jest.fn(async () => FACTS_OK) };
    const ops = new PatientProfileOps({} as never, { get: () => ({ get: () => handlers }) } as never);
    const prisma = { message: { findUnique: jest.fn(async () => null) } };
    const engagement = { listDevices: jest.fn(async () => []), notify: jest.fn(async () => ['msg_ok']), registerDeliveryGuard: jest.fn() };
    const svc = new (PatientNoticeService as any)(prisma, engagement, ops) as any;
    svc.preferenceMap = async () => new Proxy({}, { get: () => true });
    svc.refAllowed = async () => true;
    svc.counts = async () => ({ day: 0, week: 0, burst: 0 });
    const kind = Object.keys(NOTICE_CATALOGUE)[0] as never;
    const r = await svc.send('sub_1', kind, { refId: 'ref_1', eventKey: 'ev_healthy' });
    expect(r.status).toBe('QUEUED');
    if (r.status === 'QUEUED') expect(r.channels).toContain('EMAIL');
  });

  it('positive control C: healthy market signal states market to booking owner (contrast with {} on failure)', async () => {
    const z = new ZoneReads();
    z.provide('PatientProfile', { findUnique: jest.fn(async () => ({ market: 'EG' })), findMany: jest.fn(async () => []) } as never);
    const sig = await patientMarketSignal(new PatientProfileReads(z), 'sub_1', {});
    expect(sig).toEqual({ patientMarket: 'EG' });
  });

  it('absent / unknown subject domain refusals (wrong/absent subject authority: never treated as present or complete)', async () => {
    // journey.enrol: profileFacts returns exists:false -> not enrolled NO_PERSON, never enrolled
    const absentHandlers = { profileFacts: jest.fn(async () => FACTS_ABSENT) };
    const absentOps = new PatientProfileOps({} as never, { get: () => ({ get: () => absentHandlers }) } as never);
    const jSvc = new (JourneyRunnerService as any)({}, {}, {}, {}, {}, {}, {}, absentOps) as any;
    jSvc.defFor = async () => ({ key: 'J', custom: null });
    const enr = await jSvc.enrol({ sub: 'sub_absent', journeyKey: 'J', now: NOW });
    expect(enr).toEqual({ enrolled: false, reason: 'NO_PERSON' });

    // recall.instruct: exists=false -> 404 PATIENT_NOT_FOUND, no upsert
    const zNull = new ZoneReads();
    zNull.provide('PatientProfile', { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) } as never);
    const upsert = jest.fn();
    const rSvc = new (RecallService as any)({ recallItem: { upsert } }, { assertEnabled: async () => undefined }, {}, {}, {}, new PatientProfileReads(zNull)) as any;
    await expect(rSvc.instruct('actor_1', { sub: 'sub_absent', kind: 'FOLLOW_UP', dueAt: '2027-02-01T00:00:00Z', approvalRef: 'approval:123456' })).rejects.toMatchObject({ status: 404, code: 'PATIENT_NOT_FOUND' });
    expect(upsert).not.toHaveBeenCalled();

    // surgical intake incomplete: owner returns requested missing field -> 400 REGISTRATION_INCOMPLETE (never lets incomplete case start)
    const reqField = surgicalIntakeRequiredFields()[0];
    const incHandlers = { surgicalIntakeMissing: jest.fn(async () => ({ missing: [reqField] })) };
    const incOps = new PatientProfileOps({} as never, { get: () => ({ get: () => incHandlers }) } as never);
    const sSvc = Object.create(SurgicalCareService.prototype) as { profiles: unknown; assertIntakeComplete: (s: string) => Promise<void> };
    sSvc.profiles = incOps;
    await expect(sSvc.assertIntakeComplete('sub_inc')).rejects.toMatchObject({ status: 400, code: 'REGISTRATION_INCOMPLETE' });
  });

  it('matrix self-check: exact accounting (cells + documented skips == total cells), zero silent skips, zero permissive outcomes', () => {
    expect(rows.map((r) => r.id)).toEqual([
      'B1 journey-runner.enrol', 'B2 journey-runner.stopFacts', 'B3 lifecycle-state.reconcileBatch', 'B4 referral-qualification.evaluate',
      'B5 patient-notice.send', 'B6 surgical-care.assertIntakeComplete', 'A1 recall.instruct', 'A2 wallet.grantCaregiver',
      'A3 lab-identity.namedSubs', 'A4 diagnostics.compare market flag gate', 'A5 records.vaultWritable market flag gate',
      'A6 cohort-data.languagesOf', 'A7 patientMarketSignal (whatsapp-booking / assistant booking signal)',
    ]);
    const totalCells = rows.length * CONDITIONS.length;
    const silentSkips = rows.flatMap((r) => CONDITIONS.filter((c) => !r.expected[c] && !(r.naReason[c] && r.naReason[c]!.length > 10)).map((c) => `${r.id}:${c}`));
    expect(silentSkips).toEqual([]);
    expect(cells + skipped).toBe(totalCells);
    expect(cells).toBeGreaterThanOrEqual(45);
    expect(permissive).toEqual([]);
  });
});
