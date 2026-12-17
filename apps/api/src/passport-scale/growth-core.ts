/**
 * PASSPORT_SCALE_01 s27: growth measurement. PURE: the versioned event dictionary, event validation, and the metric set.
 *
 * Analytics identifiers are pseudonymous and separate from clinical keys: the caller hands in a raw subject id once, the server turns it into HMAC(analyticsKey, kind:id) and keeps
 * only that. Events carry no raw contact, no free-text health query, no document detail and no sharing token (the validator rejects those keys and value shapes).
 * People, accounts, bookings, relationships and records are different units and are never added together. Unlinked records are never reported as unique patients.
 */
export const DICTIONARY_VERSION = 'growth-dictionary/1';
export const PURPOSES = ['PRODUCT_ANALYTICS', 'LAUNCH_MEASUREMENT', 'COST_ATTRIBUTION'] as const;
export type Purpose = (typeof PURPOSES)[number];
export const SUBJECT_KINDS = ['RECORD', 'PERSON', 'ACCOUNT', 'BOOKING', 'RELATIONSHIP', 'WAITLIST'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
export const CHANNELS = ['WEB', 'MOBILE', 'RECEPTION', 'QR', 'LINK', 'SMS', 'EMAIL', 'WHATSAPP', 'API'] as const;
export const INVITATION_SOURCES = ['PROVIDER_INVITE', 'RECEPTION_QR', 'PORTAL_LINK', 'PATIENT_SEARCH', 'WAITLIST', 'REFERRAL'] as const;
export const COHORTS = ['TREATED', 'HOLDOUT'] as const;
export const ORIGINS = ['PROVIDER_ORIGINATED', 'MARKETPLACE_ORIGINATED', 'PATIENT_INITIATED'] as const;

type PropSpec = { type: 'enum'; values: readonly string[] } | { type: 'boolean' } | { type: 'ref' };
export interface EventDef { type: string; version: number; subjectKind: SubjectKind; purposes: Purpose[]; props: Record<string, PropSpec>; dedupe: 'EVENT_ID' | 'SUBJECT_ONCE' | 'SUBJECT_PROPREF'; dedupeRef?: string; description: string }
const ref: PropSpec = { type: 'ref' }; const bool: PropSpec = { type: 'boolean' };
const P1: Purpose[] = ['PRODUCT_ANALYTICS', 'LAUNCH_MEASUREMENT'];
export const EVENT_DICTIONARY: readonly EventDef[] = [
  { type: 'local_record.created', version: 1, subjectKind: 'RECORD', purposes: P1, props: { orgRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'A provider-local record exists (not a person)' },
  { type: 'person.linked', version: 1, subjectKind: 'PERSON', purposes: P1, props: { recordRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'Records resolved to one person after a verified link' },
  { type: 'registration.started', version: 1, subjectKind: 'ACCOUNT', purposes: P1, props: { source: { type: 'enum', values: INVITATION_SOURCES } }, dedupe: 'SUBJECT_ONCE', description: 'A registration was started' },
  { type: 'registration.completed', version: 1, subjectKind: 'ACCOUNT', purposes: P1, props: {}, dedupe: 'SUBJECT_ONCE', description: 'A registration was completed' },
  { type: 'account.activated', version: 1, subjectKind: 'ACCOUNT', purposes: P1, props: { personRef: ref, source: { type: 'enum', values: INVITATION_SOURCES }, cohort: { type: 'enum', values: COHORTS } }, dedupe: 'SUBJECT_ONCE', description: 'An account was activated' },
  { type: 'identity.verified', version: 1, subjectKind: 'PERSON', purposes: P1, props: {}, dedupe: 'SUBJECT_ONCE', description: 'Identity verified to the required level' },
  { type: 'portal.session', version: 1, subjectKind: 'ACCOUNT', purposes: P1, props: {}, dedupe: 'EVENT_ID', description: 'A portal session happened (counted by distinct account per window)' },
  { type: 'relationship.created', version: 1, subjectKind: 'RELATIONSHIP', purposes: P1, props: { personRef: ref, orgRef: ref, origin: { type: 'enum', values: ORIGINS } }, dedupe: 'SUBJECT_ONCE', description: 'A person to provider relationship exists; one per origin event' },
  { type: 'waitlist.joined', version: 1, subjectKind: 'WAITLIST', purposes: P1, props: {}, dedupe: 'SUBJECT_ONCE', description: 'A voluntary waitlist signup (entry reference only)' },
  { type: 'marketplace.opt_in', version: 1, subjectKind: 'PERSON', purposes: P1, props: {}, dedupe: 'SUBJECT_ONCE', description: 'A person voluntarily opted in to the Marketplace' },
  { type: 'marketplace.session', version: 1, subjectKind: 'ACCOUNT', purposes: P1, props: {}, dedupe: 'EVENT_ID', description: 'A Marketplace session happened' },
  { type: 'invitation.sent', version: 1, subjectKind: 'PERSON', purposes: ['LAUNCH_MEASUREMENT', 'COST_ATTRIBUTION'], props: { source: { type: 'enum', values: INVITATION_SOURCES }, cohort: { type: 'enum', values: COHORTS } }, dedupe: 'EVENT_ID', description: 'An invitation was sent (counted per person)' },
  { type: 'cohort.eligible', version: 1, subjectKind: 'PERSON', purposes: ['LAUNCH_MEASUREMENT', 'COST_ATTRIBUTION'], props: { cohort: { type: 'enum', values: COHORTS } }, dedupe: 'SUBJECT_ONCE', description: 'A person entered an eligible comparison cohort' },
  { type: 'booking.confirmed', version: 1, subjectKind: 'BOOKING', purposes: P1, props: { personRef: ref, channel: { type: 'enum', values: ['MARKETPLACE', 'DIRECT', 'PORTAL'] }, direct: bool }, dedupe: 'SUBJECT_ONCE', description: 'A booking was confirmed' },
  { type: 'booking.completed', version: 1, subjectKind: 'BOOKING', purposes: P1, props: { personRef: ref, channel: { type: 'enum', values: ['MARKETPLACE', 'DIRECT', 'PORTAL'] } }, dedupe: 'SUBJECT_ONCE', description: 'A booking was completed' },
  { type: 'arrival.eligible', version: 1, subjectKind: 'BOOKING', purposes: P1, props: {}, dedupe: 'SUBJECT_ONCE', description: 'An arrival was eligible for self check-in' },
  { type: 'checkin.self', version: 1, subjectKind: 'BOOKING', purposes: P1, props: {}, dedupe: 'SUBJECT_ONCE', description: 'The patient checked in without reception' },
  { type: 'consent.withdrawn', version: 1, subjectKind: 'PERSON', purposes: P1, props: { scope: { type: 'enum', values: ['MARKETPLACE', 'SHARING', 'COMMUNICATION'] } }, dedupe: 'EVENT_ID', description: 'A consent was withdrawn' },
  { type: 'share.attempted', version: 1, subjectKind: 'PERSON', purposes: P1, props: {}, dedupe: 'EVENT_ID', description: 'A sharing grant was attempted (no token, no document detail)' },
  { type: 'share.succeeded', version: 1, subjectKind: 'PERSON', purposes: P1, props: {}, dedupe: 'EVENT_ID', description: 'A sharing grant took effect' },
  { type: 'safety.false_link_confirmed', version: 1, subjectKind: 'PERSON', purposes: ['LAUNCH_MEASUREMENT'], props: {}, dedupe: 'EVENT_ID', description: 'Safety invariant: a confirmed false link (must stay zero)' },
  { type: 'safety.unauthorized_disclosure', version: 1, subjectKind: 'PERSON', purposes: ['LAUNCH_MEASUREMENT'], props: {}, dedupe: 'EVENT_ID', description: 'Safety invariant: an unauthorized disclosure (must stay zero)' },
];
export const defOf = (type: string, version: number): EventDef | undefined => EVENT_DICTIONARY.find((d) => d.type === type && d.version === version);

const BANNED_KEY = /(email|phone|mobile|msisdn|contact|name|address|query|search|note|text|message|diagnos|symptom|document|report|result|file|token|secret|password|otp|code|url|link)/i;
const EMAILISH = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONEISH = /^\+?[\d\s().-]{8,}$/;

export interface RawEvent { eventId: string; type: string; version: number; purpose: string; subject: { kind: string; id: string }; occurredAt: string; channel: string; market: string; synthetic: boolean; staff: boolean; props?: Record<string, unknown> }
export type EventCheck = { ok: true; def: EventDef; occurredAt: Date; props: Record<string, string | boolean> } | { ok: false; code: string; message: string };
export function validateEvent(e: Record<string, unknown>, now: Date): EventCheck {
  const keys = ['eventId', 'type', 'version', 'purpose', 'subject', 'occurredAt', 'channel', 'market', 'synthetic', 'staff', 'props'];
  for (const k of Object.keys(e)) if (!keys.includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', message: `Field ${k} is not part of the event envelope` };
  const r = e as unknown as RawEvent;
  if (typeof r.eventId !== 'string' || !/^[A-Za-z0-9_.:-]{8,80}$/.test(r.eventId)) return { ok: false, code: 'EVENT_ID_INVALID', message: 'eventId must be 8 to 80 safe characters' };
  if (typeof r.type !== 'string' || !Number.isInteger(r.version)) return { ok: false, code: 'TYPE_INVALID', message: 'type and integer version are required' };
  const def = defOf(r.type, r.version);
  if (!def) return { ok: false, code: 'EVENT_NOT_IN_DICTIONARY', message: `${r.type} v${r.version} is not in the dictionary` };
  if (!def.purposes.includes(r.purpose as Purpose)) return { ok: false, code: 'PURPOSE_NOT_ALLOWED', message: `${r.type} may only be used for ${def.purposes.join(', ')}` };
  if (!r.subject || r.subject.kind !== def.subjectKind || typeof r.subject.id !== 'string' || !r.subject.id || r.subject.id.length > 200) return { ok: false, code: 'SUBJECT_INVALID', message: `${r.type} needs a ${def.subjectKind} subject` };
  if (!(CHANNELS as readonly string[]).includes(r.channel)) return { ok: false, code: 'CHANNEL_INVALID', message: 'unknown channel' };
  if (typeof r.market !== 'string' || !/^[A-Za-z]{2}$/.test(r.market)) return { ok: false, code: 'MARKET_INVALID', message: 'market must be a 2 letter code' };
  if (typeof r.synthetic !== 'boolean' || typeof r.staff !== 'boolean') return { ok: false, code: 'MARKERS_REQUIRED', message: 'synthetic and staff markers are required booleans' };
  const at = new Date(r.occurredAt);
  if (typeof r.occurredAt !== 'string' || Number.isNaN(at.getTime())) return { ok: false, code: 'OCCURRED_AT_INVALID', message: 'occurredAt must be an ISO timestamp' };
  if (at.getTime() > now.getTime() + 5 * 60_000) return { ok: false, code: 'OCCURRED_AT_IN_FUTURE', message: 'occurredAt is in the future' };
  const props: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(r.props ?? {})) {
    if (BANNED_KEY.test(k) && !(k in def.props)) return { ok: false, code: 'PROP_BANNED', message: `Property ${k} looks like contact, free text, document or token data and is never accepted` };
    const spec = def.props[k];
    if (!spec) return { ok: false, code: 'PROP_NOT_IN_DICTIONARY', message: `${r.type} has no property ${k}` };
    if (spec.type === 'boolean') { if (typeof v !== 'boolean') return { ok: false, code: 'PROP_TYPE', message: `${k} must be boolean` }; props[k] = v; }
    else if (spec.type === 'enum') { if (typeof v !== 'string' || !spec.values.includes(v)) return { ok: false, code: 'PROP_ENUM', message: `${k} must be one of ${spec.values.join(', ')}` }; props[k] = v; }
    else { if (typeof v !== 'string' || !v || v.length > 120 || EMAILISH.test(v) || PHONEISH.test(v)) return { ok: false, code: 'PROP_REF_INVALID', message: `${k} must be an opaque reference, not contact data or a token` }; props[k] = v; }
  }
  return { ok: true, def, occurredAt: at, props };
}

/** Stable shape of what the server stores, so a replay with the same eventId and different content is detected. */
export const payloadFingerprint = (e: { type: string; version: number; subjectRef: string; occurredAt: Date; props: Record<string, unknown> }): string =>
  JSON.stringify([e.type, e.version, e.subjectRef, e.occurredAt.toISOString(), Object.entries(e.props).sort(([a], [b]) => a.localeCompare(b))]);

// ───────────────────────────── metrics ─────────────────────────────
export interface StoredEvent { type: string; subjectRef: string; occurredAt: Date; channel: string; synthetic: boolean; staff: boolean; props: Record<string, string | boolean>; market: string }
export type Unit = 'RECORDS' | 'PEOPLE' | 'ACCOUNTS' | 'BOOKINGS' | 'RELATIONSHIPS' | 'EVENTS' | 'RATE';
export interface Metric { id: string; label: string; unit: Unit; value: number; numerator?: number; denominator?: number; note?: string }
export type View = 'COMMERCIAL' | 'TEST_SYNTHETIC';
export interface Window { from: Date; to: Date }

/** Commercial figures never include synthetic or staff traffic. TEST_SYNTHETIC shows only synthetic traffic and is labelled so. */
export const selectView = (events: StoredEvent[], view: View): StoredEvent[] => events.filter((e) => (view === 'COMMERCIAL' ? !e.synthetic && !e.staff : e.synthetic && !e.staff));
const inW = (e: StoredEvent, w: Window) => e.occurredAt >= w.from && e.occurredAt < w.to;
const distinct = (xs: Iterable<string>) => new Set(xs).size;
const of = (events: StoredEvent[], type: string) => events.filter((e) => e.type === type);

/** Wilson score interval, 95%. */
export function wilson(k: number, n: number): { low: number; high: number } | null {
  if (n <= 0) return null; const z = 1.96; const p = k / n; const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n); const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (c - m) / d), high: Math.min(1, (c + m) / d) };
}

