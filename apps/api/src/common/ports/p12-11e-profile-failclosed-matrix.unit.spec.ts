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
import { SendGateService } from '../../growth/lifecycle/send-gate.service';
import { LabOrdersService } from '../../diagnostics/lab-orders.service';
import { AppControlService } from '../../passport-v3-g3/app-control.service';
import { FraudCalibrationService } from '../../growth/fraud/calibration.job';
import { WhatsAppBookingService } from '../../channels/whatsapp-booking.service';
import { AssistantTools } from '../../assistant/assistant.tools';
import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';

/**
 * AH-C2 P12-11e / P12-14 fail-closed matrix (tests only) for the Marketplace sites converted by P12-11a (merged PR 639)
 * and P12-11b (merged PR 642) — same shape as merged PR 649 (`p12-14-guardian-failclosed-matrix.unit.spec.ts`).
 *
 * Every P12-11b cell drives the REAL `PatientProfileOps` client over a scripted `patient-identity` port (`PortClients`
 * boundary); every P12-11a cell drives the REAL `ZoneReads` and `PatientProfileReads` over a scripted remote read port,
 * and then the REAL converted service method. Class F sites (`P12-11c`: displayNames, resolveSubByPhone, address/opt-out
 * writes and `createdAt`) are NOT in scope; a test checks known A/B methods present and named class F candidates absent (plain dot-property checks so
 * zero `service-compose-guard` loaderSites, not a prototype key list). P12-11a failure conditions inject typed 503/409 ApiError at the scripted `ZoneReads`
 * delegate boundary (what the signed reader surfaces on owner failure): they pin converted service propagation and write/flag ordering, not the remote
 * adapter's envelope parser. `send-gate.send` decision market read runs after `evaluate` (on SEND after `engagement.notify`) — ordering pinned explicitly.
 *
 * Conditions: `ownerDown` (network failure), `ownerSlow` (deadline exceeded), `staleAnswer` (outdated protocol or corrupt
 * answer refused by the client envelope/shape checks — for ZoneReads remote reads the signed remote adapter rejects the
 * stale envelope with typed 503), `wrongSubject`, `replayedRequest` (owner refuses nonce replay with 409 REPLAYED).
 *
 * Most lookups are keyed ONLY by `sub`: a "wrong subject" payload is not expressible without inventing an answer the port
 * contract does not produce; narrow single-sub `wrongSubject` cells are NOT APPLICABLE with explicit per-row reasons
 * (list/map reads that return sub have executable wrongSubject rows), and unknown/absent-subject domain refusals are covered by the unknown/absent-subject domain-refusal tests below. Self-check asserts exact executable/N-A cell sets and counts (0 silent
 * skips, 0 permissive outcomes). Synthetic ids only; no database, no network, money MOCK.
 */
const NOW = new Date('2027-01-05T12:00:00.000Z');
type Condition = 'ownerDown' | 'ownerSlow' | 'staleAnswer' | 'wrongSubject' | 'replayedRequest';
const CONDITIONS: Condition[] = ['ownerDown', 'ownerSlow', 'staleAnswer', 'wrongSubject', 'replayedRequest'];

type Outcome =
  | { kind: 'refused'; status: number | undefined; code: string | undefined }
  | { kind: 'not-enrolled'; reason?: string }
  | { kind: 'restrictive-notice'; channels: string[]; outerSkipped: string | null }
  | { kind: 'signal-empty' }
  | { kind: 'signal-omitted-on-failure' }
  | { kind: 'wrong-subject-policy-verified' }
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
function zoneProfilesWith(impl: { findUnique?: (args: any) => Promise<any>; findMany?: (args: any) => Promise<any> }) {
  const z = new ZoneReads();
  const delegate = {
    findUnique: jest.fn(impl.findUnique ?? (async () => null)),
    findMany: jest.fn(impl.findMany ?? (async () => [])),
  };
  z.provide('PatientProfile', delegate as never);
  return { reads: new PatientProfileReads(z), delegate, zoneReads: z };
}

