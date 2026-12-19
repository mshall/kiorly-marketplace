/**
 * V7-J growth measurement (V7 section 15): pure metric definitions, event schema validation and aggregation. No I/O, no clock reads (`now` is passed in).
 * Privacy: events carry a pseudonymous subject key, closed enums and small integers only. There is no free text, no document or provider name, no query,
 * no invitation token, no address, no medical content. Imported records are never users; waitlist entries are never bookings.
 * Targets are PLANNING TARGETS, never results: a metric with no matured denominator reports null, never a made-up number.
 */
import { createHmac } from 'node:crypto';

export const COHORT_KINDS = ['INDEPENDENT', 'PROVIDER_INVITED', 'HOUSEHOLD_DELEGATE'] as const;
export type CohortKind = (typeof COHORT_KINDS)[number];
export const SURFACES = ['WEB', 'APP'] as const;
export const OUTCOMES = ['SUCCESS', 'FAILURE', 'DENIED'] as const;
export type Outcome = (typeof OUTCOMES)[number];
/** The only task kinds: what kind of useful task, never what it contained. */
export const TASK_KINDS = ['ORGANIZE_REPORT', 'SAVE_DOCTOR', 'ADD_APPOINTMENT', 'PREPARE_VISIT', 'SHARE_SELECTED', 'OPEN_DOCUMENT', 'ADD_EXPENSE', 'FAMILY_ACCESS'] as const;
export const EVENT_NAMES = [
  'signup_started', 'signup_completed', 'passport_activated', 'invitation_sent', 'invitation_activated',
  'first_task', 'document_retrieval', 'meaningful_return', 'direct_rebook', 'observed_need',
  'provider_connected', 'waitlist_joined', 'waitlist_opt_out', 'support_contact', 'record_imported',
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export interface GrowthEvent {
  eventId: string; name: EventName; subjectKey: string; cohortKind: CohortKind; surface: 'WEB' | 'APP'; market: string;
  isStaff: boolean; isSynthetic: boolean; outcome: Outcome; readBackOk: boolean; taskKind: string | null;
  /** Only for provider_connected: how many institutions the person is now linked to (0..50). */
  connectedProviders: number | null; occurredAt: Date;
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const MARKET = /^[A-Z]{2}$/;
const ALLOWED_KEYS = ['eventId', 'name', 'cohortKind', 'surface', 'market', 'outcome', 'readBackOk', 'taskKind', 'connectedProviders', 'occurredAt'];
export class GrowthMetricsError extends Error { constructor(readonly code: string, message: string) { super(message); } }
const bad = (code: string, m: string) => new GrowthMetricsError(code, m);

/** Input event as the server-side caller supplies it (subject id and staff/synthetic flags come from the session, never from the client body). */
export interface RawEventInput { eventId: string; name: string; cohortKind: string; surface?: string; market?: string; outcome?: string; readBackOk?: boolean; taskKind?: string; connectedProviders?: number; occurredAt?: string | Date; [k: string]: unknown }
export interface ServerContext { subjectId: string; isStaff: boolean; isSynthetic: boolean; salt: string }

export const subjectKeyOf = (subjectId: string, salt: string) => createHmac('sha256', salt).update(subjectId).digest('hex').slice(0, 32);

/** Closed whitelist. Unknown keys (query, documentName, token, address, notes ...) are rejected, never stored. */
export function validateEvent(e: RawEventInput, ctx: ServerContext, now: Date): GrowthEvent {
  for (const k of Object.keys(e)) if (!ALLOWED_KEYS.includes(k)) throw bad('GM_FIELD_NOT_ALLOWED', `field "${k.slice(0, 30)}" is not allowed in growth analytics`);
  if (!ctx.salt || ctx.salt.length < 16) throw bad('GM_SALT_MISSING', 'subject pseudonymisation salt is not configured');
  if (!ID.test(String(e.eventId))) throw bad('GM_EVENT_ID_INVALID', 'eventId must be 8-64 characters [A-Za-z0-9_-]');
  if (!(EVENT_NAMES as readonly string[]).includes(e.name)) throw bad('GM_EVENT_NOT_ALLOWED', `event "${String(e.name).slice(0, 30)}" is not whitelisted`);
  if (!(COHORT_KINDS as readonly string[]).includes(e.cohortKind)) throw bad('GM_COHORT_INVALID', 'cohortKind must be INDEPENDENT|PROVIDER_INVITED|HOUSEHOLD_DELEGATE');
  const surface = e.surface ?? 'WEB'; if (!(SURFACES as readonly string[]).includes(surface)) throw bad('GM_SURFACE_INVALID', 'surface must be WEB|APP');
  const market = e.market ?? 'EG'; if (!MARKET.test(market)) throw bad('GM_MARKET_INVALID', 'market must be ISO-3166 alpha-2');
  const outcome = e.outcome ?? 'SUCCESS'; if (!(OUTCOMES as readonly string[]).includes(outcome)) throw bad('GM_OUTCOME_INVALID', 'outcome must be SUCCESS|FAILURE|DENIED');
  if (e.taskKind !== undefined && !(TASK_KINDS as readonly string[]).includes(e.taskKind)) throw bad('GM_TASK_INVALID', 'taskKind is not in the closed task list');
  if (e.connectedProviders !== undefined && !(Number.isInteger(e.connectedProviders) && e.connectedProviders >= 0 && e.connectedProviders <= 50)) throw bad('GM_COUNT_INVALID', 'connectedProviders must be an integer 0..50');
  if (e.name === 'provider_connected' && e.connectedProviders === undefined) throw bad('GM_COUNT_REQUIRED', 'provider_connected needs connectedProviders');
  if (e.name === 'first_task' && e.taskKind === undefined) throw bad('GM_TASK_REQUIRED', 'first_task needs taskKind');
  const at = e.occurredAt ? new Date(e.occurredAt) : now;
  if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + 5 * 60_000) throw bad('GM_TIME_INVALID', 'occurredAt must be a valid time, not in the future');
  return { eventId: e.eventId, name: e.name as EventName, subjectKey: subjectKeyOf(ctx.subjectId, ctx.salt), cohortKind: e.cohortKind as CohortKind, surface: surface as 'WEB' | 'APP', market, isStaff: ctx.isStaff, isSynthetic: ctx.isSynthetic, outcome: outcome as Outcome, readBackOk: e.readBackOk === true, taskKind: e.taskKind ?? null, connectedProviders: e.connectedProviders ?? null, occurredAt: at };
}

// ---------------------------------------------------------------- metric definitions
export interface MetricDefinition {
  key: string; label: string; source: string; denominator: string; cohortWindowDays: number; exclusions: string; deduplication: string;
  maturityDays: number; cost: string; owner: string; confidenceRule: string;
  /** Planning target (not an outcome). */ target: { op: '>=' | 'range'; value: number; max?: number; unit: string } | null;
  /** false: owned by another source (organisation registry, finance); this module does not compute it and says so. */ computedHere: boolean;
}
const EXCL = 'Staff and synthetic events; failures and authorization denials are reported in their own counters and never hidden in the rate.';
const DEDUP = 'One row per eventId; one count per pseudonymous subject per metric; a person on app and web counts once.';
const OWNER = 'Growth measurement (V7-J), reviewed by the founder';
const CONF = 'LOW below 30 in the denominator, MEDIUM below 300, HIGH from 300; cells below the minimum cell size are suppressed.';
export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  { key: 'signup_completion', label: 'Signup completion', source: 'signup_started, signup_completed', denominator: 'subjects with signup_started, started at least 1 day ago', cohortWindowDays: 7, exclusions: EXCL, deduplication: DEDUP, maturityDays: 1, cost: 'Rows in GrowthMetricEvent; one indexed scan per report', owner: OWNER, confidenceRule: CONF, target: { op: '>=', value: 0.85, unit: 'rate' }, computedHere: true },
  { key: 'signup_abandonment', label: 'Signup abandonment', source: 'signup_started, signup_completed', denominator: 'same as signup completion', cohortWindowDays: 7, exclusions: EXCL, deduplication: DEDUP, maturityDays: 1, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'first_task_completion', label: 'First useful task (read-back confirmed)', source: 'signup_completed, first_task with outcome SUCCESS and readBackOk', denominator: 'subjects with signup_completed at least 7 days ago', cohortWindowDays: 7, exclusions: EXCL + ' A login or an unconfirmed save is not first value.', deduplication: DEDUP, maturityDays: 7, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: '>=', value: 0.8, unit: 'rate' }, computedHere: true },
  { key: 'time_to_value_hours', label: 'Time to value (median hours, signup to first confirmed task)', source: 'signup_completed, first_task', denominator: 'subjects that reached first value', cohortWindowDays: 7, exclusions: EXCL, deduplication: DEDUP, maturityDays: 7, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'document_retrieval_success', label: 'Document retrieval success', source: 'document_retrieval', denominator: 'eligible retrieval attempts that were not authorization denials', cohortWindowDays: 30, exclusions: EXCL + ' Retrievals of documents that are unavailable, corrected or revoked by design are DENIED, not failures.', deduplication: 'One row per eventId', maturityDays: 0, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: '>=', value: 0.99, unit: 'rate' }, computedHere: true },
  { key: 'return_d7', label: 'Meaningful return by day 7', source: 'first_task (first value), meaningful_return with readBackOk', denominator: 'subjects whose first value is at least 7 days old', cohortWindowDays: 7, exclusions: EXCL + ' A return is a confirmed useful task on a later day, not an app open.', deduplication: DEDUP, maturityDays: 7, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'return_d30', label: 'Meaningful return by day 30', source: 'same as D7', denominator: 'subjects whose first value is at least 30 days old', cohortWindowDays: 30, exclusions: EXCL, deduplication: DEDUP, maturityDays: 30, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'return_d90', label: 'Meaningful return by day 90', source: 'same as D7', denominator: 'subjects whose first value is at least 90 days old', cohortWindowDays: 90, exclusions: EXCL, deduplication: DEDUP, maturityDays: 90, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'direct_rebooking', label: 'Direct rebooking', source: 'first_task, direct_rebook', denominator: 'subjects with first value at least 30 days old', cohortWindowDays: 30, exclusions: EXCL + ' Waitlist entries are not bookings.', deduplication: DEDUP, maturityDays: 30, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'repeat_observed_need', label: 'Repeat observed need', source: 'observed_need', denominator: 'subjects with at least one observed_need', cohortWindowDays: 90, exclusions: EXCL, deduplication: 'Distinct calendar days per subject', maturityDays: 0, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'multi_institution', label: 'Linked to more than one institution', source: 'passport_activated, provider_connected', denominator: 'subjects with passport_activated', cohortWindowDays: 90, exclusions: EXCL, deduplication: DEDUP, maturityDays: 0, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: '>=', value: 0.1, unit: 'rate' }, computedHere: true },
  { key: 'invitation_activation', label: 'Eligible invitation activation', source: 'invitation_sent, invitation_activated', denominator: 'PROVIDER_INVITED subjects with invitation_sent at least 14 days ago', cohortWindowDays: 14, exclusions: EXCL + ' Opt-outs and bounced invitations are removed from the eligible set by the sender, not counted as failures here.', deduplication: DEDUP, maturityDays: 14, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: '>=', value: 0.4, unit: 'rate' }, computedHere: true },
  { key: 'activated_passports', label: 'Activated Passports (distinct people)', source: 'passport_activated', denominator: 'none (count)', cohortWindowDays: 180, exclusions: EXCL + ' Imported records (record_imported) are counted separately and are never users.', deduplication: DEDUP, maturityDays: 0, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: 'range', value: 15000, max: 25000, unit: 'count in six months' }, computedHere: true },
  { key: 'monthly_active_users', label: 'Monthly active patient users (app and web, no double count)', source: 'meaningful_return and first_task with readBackOk in the window', denominator: 'none (count)', cohortWindowDays: 30, exclusions: EXCL, deduplication: 'Distinct pseudonymous subject across web and app', maturityDays: 0, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: 'range', value: 5000, max: 10000, unit: 'count per month' }, computedHere: true },
  { key: 'waitlist_interest', label: 'Waitlist interest and opt-out', source: 'waitlist_joined, waitlist_opt_out', denominator: 'distinct waitlist subjects', cohortWindowDays: 180, exclusions: EXCL + ' Never equated with bookings or activation.', deduplication: DEDUP, maturityDays: 0, cost: 'Same scan', owner: OWNER, confidenceRule: CONF, target: { op: 'range', value: 3000, max: 5000, unit: 'count interested' }, computedHere: true },
  { key: 'support_burden', label: 'Support contacts per 100 activated Passports', source: 'support_contact, passport_activated', denominator: 'activated Passports in the window', cohortWindowDays: 30, exclusions: EXCL, deduplication: 'One row per eventId', maturityDays: 0, cost: 'Support staff time (outside this module)', owner: OWNER, confidenceRule: CONF, target: null, computedHere: true },
  { key: 'institutions_acquired_active', label: 'Institutions acquired (180 in 6 months) and active (140+)', source: 'Organization registry and provider onboarding KPIs (OB-19), not patient events', denominator: 'n/a', cohortWindowDays: 180, exclusions: 'Test organizations', deduplication: 'One per organization', maturityDays: 0, cost: 'n/a', owner: 'Provider success', confidenceRule: 'Owned by the registry', target: { op: '>=', value: 180, unit: 'count in six months (30 per month); 140+ active' }, computedHere: false },
] as const;