export function computeMetrics(all: StoredEvent[], w: Window, view: View) {
  const ev = selectView(all, view);
  const inWin = ev.filter((e) => inW(e, w));
  const before = ev.filter((e) => e.occurredAt < w.to);
  const mauFrom = new Date(w.to.getTime() - 30 * 86_400_000);
  const mau = (type: string) => distinct(before.filter((e) => e.type === type && e.occurredAt >= mauFrom).map((e) => e.subjectRef));

  const records = distinct(of(before, 'local_record.created').map((e) => e.subjectRef));
  const linkedRecords = distinct(of(before, 'person.linked').map((e) => String(e.props.recordRef ?? e.subjectRef)));
  const linkedPersons = distinct(of(before, 'person.linked').map((e) => e.subjectRef));
  // Providers per person from relationship events (person -> distinct orgs).
  const orgsByPerson = new Map<string, Set<string>>();
  for (const e of of(before, 'relationship.created')) { const p = String(e.props.personRef ?? ''); if (!p) continue; (orgsByPerson.get(p) ?? orgsByPerson.set(p, new Set()).get(p)!).add(String(e.props.orgRef ?? '')); }
  const multiProvider = [...orgsByPerson.values()].filter((s) => s.size >= 2).length;

  // Bookings per person ordered by EVENT time (arrival order is irrelevant).
  const confirmed = of(before, 'booking.confirmed').sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.subjectRef.localeCompare(b.subjectRef));
  const completed = of(before, 'booking.completed').sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.subjectRef.localeCompare(b.subjectRef));
  const firstConfirmedAt = new Map<string, Date>(); for (const e of confirmed) { const p = String(e.props.personRef); if (!firstConfirmedAt.has(p)) firstConfirmedAt.set(p, e.occurredAt); }
  const firstCompletedMp = new Map<string, Date>(); for (const e of completed) { if (e.props.channel !== 'MARKETPLACE') continue; const p = String(e.props.personRef); if (!firstCompletedMp.has(p)) firstCompletedMp.set(p, e.occurredAt); }
  const firstCompletedAny = new Map<string, Date>(); for (const e of completed) { const p = String(e.props.personRef); if (!firstCompletedAny.has(p)) firstCompletedAny.set(p, e.occurredAt); }
  const inRange = (d: Date) => d >= w.from && d < w.to;
  const repeats = confirmed.filter((e) => inW(e, w) && (firstConfirmedAt.get(String(e.props.personRef))?.getTime() ?? 0) < e.occurredAt.getTime());
  const directRebook = repeats.filter((e) => e.props.direct === true);

  const eligibleArrivals = of(inWin, 'arrival.eligible').length; const selfCheckins = of(inWin, 'checkin.self').length;
  const shareAtt = of(inWin, 'share.attempted').length; const shareOk = of(inWin, 'share.succeeded').length;
  const sources: Record<string, number> = {};
  for (const e of of(inWin, 'invitation.sent')) { const s = String(e.props.source ?? 'UNKNOWN'); sources[s] = (sources[s] ?? 0) + 1; }
  const invitedPeople = new Set(of(before, 'invitation.sent').filter((e) => e.props.source === 'PROVIDER_INVITE').map((e) => e.subjectRef));
  const activatedFromProviderInvite = of(inWin, 'account.activated').filter((e) => e.props.source === 'PROVIDER_INVITE').length;
  const patientInitiatedRel = of(inWin, 'relationship.created').filter((e) => e.props.origin === 'PATIENT_INITIATED').length;
  const providerOriginatedRel = of(inWin, 'relationship.created').filter((e) => e.props.origin === 'PROVIDER_ORIGINATED').length;
  const activatedAccounts = distinct(of(before, 'account.activated').map((e) => e.subjectRef));

  const metrics: Metric[] = [
    { id: 'distinct_local_records', label: 'Distinct local records', unit: 'RECORDS', value: records, note: 'Records are not people' },
    { id: 'uniquely_linked_persons', label: 'Uniquely linked persons', unit: 'PEOPLE', value: linkedPersons, note: 'Only records resolved by a verified link; unlinked records are never reported as unique patients' },
    { id: 'unlinked_records', label: 'Records not yet linked to a person', unit: 'RECORDS', value: Math.max(0, records - linkedRecords) },
    { id: 'activated_accounts', label: 'Activated accounts', unit: 'ACCOUNTS', value: activatedAccounts },
    { id: 'verified_identities', label: 'Verified identities', unit: 'PEOPLE', value: distinct(of(before, 'identity.verified').map((e) => e.subjectRef)) },
    { id: 'portal_mau', label: 'Portal monthly active users (30 days to window end)', unit: 'ACCOUNTS', value: mau('portal.session') },
    { id: 'multi_provider_people', label: 'People with two or more providers', unit: 'PEOPLE', value: multiProvider },
    { id: 'waitlist_signups', label: 'Waitlist signups', unit: 'PEOPLE', value: distinct(of(before, 'waitlist.joined').map((e) => e.subjectRef)), note: 'Entry references, not verified people' },
    { id: 'marketplace_opt_ins', label: 'Marketplace opt-ins', unit: 'PEOPLE', value: distinct(of(before, 'marketplace.opt_in').map((e) => e.subjectRef)) },
    { id: 'marketplace_mau', label: 'Marketplace monthly active users (30 days to window end)', unit: 'ACCOUNTS', value: mau('marketplace.session') },
    { id: 'first_confirmed_bookings', label: 'People whose first confirmed booking is in the window', unit: 'PEOPLE', value: [...firstConfirmedAt.values()].filter(inRange).length },
    { id: 'first_completed_marketplace', label: 'People whose first completed Marketplace booking is in the window', unit: 'PEOPLE', value: [...firstCompletedMp.values()].filter(inRange).length },
    { id: 'repeat_bookings', label: 'Repeat bookings confirmed in the window', unit: 'BOOKINGS', value: repeats.length },
    { id: 'direct_rebooking', label: 'Repeat bookings made directly with the provider', unit: 'BOOKINGS', value: directRebook.length, numerator: directRebook.length, denominator: repeats.length },
    { id: 'self_check_in', label: 'Self check-in among eligible arrivals', unit: 'RATE', value: eligibleArrivals ? selfCheckins / eligibleArrivals : 0, numerator: selfCheckins, denominator: eligibleArrivals },
    { id: 'consent_withdrawals', label: 'Consent withdrawals', unit: 'EVENTS', value: of(inWin, 'consent.withdrawn').length },
    { id: 'sharing_success', label: 'Sharing success', unit: 'RATE', value: shareAtt ? shareOk / shareAtt : 0, numerator: shareOk, denominator: shareAtt },
    { id: 'provider_to_patient_conversion', label: 'Provider invitations that became activated accounts', unit: 'RATE', value: invitedPeople.size ? activatedFromProviderInvite / invitedPeople.size : 0, numerator: activatedFromProviderInvite, denominator: invitedPeople.size },
    { id: 'patient_initiated_relationships', label: 'Patient-initiated provider relationships', unit: 'RELATIONSHIPS', value: patientInitiatedRel },
    { id: 'provider_originated_relationships', label: 'Provider-originated relationships', unit: 'RELATIONSHIPS', value: providerOriginatedRel },
    { id: 'patient_to_provider_conversion', label: 'Activated accounts that created a patient-initiated relationship', unit: 'RATE', value: activatedAccounts ? patientInitiatedRel / activatedAccounts : 0, numerator: patientInitiatedRel, denominator: activatedAccounts },
  ];
  return { view, label: view === 'COMMERCIAL' ? 'COMMERCIAL' : 'TEST_SYNTHETIC_NOT_COMMERCIAL', window: { from: w.from.toISOString(), to: w.to.toISOString() }, dictionaryVersion: DICTIONARY_VERSION, invitationSources: sources, metrics, excluded: { synthetic: all.filter((e) => e.synthetic).length, staff: all.filter((e) => e.staff).length }, notes: ['People, accounts, bookings, relationships and records are different units and are never added together.'] };
}