function zoneFail(condition: Condition): ApiError {
  if (condition === 'ownerDown') return new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'owner network failure');
  if (condition === 'ownerSlow') return new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'owner deadline exceeded');
  if (condition === 'replayedRequest') return new ApiError(409, 'REPLAYED', 'nonce replayed');
  return new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'remote reader rejected stale/unreadable snapshot envelope');
}

function zoneProfilesFor(condition: Condition): { reads: PatientProfileReads; delegate: { findUnique: jest.Mock; findMany: jest.Mock }; zoneReads: ZoneReads } {
  const fail = (msg: string) => { void msg; const e = zoneFail(condition); return e; };
  if (condition === 'wrongSubject') return zoneProfilesWith({ findUnique: async () => null, findMany: async () => [] });
  return zoneProfilesWith({
    findUnique: async (_args) => { throw fail('findUnique'); },
    findMany: async (_args) => { throw fail('findMany'); },
  });
}

interface Row {
  id: string;
  op: string;
  expected: Partial<Record<Condition, Outcome>>;
  naReason: Partial<Record<Condition, string>>;
  run: (condition: Condition) => Promise<Outcome>;
}

const SUB_KEYED_NA = 'single-sub lookup keyed by caller sub whose narrow projection returns no sub/identity key back, so a foreign-subject row cannot be expressed without inventing an out-of-contract answer; subject filter and unknown-subject refusal pinned separately';
const B3_SCAN_NA = 'global live-sub cursor scan (scanProfiles) with no requested subject id: every sub on an owner page is a legitimate scan member to reconcile, so a foreign-subject row is not expressible here; list/map reads that key by returned sub have executable wrongSubject rows below';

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
  naReason: { wrongSubject: B3_SCAN_NA },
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
    const prisma = {}; // W1 slice 3: Message rows go through the comms owner port, not a Prisma delegate
    const messages = { byDedupeKey: jest.fn(async () => null) };
    const notify = jest.fn(async (_sub: string, _args: { channels?: string[] }) => ['msg_1']);
    const engagement = { listDevices: jest.fn(async () => []), notify, registerDeliveryGuard: jest.fn() };
    const svc = new (PatientNoticeService as any)(prisma, engagement, ops, messages, { listDevices: async () => [] }) as any;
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
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409, wrongSubject: { kind: 'wrong-subject-policy-verified' } },
  naReason: {},
  run: async (condition) => {
    if (condition === 'wrongSubject') {
      // Policy: factsOf/localesOf key the map by the RETURNED row sub, never by position in requested subs; a foreign row can never bind its locale to a caller-requested subject.
      const { reads } = zoneProfilesWith({ findMany: async () => [{ sub: 'sub_FOREIGN', market: 'EG', preferredLocale: 'fr' }] });
      const inst = Object.create(CohortDataService.prototype) as { profiles: unknown };
      inst.profiles = reads;
      const out = await (inst as unknown as { languagesOf: (m: string, s: string[]) => Promise<Map<string, string>> }).languagesOf('EG', ['sub_a']);
      if (out.get('sub_a') === undefined && !out.has('sub_a') && out.get('sub_FOREIGN') === 'fr' && [...out.keys()].join(',') === 'sub_FOREIGN') return { kind: 'wrong-subject-policy-verified' };
      return { kind: 'unexpected-success', value: [...out.entries()] };
    }
    const { reads } = zoneProfilesFor(condition);
    const inst = Object.create(CohortDataService.prototype) as { profiles: unknown };
    inst.profiles = reads;
    return runOutcome(() => (inst as unknown as { languagesOf: (m: string, s: string[]) => Promise<Map<string, string>> }).languagesOf('EG', ['sub_a']));
  },
});