// ---------------------------------------------------------------- aggregation
export interface MetricValue { key: string; value: number | null; numerator: number | null; denominator: number | null; suppressed: boolean; confidence: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH'; maturity: 'MATURE' | 'IMMATURE' | 'N/A'; targetStatus: 'NO_TARGET' | 'NOT_MEASURED' | 'PLANNING_TARGET_MET' | 'PLANNING_TARGET_NOT_MET'; targetNote: string }
export interface CohortReport { cohortKind: CohortKind; metrics: MetricValue[]; failures: { firstTaskFailures: number; documentRetrievalFailures: number }; denials: { documentRetrievalDenials: number; firstTaskDenials: number } }
export interface GrowthReport {
  from: string; to: string; minCell: number; computedAt: string;
  excluded: { staff: number; synthetic: number; duplicates: number };
  /** Imported records are shown on their own line and are never users. */ importedRecords: number;
  distinctSubjects: number; cohorts: CohortReport[]; overall: MetricValue[];
  notComputedHere: string[]; disclaimer: string;
}
export interface ReportOptions { now: Date; from: Date; to: Date; minCell: number; includeSynthetic?: boolean }
const DAY = 86_400_000;

const conf = (n: number): MetricValue['confidence'] => (n === 0 ? 'NONE' : n < 30 ? 'LOW' : n < 300 ? 'MEDIUM' : 'HIGH');
function statusOf(def: MetricDefinition | undefined, v: number | null): Pick<MetricValue, 'targetStatus' | 'targetNote'> {
  if (!def?.target) return { targetStatus: 'NO_TARGET', targetNote: 'No planning target defined' };
  const t = def.target;
  const note = t.op === 'range' ? `planning target ${t.value}-${t.max} ${t.unit}` : `planning target >= ${t.value} ${t.unit}`;
  if (v === null) return { targetStatus: 'NOT_MEASURED', targetNote: note };
  const met = t.op === 'range' ? v >= t.value : v >= t.value;
  return { targetStatus: met ? 'PLANNING_TARGET_MET' : 'PLANNING_TARGET_NOT_MET', targetNote: note };
}
function make(key: string, num: number | null, den: number | null, o: { minCell: number; mature?: boolean; ratio?: boolean; value?: number | null }): MetricValue {
  const def = METRIC_DEFINITIONS.find((d) => d.key === key);
  const mature = o.mature ?? true;
  const suppressed = den !== null && den > 0 && den < o.minCell;
  let value: number | null = null;
  if (o.value !== undefined) value = suppressed ? null : o.value;
  else if (num !== null && den !== null && den > 0 && !suppressed) value = num / den;
  if (!mature) value = null;
  return { key, value, numerator: suppressed || !mature ? null : num, denominator: suppressed ? null : den, suppressed, confidence: den === null ? 'NONE' : conf(den), maturity: mature ? 'MATURE' : 'IMMATURE', ...statusOf(def, value) };
}

const firstBy = (evs: GrowthEvent[]) => { const m = new Map<string, GrowthEvent>(); for (const e of [...evs].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) if (!m.has(e.subjectKey)) m.set(e.subjectKey, e); return m; };
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function computeCohort(evs: GrowthEvent[], o: ReportOptions): { metrics: MetricValue[]; failures: CohortReport['failures']; denials: CohortReport['denials'] } {
  const { now, minCell } = o;
  const by = (n: EventName, f?: (e: GrowthEvent) => boolean) => evs.filter((e) => e.name === n && (!f || f(e)));
  const valuable = (e: GrowthEvent) => e.outcome === 'SUCCESS' && e.readBackOk;
  const started = firstBy(by('signup_started')), completed = firstBy(by('signup_completed'));
  const firstValue = firstBy(by('first_task', valuable));
  const m: MetricValue[] = [];

  const startedMature = [...started.values()].filter((e) => now.getTime() - e.occurredAt.getTime() >= DAY);
  const done = startedMature.filter((e) => completed.has(e.subjectKey)).length;
  m.push(make('signup_completion', done, startedMature.length, { minCell }));
  const comp = m[m.length - 1];
  m.push({ ...comp, key: 'signup_abandonment', numerator: comp.denominator === null ? null : (comp.denominator - (comp.numerator ?? 0)), value: comp.denominator ? (comp.denominator - (comp.numerator ?? 0)) / comp.denominator : null, ...statusOf(undefined, null) });

  const signedUp7 = [...completed.values()].filter((e) => now.getTime() - e.occurredAt.getTime() >= 7 * DAY);
  const reached = signedUp7.filter((e) => { const f = firstValue.get(e.subjectKey); return f && f.occurredAt.getTime() - e.occurredAt.getTime() <= 7 * DAY && f.occurredAt >= e.occurredAt; });
  m.push(make('first_task_completion', reached.length, signedUp7.length, { minCell }));
  const hours = reached.map((e) => (firstValue.get(e.subjectKey)!.occurredAt.getTime() - e.occurredAt.getTime()) / 3_600_000);
  m.push(make('time_to_value_hours', hours.length, hours.length, { minCell, value: median(hours) }));

  const ret = by('meaningful_return', valuable);
  for (const d of [7, 30, 90]) {
    const cohort = [...firstValue.values()].filter((e) => now.getTime() - e.occurredAt.getTime() >= d * DAY);
    const back = cohort.filter((f) => ret.some((r) => r.subjectKey === f.subjectKey && r.occurredAt.getTime() - f.occurredAt.getTime() > DAY && r.occurredAt.getTime() - f.occurredAt.getTime() <= d * DAY)).length;
    m.push(make(`return_d${d}`, back, cohort.length, { minCell }));
  }
  const c30 = [...firstValue.values()].filter((e) => now.getTime() - e.occurredAt.getTime() >= 30 * DAY);
  const rebooked = new Set(by('direct_rebook', (e) => e.outcome === 'SUCCESS' && e.readBackOk).map((e) => e.subjectKey));
  m.push(make('direct_rebooking', c30.filter((e) => rebooked.has(e.subjectKey)).length, c30.length, { minCell }));

  const needDays = new Map<string, Set<string>>();
  for (const e of by('observed_need')) { const s = needDays.get(e.subjectKey) ?? new Set(); s.add(e.occurredAt.toISOString().slice(0, 10)); needDays.set(e.subjectKey, s); }
  m.push(make('repeat_observed_need', [...needDays.values()].filter((s) => s.size >= 2).length, needDays.size, { minCell }));

  const activated = new Set(by('passport_activated', (e) => e.outcome === 'SUCCESS').map((e) => e.subjectKey));
  const maxLinks = new Map<string, number>();
  for (const e of by('provider_connected', (e) => e.outcome === 'SUCCESS')) maxLinks.set(e.subjectKey, Math.max(maxLinks.get(e.subjectKey) ?? 0, e.connectedProviders ?? 0));
  m.push(make('multi_institution', [...activated].filter((k) => (maxLinks.get(k) ?? 0) >= 2).length, activated.size, { minCell }));

  const sent = firstBy(by('invitation_sent')), actv = new Set(by('invitation_activated', (e) => e.outcome === 'SUCCESS').map((e) => e.subjectKey));
  const sentMature = [...sent.values()].filter((e) => now.getTime() - e.occurredAt.getTime() >= 14 * DAY);
  m.push(make('invitation_activation', sentMature.filter((e) => actv.has(e.subjectKey)).length, sentMature.length, { minCell }));

  m.push(make('activated_passports', activated.size, null, { minCell, value: activated.size }));
  const since = now.getTime() - 30 * DAY;
  const mau = new Set([...by('meaningful_return', valuable), ...by('first_task', valuable)].filter((e) => e.occurredAt.getTime() > since && e.occurredAt <= now).map((e) => e.subjectKey));
  m.push(make('monthly_active_users', mau.size, null, { minCell, value: mau.size }));

  const wl = new Set(by('waitlist_joined').map((e) => e.subjectKey)), out = new Set(by('waitlist_opt_out').map((e) => e.subjectKey));
  m.push(make('waitlist_interest', wl.size, null, { minCell, value: wl.size }));
  const optOutRate = make('waitlist_opt_out_rate', [...out].filter((k) => wl.has(k)).length, wl.size, { minCell }); m.push(optOutRate);
  const support = by('support_contact').length;
  m.push(make('support_burden', support, activated.size, { minCell, value: activated.size ? (support / activated.size) * 100 : null }));

  const docs = by('document_retrieval');
  const ok = docs.filter((e) => e.outcome === 'SUCCESS' && e.readBackOk).length, fail = docs.filter((e) => e.outcome === 'FAILURE' || (e.outcome === 'SUCCESS' && !e.readBackOk)).length;
  m.push(make('document_retrieval_success', ok, ok + fail, { minCell }));
  return { metrics: m, failures: { firstTaskFailures: by('first_task', (e) => e.outcome === 'FAILURE' || (e.outcome === 'SUCCESS' && !e.readBackOk)).length, documentRetrievalFailures: fail }, denials: { documentRetrievalDenials: docs.filter((e) => e.outcome === 'DENIED').length, firstTaskDenials: by('first_task', (e) => e.outcome === 'DENIED').length } };
}

/** Independent users, provider invitations and household delegates are reported separately and never merged into one rate. */
export function computeGrowthReport(all: GrowthEvent[], o: ReportOptions): GrowthReport {
  const seen = new Set<string>(); let duplicates = 0, staff = 0, synthetic = 0; const real: GrowthEvent[] = [];
  for (const e of all) {
    if (e.occurredAt < o.from || e.occurredAt > o.to) continue;
    if (seen.has(e.eventId)) { duplicates++; continue; }
    seen.add(e.eventId);
    if (e.isStaff) { staff++; continue; }
    if (e.isSynthetic && !o.includeSynthetic) { synthetic++; continue; }
    real.push(e);
  }
  const cohorts = COHORT_KINDS.map((k) => { const c = computeCohort(real.filter((e) => e.cohortKind === k), o); return { cohortKind: k, ...c }; });
  const people = real.filter((e) => e.name !== 'record_imported');
  // Overall counts de-duplicate a person across cohorts, surfaces and app/web.
  const overall = computeCohort(people, o).metrics.filter((x) => ['activated_passports', 'monthly_active_users', 'waitlist_interest', 'multi_institution'].includes(x.key));
  return {
    from: o.from.toISOString(), to: o.to.toISOString(), minCell: o.minCell, computedAt: o.now.toISOString(), excluded: { staff, synthetic, duplicates },
    importedRecords: real.filter((e) => e.name === 'record_imported').length, distinctSubjects: new Set(people.map((e) => e.subjectKey)).size, cohorts, overall,
    notComputedHere: METRIC_DEFINITIONS.filter((d) => !d.computedHere).map((d) => d.key),
    disclaimer: 'Targets are planning targets, not results. Recalibrate after 30 active organizations. A missed target never justifies weaker privacy or coercion.',
  };
}