// ───────────────────────────── hypotheses ─────────────────────────────
export interface Hypothesis { id: string; label: string; target: string; numerator: number; denominator: number; rate: number | null; ci95: { low: number; high: number } | null; window: { from: string; to: string }; status: 'BELOW' | 'WITHIN' | 'ABOVE' | 'NOT_EVALUABLE'; immature: boolean; reason: string | null }
export const MIN_DENOMINATOR = 30;

export function evaluateHypotheses(all: StoredEvent[], w: Window, view: View, now: Date) {
  const ev = selectView(all, view).filter((e) => e.occurredAt < w.to);
  const win = ev.filter((e) => inW(e, w));
  const mk = (id: string, label: string, target: string, lo: number, hi: number | null, num: number, den: number, immature: boolean, immatureReason: string | null): Hypothesis => {
    const rate = den > 0 ? num / den : null;
    const small = den < MIN_DENOMINATOR;
    const status: Hypothesis['status'] = rate === null || immature || small ? 'NOT_EVALUABLE' : rate < lo ? 'BELOW' : hi !== null && rate > hi ? 'ABOVE' : 'WITHIN';
    return { id, label, target, numerator: num, denominator: den, rate, ci95: wilson(num, den), window: { from: w.from.toISOString(), to: w.to.toISOString() }, status, immature: immature || small, reason: immature ? immatureReason : small ? `Denominator ${den} is below ${MIN_DENOMINATOR}` : null };
  };
  const activatedByInvite = distinct(of(win, 'account.activated').filter((e) => e.props.source === 'PROVIDER_INVITE').map((e) => e.subjectRef));
  const invited = distinct(of(ev, 'invitation.sent').filter((e) => e.props.source === 'PROVIDER_INVITE' && inW(e, w)).map((e) => e.subjectRef));
  const regStarted = distinct(of(win, 'registration.started').map((e) => e.subjectRef)); const regDone = distinct(of(win, 'registration.completed').map((e) => e.subjectRef));
  const eligible = of(win, 'arrival.eligible').length; const self = of(win, 'checkin.self').length;
  // Return within 90 days: only people whose FIRST completed booking is at least 90 days before `now` (mature) count in the denominator.
  const completed = of(ev, 'booking.completed').sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const byPerson = new Map<string, Date[]>(); for (const e of completed) { const p = String(e.props.personRef); (byPerson.get(p) ?? byPerson.set(p, []).get(p)!).push(e.occurredAt); }
  let matureN = 0; let returned = 0; let immatureN = 0;
  for (const dates of byPerson.values()) {
    const first = dates[0]; if (!inW({ occurredAt: first } as StoredEvent, w)) continue;
    if (now.getTime() - first.getTime() < 90 * 86_400_000) { immatureN += 1; continue; }
    matureN += 1; if (dates.some((d) => d > first && d.getTime() - first.getTime() <= 90 * 86_400_000)) returned += 1;
  }
  const activeUsers = distinct(of(win, 'portal.session').map((e) => e.subjectRef)); const optIns = distinct(of(win, 'marketplace.opt_in').map((e) => e.subjectRef));
  const falseLinks = of(win, 'safety.false_link_confirmed').length; const disclosures = of(win, 'safety.unauthorized_disclosure').length;
  return {
    view, provisional: true as const, hypotheses: [
      mk('invitation_activation', 'Invitation activation', '40 to 60 percent', 0.4, 0.6, activatedByInvite, invited, false, null),
      mk('registration_completion', 'Registration completion', '85 percent or more', 0.85, null, regDone, regStarted, false, null),
      mk('self_check_in', 'Self check-in among eligible arrivals', '30 percent or more', 0.3, null, self, eligible, false, null),
      mk('return_within_90_days', 'Return within 90 days', '35 percent or more', 0.35, null, returned, matureN, matureN === 0 && immatureN > 0, `${immatureN} people have a first completed booking less than 90 days old`),
      mk('voluntary_opt_in', 'Voluntary opt-in among eligible active users', '20 percent or more', 0.2, null, optIns, activeUsers, false, null),
    ],
    immatureCohortPeople: immatureN,
    safety: { falseLinksConfirmed: falseLinks, unauthorizedDisclosures: disclosures, requiredZero: true as const, status: falseLinks === 0 && disclosures === 0 ? 'OK' as const : 'INVARIANT_VIOLATED' as const },
    notes: ['These are provisional hypotheses, not commitments. No conversion target justifies coercion.', 'Raw counts, windows and 95 percent Wilson intervals are shown; cohorts that have not matured are labelled.'],
  };
}