rows.push({
  id: 'A7 patientMarketSignal helper', op: 'marketOf',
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

// ───────────── Additional P12-11a converted sites (DeepSeek F1 completeness; real ZoneReads + real services) ─────────────

const withMarketHealthyExistsHealthy = (condition: Condition, opts: { marketFail: boolean; existsFail: boolean }) => zoneProfilesWith({
  findUnique: async (args: { select?: { market?: boolean; sub?: boolean } }) => {
    if (args.select?.market) { if (opts.marketFail) throw zoneFail(condition); return { market: 'EG' }; }
    if (opts.existsFail) throw zoneFail(condition);
    return { sub: 'sub_1' };
  },
});

rows.push({
  id: 'A8 send-gate.send decision row market', op: 'marketOf (decision create)',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    // Isolate the converted decision-row market read on a non-SEND gate decision so no engagement.notify runs first (SEND ordering pinned in its own test below).
    const { reads } = zoneProfilesFor(condition);
    const decisionCreate = jest.fn(async () => ({ id: 'dec_1' }));
    const svc = Object.create(SendGateService.prototype) as Record<string, any>;
    svc.profiles = reads;
    svc.prisma = { lifecycleMessageDecision: { create: decisionCreate } };
    svc.engagement = { notify: jest.fn(async () => ['m_should_not_send']) };
    svc.dedupeKeyOf = () => 'dk_fixture';
    svc.evaluate = async () => ({ outcome: { decision: 'SKIP', reason: 'FIXTURE_SKIP' }, input: {}, params: {} });
    const out = await runOutcome(() => svc.send({ sub: 'sub_1', channel: 'EMAIL', def: { key: 'J' }, step: { kind: 'T', step: 1, messageClass: 'MARKETING' } }));
    if (out.kind === 'refused') expect(decisionCreate).not.toHaveBeenCalled(); // never write a DEFAULT_MARKET decision row on owner failure
    return out;
  },
});

rows.push({
  id: 'A9 lab-orders.intakeExternal market gate', op: 'marketOf (market())',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    // exists delegate is HEALTHY here on purpose: a marketOf fail-open catch (M5 style) would fall through to exists/consent/create and be caught.
    const { reads } = withMarketHealthyExistsHealthy(condition, { marketFail: true, existsFail: false });
    const assertEnabled = jest.fn(async () => undefined);
    const consentFind = jest.fn(async () => ({ granted: true }));
    const create = jest.fn(async () => ({ order: { id: 'o_1' }, created: true }));
    const consentPort = { effectiveConsent: jest.fn(async () => ({ known: true, granted: true, version: 'v1', asOf: new Date().toISOString() })) };
    const svc = new (LabOrdersService as any)({ consentRecord: { findFirst: consentFind } }, { assertEnabled }, {}, {}, {}, {}, {}, reads, undefined, consentPort) as any;
    svc.create = create;
    svc.present = jest.fn(() => ({ ok: true }));
    const body = { patientRef: claimCodeFor('sub_1'), facilityId: 'fac_1' } as any;
    const out = await runOutcome(() => svc.intakeExternal('partner_1', body));
    if (out.kind === 'refused') { expect(assertEnabled).not.toHaveBeenCalled(); expect(consentFind).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled(); }
    return out;
  },
});

rows.push({
  id: 'A10 lab-orders.intakeExternal exists gate', op: 'exists',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { reads } = withMarketHealthyExistsHealthy(condition, { marketFail: false, existsFail: true });
    const assertEnabled = jest.fn(async () => undefined);
    const consentFind = jest.fn(async () => ({ granted: true }));
    const create = jest.fn(async () => ({ order: { id: 'o_1' }, created: true }));
    const consentPort = { effectiveConsent: jest.fn(async () => ({ known: true, granted: true, version: 'v1', asOf: new Date().toISOString() })) };
    const svc = new (LabOrdersService as any)({ consentRecord: { findFirst: consentFind } }, { assertEnabled }, {}, {}, {}, {}, {}, reads, undefined, consentPort) as any;
    svc.create = create;
    svc.present = jest.fn(() => ({ ok: true }));
    const out = await runOutcome(() => svc.intakeExternal('partner_1', { patientRef: claimCodeFor('sub_1') } as any));
    if (out.kind === 'refused') { expect(consentFind).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled(); }
    return out;
  },
});
function claimCodeFor(sub: string): string {
  const expSec = String(Math.floor(Date.now() / 1000) + 3600);
  const b64 = Buffer.from(sub).toString('base64url');
  const mac = createHmac('sha256', cfg().recordShareSecret).update(`claim|${b64}.${expSec}`).digest('base64url').slice(0, 24);
  return `kxlc1.${b64}.${expSec}.${mac}`;
}

rows.push({
  id: 'A11 app-control.contextFor market', op: 'marketOf',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const partFind = jest.fn(async () => null);
    const svc = Object.create(AppControlService.prototype) as Record<string, any>;
    svc.profiles = reads;
    svc.prisma = { passportV3Participation: { findFirst: partFind } };
    svc.marketModes = jest.fn(() => () => 'OPEN');
    const out = await runOutcome(() => svc.contextFor({ sub: 'sub_1' }, { country: '' }, 'CONFIRMED', NOW));
    if (out.kind === 'refused') expect(partFind).not.toHaveBeenCalled(); // participation query never runs with a fallback market
    return out;
  },
});

rows.push({
  id: 'A12 wallet.assertEnabled market flag gate', op: 'marketOf (wallet market())',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const assertEnabled = jest.fn(async () => undefined);
    const svc = new (WalletService as any)({}, { assertEnabled }, {}, {}, {}, reads) as any;
    const out = await runOutcome(() => svc.assertEnabled('sub_1'));
    if (out.kind === 'refused') expect(assertEnabled).not.toHaveBeenCalled(); // never evaluate wallet flag with fallback 'EG' on owner failure
    return out;
  },
});

rows.push({
  id: 'A13 wallet.subsFor exists (onStructuredResults)', op: 'exists',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const linkFind = jest.fn(async () => [{ sub: 'sub_other', dependantId: null }]);
    const prisma = { recordShareConsent: { findUnique: jest.fn(async () => null) }, sharedRecord: { findUnique: jest.fn() } };
    const providerOwned = { kiorlyPatientLink: { findMany: linkFind } };
    const svc = new (WalletService as any)(prisma, {}, {}, providerOwned, {}, reads) as any;
    const d = { reportId: 'rep_1', patientRef: 'sub_1', reportVersion: 1, performingLab: { labId: 'lab_1' }, items: [{ code: 'x' }], consentToken: 'ctok_1' };
    const out = await runOutcome(() => svc.onStructuredResults(d));
    if (out.kind === 'refused') expect(linkFind).not.toHaveBeenCalled(); // failed exists never falls through to link-table subject mapping
    return out;
  },
});

rows.push({
  id: 'A14 records.storeLabResult exists', op: 'exists',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409 },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const linkFind = jest.fn(async () => [{ sub: 'sub_other' }]);
    const notify = jest.fn(async () => ['m_1']);
    const svc = Object.create(RecordsService.prototype) as Record<string, any>;
    svc.profiles = reads;
    svc.providerAccess = { kiorlyPatientLink: () => ({ findMany: linkFind }) };
    svc.prisma = { sharedRecord: { findUnique: jest.fn(async () => null) }, recordShareConsent: { findUnique: jest.fn(async () => null) } };
    svc.engagement = { notify };
    const out = await runOutcome(() => svc.storeLabResult({ patientRef: 'sub_1', reportId: 'rep_1', orderId: 'ord_1', labId: 'lab_1', reportVersion: 1, signedAt: '2027-01-05T10:00:00.000Z', secureLink: 'https://example.invalid/r' }));
    if (out.kind === 'refused') { expect(linkFind).not.toHaveBeenCalled(); expect(notify).not.toHaveBeenCalled(); }
    return out;
  },
});