// ───────────────────────────── cost and attribution ─────────────────────────────
export const COST_CATEGORIES = ['MESSAGING', 'INCENTIVE', 'SUPPORT', 'ATTRIBUTED_ACQUISITION'] as const;
export interface CostLine { category: string; amountMinor: number; occurredAt: Date; synthetic: boolean }

/** Activation counts only when it happens within `windowDays` after that person's latest invitation (attribution window). */
/** An activation belongs to an account; the person behind it is joined through the optional personRef (a person pseudonym). */
const personOf = (e: StoredEvent): string => (typeof e.props.personRef === 'string' && e.props.personRef ? e.props.personRef : e.subjectRef);

export function attributedActivations(ev: StoredEvent[], windowDays: number): { attributed: Set<string>; unattributed: Set<string> } {
  const sent = new Map<string, Date>();
  for (const e of of(ev, 'invitation.sent')) { const cur = sent.get(e.subjectRef); if (!cur || e.occurredAt > cur) sent.set(e.subjectRef, e.occurredAt); }
  const attributed = new Set<string>(); const unattributed = new Set<string>();
  for (const e of of(ev, 'account.activated')) {
    const s = sent.get(personOf(e));
    if (s && e.occurredAt >= s && e.occurredAt.getTime() - s.getTime() <= windowDays * 86_400_000) attributed.add(e.subjectRef); else unattributed.add(e.subjectRef);
  }
  return { attributed, unattributed };
}