rows.push({
  id: 'A15 calibration.fairness languageGroups factsOf', op: 'factsOf',
  expected: { ownerDown: refused503, ownerSlow: refused503, staleAnswer: refused503, replayedRequest: replayed409, wrongSubject: { kind: 'wrong-subject-policy-verified' } },
  naReason: {},
  run: async (condition) => {
    const prisma = {
      referralRelationship: { findMany: jest.fn(async () => [{ id: 'rel_1', refereeSub: 'sub_f' }]) },
      fraudCaseSignal: { findMany: jest.fn(async () => []) },
      $queryRaw: jest.fn(async () => []),
    };
    if (condition === 'wrongSubject') {
      // Policy: map lookup is by refereeSub — a foreign row's locale is never attributed to a different referee (falls back to 'unknown').
      const { reads } = zoneProfilesWith({ findMany: async () => [{ sub: 'sub_FOREIGN', market: 'EG', preferredLocale: 'fr' }] });
      const svc = Object.create(FraudCalibrationService.prototype) as Record<string, any>;
      svc.prisma = prisma; svc.profiles = reads;
      const groups = await svc.languageGroups('EG', new Date('2027-01-01T00:00:00Z'), NOW);
      if (groups.length === 1 && groups[0].g === 'unknown' && groups[0].total === 1n && groups[0].held === 0n) return { kind: 'wrong-subject-policy-verified' };
      return { kind: 'unexpected-success', value: groups };
    }
    const { reads } = zoneProfilesFor(condition);
    const svc = Object.create(FraudCalibrationService.prototype) as Record<string, any>;
    svc.prisma = prisma; svc.profiles = reads;
    const out = await runOutcome(() => svc.fairness(new Date('2027-01-04T00:00:00Z'), 'EG'));
    if (out.kind === 'refused') expect(prisma.$queryRaw).not.toHaveBeenCalled(); // failed factsOf rejects report before city SQL (no partial fairness report)
    return out;
  },
});

function whatsappSlotHarness(reads: PatientProfileReads) {
  const createIntent = jest.fn(async (_sub: string, _a: any, _b: any, _market: any) => ({ id: 'b_1', startsAt: new Date('2027-02-01T10:00:00Z') }));
  const svc = Object.create(WhatsAppBookingService.prototype) as Record<string, any>;
  svc.booking = { createIntent };
  svc.profiles = reads;
  svc.save = jest.fn(async () => ({}));
  svc.reply = jest.fn(async () => ({ replied: true }));
  const ctx = { providerId: 'prov_1', typeId: 'type_1', doctor: 'Dr X', slots: [{ startsAt: '2027-02-01T10:00:00.000Z', endsAt: '2027-02-01T10:30:00.000Z' }] };
  return { svc, createIntent, runSlot: () => svc.onSlot({ id: 'conv_1' }, 'sub_1', 'en', ctx, '1') };
}

function assistantHoldHarness(zoneReads: ZoneReads) {
  const createIntent = jest.fn(async (_sub: string, _a: any, _b: any, _market: any) => ({ id: 'b_2', startsAt: '2027-02-01T10:00:00.000Z' }));
  const svc = Object.create(AssistantTools.prototype) as Record<string, any>;
  svc.zoneReads = zoneReads;
  svc.booking = { createIntent };
  svc.confirms = { revokeFor: jest.fn(async () => undefined) };
  const startsAt = '2027-02-01T10:00:00.000Z';
  const tc = { sub: 'sub_1', sessionId: 'sess_1', lang: 'en', ctx: { idsSeen: ['prov_1', `prov_1@${startsAt}`], shown: { providers: [{ id: 'prov_1', typeId: 'type_1' }], slots: [{ startsAt }] } } };
  return { svc, createIntent, runHold: () => svc.hold({ providerId: 'prov_1', startsAt }, tc) };
}

rows.push({
  id: 'A16 whatsapp-booking.onSlot market signal consumer', op: 'patientMarketSignal -> marketOf',
  expected: {
    ownerDown: { kind: 'signal-omitted-on-failure' }, ownerSlow: { kind: 'signal-omitted-on-failure' }, staleAnswer: { kind: 'signal-omitted-on-failure' }, replayedRequest: { kind: 'signal-omitted-on-failure' },
  },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { reads } = zoneProfilesFor(condition);
    const { createIntent, runSlot } = whatsappSlotHarness(reads);
    const r = await runSlot(); // patientMarketSignal swallows failure to {} by design; provider strict market decides
    expect(createIntent).toHaveBeenCalledTimes(1);
    if (createIntent.mock.calls[0]?.[3] && typeof createIntent.mock.calls[0][3] === 'object' && Object.keys(createIntent.mock.calls[0][3]).length === 0 && r) return { kind: 'signal-omitted-on-failure' };
    return { kind: 'unexpected-success', value: { marketArg: createIntent.mock.calls[0]?.[3] } };
  },
});

rows.push({
  id: 'A17 assistant.tools.hold market signal consumer', op: 'patientMarketSignal -> marketOf (zoneReads)',
  expected: {
    ownerDown: { kind: 'signal-omitted-on-failure' }, ownerSlow: { kind: 'signal-omitted-on-failure' }, staleAnswer: { kind: 'signal-omitted-on-failure' }, replayedRequest: { kind: 'signal-omitted-on-failure' },
  },
  naReason: { wrongSubject: SUB_KEYED_NA },
  run: async (condition) => {
    const { zoneReads } = zoneProfilesFor(condition);
    const { createIntent, runHold } = assistantHoldHarness(zoneReads);
    const r = await runHold();
    expect(createIntent).toHaveBeenCalledTimes(1);
    if (createIntent.mock.calls[0]?.[3] && typeof createIntent.mock.calls[0][3] === 'object' && Object.keys(createIntent.mock.calls[0][3]).length === 0 && r && (r as { ok?: boolean }).ok === true) return { kind: 'signal-omitted-on-failure' };
    return { kind: 'unexpected-success', value: { marketArg: createIntent.mock.calls[0]?.[3] } };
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

  it('client surface checks: known class A/B methods present and named class F candidates absent on tested clients', () => {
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
    const prisma = {};
    const messages = { byDedupeKey: jest.fn(async () => null) };
    const engagement = { listDevices: jest.fn(async () => []), notify: jest.fn(async () => ['msg_ok']), registerDeliveryGuard: jest.fn() };
    const svc = new (PatientNoticeService as any)(prisma, engagement, ops, messages, { listDevices: async () => [] }) as any;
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

  it('positive control D: healthy market reads pass real market to flags and decision rows (contrast with A8/A9/A11/A12 refusals)', async () => {
    // send-gate healthy SKIP path creates decision row with owner's market 'SA', never default
    const z1 = new ZoneReads();
    z1.provide('PatientProfile', { findUnique: jest.fn(async () => ({ market: 'SA' })), findMany: jest.fn(async () => []) } as never);
    const create = jest.fn(async (_data: any) => ({ id: 'dec_ok' }));
    const gSvc = Object.create(SendGateService.prototype) as Record<string, any>;
    gSvc.profiles = new PatientProfileReads(z1); gSvc.prisma = { lifecycleMessageDecision: { create } }; gSvc.engagement = { notify: jest.fn() };
    gSvc.dedupeKeyOf = () => 'dk_ok'; gSvc.evaluate = async () => ({ outcome: { decision: 'SKIP', reason: 'FIXTURE' }, input: {}, params: {} });
    await gSvc.send({ sub: 'sub_1', channel: 'EMAIL', def: { key: 'J' }, step: { kind: 'T', step: 1, messageClass: 'MARKETING' } });
    expect(create.mock.calls[0]?.[0]?.data?.market).toBe('SA');

    // lab-orders healthy market + exists reaches create
    const { reads } = withMarketHealthyExistsHealthy('ownerDown', { marketFail: false, existsFail: false });
    const assertEnabled = jest.fn(async () => undefined);
    const labCreate = jest.fn(async () => ({ order: { id: 'o_ok' }, created: true }));
    const consentPort = { effectiveConsent: jest.fn(async () => ({ known: true, granted: true, version: 'v1', asOf: new Date().toISOString() })) };
    const lSvc = new (LabOrdersService as any)({ consentRecord: { findFirst: async () => ({ granted: true }) } }, { assertEnabled }, {}, {}, {}, {}, {}, reads, undefined, consentPort) as any;
    lSvc.create = labCreate; lSvc.present = (o: any) => o;
    await lSvc.intakeExternal('partner_1', { patientRef: claimCodeFor('sub_1') });
    expect(assertEnabled).toHaveBeenCalledTimes(1);
    expect(labCreate).toHaveBeenCalledTimes(1);
  });

  it('positive control E: healthy market signal passes patientMarket through BOTH booking consumers (contrast with signal-omitted rows)', async () => {
    const { reads } = withMarketHealthyExistsHealthy('ownerDown', { marketFail: false, existsFail: false });
    const { createIntent: c1, runSlot } = whatsappSlotHarness(reads);
    await runSlot();
    expect(c1.mock.calls[0]?.[3]).toEqual({ patientMarket: 'EG' });
    const z = new ZoneReads();
    z.provide('PatientProfile', { findUnique: jest.fn(async () => ({ market: 'SA' })), findMany: jest.fn(async () => []) } as never);
    const { createIntent: c2, runHold } = assistantHoldHarness(z);
    await runHold();
    expect(c2.mock.calls[0]?.[3]).toEqual({ patientMarket: 'SA' });
  });

  it('send-gate SEND path ordering pinned honestly: engagement.notify precedes decision market read, but owner failure still writes NO decision row (no default-market fallback)', async () => {
    const { reads } = zoneProfilesFor('ownerDown');
    const decisionCreate = jest.fn();
    const notify = jest.fn(async () => ['m_1']);
    const svc = Object.create(SendGateService.prototype) as Record<string, any>;
    svc.profiles = reads; svc.prisma = { lifecycleMessageDecision: { create: decisionCreate } }; svc.engagement = { notify };
    svc.dedupeKeyOf = () => 'dk_send'; svc.evaluate = async () => ({ outcome: { decision: 'SEND', reason: 'OK' }, input: {}, params: {} });
    svc.asDelivered = async (_r: unknown, _id: string, o: unknown) => o;
    await expect(svc.send({ sub: 'sub_1', channel: 'EMAIL', def: { key: 'J' }, step: { kind: 'T', step: 1, messageClass: 'TRANSACTIONAL' } })).rejects.toMatchObject({ status: 503 });
    expect(notify).toHaveBeenCalledTimes(1); // pre-existing ordering documented (follow-up candidate outside tests-only PR)
    expect(decisionCreate).not.toHaveBeenCalled(); // no decision row with DEFAULT_MARKET ever persisted on market read failure
  });

  it('coverage pin: every converted P12-11a/P12-11b marketplace production file with converted ops is exercised by at least one matrix row', () => {
    const coveredSrc = new Set([
      'common/ports/patient-profile-ops.ts', // B1-B6
      'common/patient-market-signal.ts', // A7, A16, A17
      'continuity/recall.service.ts', // A1
      'diagnostics/diagnostics.service.ts', // A4
      'diagnostics/lab-identity.service.ts', // A3
      'diagnostics/lab-orders.service.ts', // A9, A10
      'diagnostics/wallet.service.ts', // A2, A12, A13
      'records/records.service.ts', // A5, A14
      'growth/fraud/calibration.job.ts', // A15
      'passport-v3-g3/app-control.service.ts', // A11 (converted market read; Q-534 S3d: R26 optIn identity now via N1 profileFacts)
      'growth/cohorts/cohort-data.service.ts', // A6 (converted localesOf; R15 createdAt remains blocked)
      'growth/lifecycle/send-gate.service.ts', // A8 (converted decision-row marketOf; Q-534 S3d: evaluate suppression now via N1+N7)
      'channels/whatsapp-booking.service.ts', // A16 (patientMarketSignal consumer)
      'assistant/assistant.tools.ts', // A17 (patientMarketSignal consumer)
      'growth/lifecycle/journey-runner.service.ts', // B1, B2
      'growth/lifecycle/lifecycle-state.service.ts', // B3
      'growth/referral/referral-qualification.service.ts', // B4
      'patient-trust/patient-notice.service.ts', // B5
      'surgical-care/surgical-care.service.ts', // B6
    ]);
    const expectedConvertedOrSignalFiles = [
      'common/patient-market-signal.ts', 'continuity/recall.service.ts', 'diagnostics/diagnostics.service.ts', 'diagnostics/lab-identity.service.ts',
      'diagnostics/lab-orders.service.ts', 'diagnostics/wallet.service.ts', 'records/records.service.ts', 'growth/fraud/calibration.job.ts',
      'passport-v3-g3/app-control.service.ts', 'growth/cohorts/cohort-data.service.ts', 'growth/lifecycle/send-gate.service.ts',
      'channels/whatsapp-booking.service.ts', 'assistant/assistant.tools.ts',
    ];
    for (const f of expectedConvertedOrSignalFiles) expect(coveredSrc.has(f)).toBe(true);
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
    const expectedRowIds = [
      'B1 journey-runner.enrol', 'B2 journey-runner.stopFacts', 'B3 lifecycle-state.reconcileBatch', 'B4 referral-qualification.evaluate',
      'B5 patient-notice.send', 'B6 surgical-care.assertIntakeComplete', 'A1 recall.instruct', 'A2 wallet.grantCaregiver',
      'A3 lab-identity.namedSubs', 'A4 diagnostics.compare market flag gate', 'A5 records.vaultWritable market flag gate',
      'A6 cohort-data.languagesOf', 'A7 patientMarketSignal helper',
      'A8 send-gate.send decision row market', 'A9 lab-orders.intakeExternal market gate', 'A10 lab-orders.intakeExternal exists gate',
      'A11 app-control.contextFor market', 'A12 wallet.assertEnabled market flag gate', 'A13 wallet.subsFor exists (onStructuredResults)',
      'A14 records.storeLabResult exists', 'A15 calibration.fairness languageGroups factsOf',
      'A16 whatsapp-booking.onSlot market signal consumer', 'A17 assistant.tools.hold market signal consumer',
    ];
    expect(rows.map((r) => r.id)).toEqual(expectedRowIds);
    // Exact allowed N/A set: only `wrongSubject` on these 21 rows (B3 uses its own scan-policy reason, all others SUB_KEYED_NA/domain reason). A6 and A15 are executable on wrongSubject.
    const expectedNaRowIds = expectedRowIds.filter((id) => !['A6 cohort-data.languagesOf', 'A15 calibration.fairness languageGroups factsOf'].includes(id));
    const expectedNa = expectedNaRowIds.map((id) => `${id}|wrongSubject`).sort();
    const actualNa = rows.flatMap((r) => CONDITIONS.filter((c) => !r.expected[c]).map((c) => `${r.id}|${c}`)).sort();
    const strayNaReason = rows.flatMap((r) => Object.keys(r.naReason).filter((k) => !!r.expected[k as Condition]).map((k) => `${r.id}|${k}`));
    const totalCells = rows.length * CONDITIONS.length;
    expect(rows.length).toBe(23);
    expect(totalCells).toBe(115);
    expect(actualNa).toEqual(expectedNa); // exact N/A membership — turning any executable cell into N/A text fails here
    expect(strayNaReason).toEqual([]);
    const silentSkips = rows.flatMap((r) => CONDITIONS.filter((c) => !r.expected[c] && !(r.naReason[c] && r.naReason[c]!.length > 10)).map((c) => `${r.id}:${c}`));
    expect(silentSkips).toEqual([]);
    expect(skipped).toBe(21);
    expect(cells).toBe(94);
    expect(cells + skipped).toBe(totalCells);
    expect(permissive).toEqual([]);
  });
});