export function computeCosts(all: StoredEvent[], costs: CostLine[], w: Window, view: View, windowDays = 14) {
  const ev = selectView(all, view).filter((e) => e.occurredAt < w.to);
  const cost = costs.filter((c) => (view === 'COMMERCIAL' ? !c.synthetic : c.synthetic) && c.occurredAt >= w.from && c.occurredAt < w.to);
  const byCategory: Record<string, number> = {}; for (const c of cost) byCategory[c.category] = (byCategory[c.category] ?? 0) + c.amountMinor;
  const totalMinor = cost.reduce((s, c) => s + c.amountMinor, 0);
  const elig = of(ev, 'cohort.eligible'); const cohortOf = new Map<string, string>(); for (const e of elig) cohortOf.set(e.subjectRef, String(e.props.cohort));
  const treated = [...cohortOf.entries()].filter(([, c]) => c === 'TREATED').map(([s]) => s); const holdout = [...cohortOf.entries()].filter(([, c]) => c === 'HOLDOUT').map(([s]) => s);
  const activated = new Set(of(ev, 'account.activated').filter((e) => inW(e, w)).map(personOf));
  const tAct = treated.filter((s) => activated.has(s)).length; const hAct = holdout.filter((s) => activated.has(s)).length;
  const tRate = treated.length ? tAct / treated.length : null; const hRate = holdout.length ? hAct / holdout.length : null;
  const incrementalActivations = tRate !== null && hRate !== null ? Math.max(0, tAct - hRate * treated.length) : null;
  const firstCompleted = new Map<string, Date>(); for (const e of of(ev, 'booking.completed').sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) { if (e.props.channel !== 'MARKETPLACE') continue; const p = String(e.props.personRef); if (!firstCompleted.has(p)) firstCompleted.set(p, e.occurredAt); }
  const firstCompletedN = [...firstCompleted.values()].filter((d) => d >= w.from && d < w.to).length;
  const att = attributedActivations(of(ev, 'invitation.sent').concat(of(ev, 'account.activated')).filter((e) => e.type === 'invitation.sent' || inW(e, w)), windowDays);
  const per = (n: number | null) => (n && n > 0 ? Math.round(totalMinor / n) : null);
  return {
    view, label: view === 'COMMERCIAL' ? 'COMMERCIAL' : 'TEST_SYNTHETIC_NOT_COMMERCIAL', attributionWindowDays: windowDays, totalCostMinor: totalMinor, costByCategory: byCategory,
    includes: ['MESSAGING', 'INCENTIVE', 'SUPPORT', 'ATTRIBUTED_ACQUISITION'], cohorts: { treatedEligible: treated.length, holdoutEligible: holdout.length, treatedActivated: tAct, holdoutActivated: hAct, treatedRate: tRate, holdoutRate: hRate },
    incrementalActivations, attributedActivations: att.attributed.size, unattributedActivations: att.unattributed.size,
    costPerIncrementalActivationMinor: per(incrementalActivations), costPerFirstCompletedMarketplacePatientMinor: per(firstCompletedN), firstCompletedMarketplacePatients: firstCompletedN,
    notes: [incrementalActivations === null ? 'No incremental figure: both an eligible treated cohort and an eligible holdout cohort with members are required.' : 'Incremental = treated activations minus the holdout rate applied to the treated cohort.'],
  };
}
