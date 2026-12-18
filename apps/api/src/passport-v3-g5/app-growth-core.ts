/**
 * PASSPORT V3 g5 section 11: Patient App & Marketplace Growth measurement. PURE (no I/O).
 *
 * Extends, never forks, the ps-07 growth measurement (passport-scale/growth-core): same pseudonymous-subject approach, same Wilson interval, same synthetic/staff view split.
 * What is new here: the app funnel dictionary (web landing -> store click -> first open -> activation -> use -> Marketplace), separate units for accounts, people, devices, installations
 * and active cohorts, mature D7/D30/D90 retention, small-cell suppression, an explicit attribution-confidence label and an incremental cost per acquired patient that needs a comparator.
 *
 * Hard rules enforced here (and tested):
 *  - A store click is not an install. Installations are counted only from attributable first-open events; historic store downloads are never an input (reported UNAVAILABLE).
 *  - No diagnosis, clinical detail, document name, raw search text, private provider-patient link or exact location can enter an event: the envelope is closed, properties are
 *    dictionary-typed, and banned keys / value shapes are rejected.
 *  - Synthetic, staff, duplicate and cancelled traffic is excluded from commercial figures and the exclusions are counted.
 *  - Cells below the minimum cell size are suppressed (value null), with complementary suppression so a hidden cell cannot be recovered by subtraction.
 *  - Forecasts are never included; every metric is MEASURED or UNAVAILABLE with a reason.
 */
import type { StoredEvent as BaseStored, View, Window } from '../passport-scale/passport-scale-public';
import { wilson } from '../passport-scale/passport-scale-public';

export const APP_GROWTH_DICTIONARY_VERSION = 'app-growth/1';
export const MIN_CELL = 10;
export const SUBJECT_KINDS = ['WEB_VISITOR', 'INSTALLATION', 'ACCOUNT', 'PERSON', 'WAITLIST', 'BOOKING', 'RELATIONSHIP'] as const;
export type AppSubjectKind = (typeof SUBJECT_KINDS)[number];
export const CHANNELS = ['WEB', 'MOBILE', 'API'] as const;
export const STORES = ['APP_STORE', 'PLAY'] as const;
/** How a first open was tied to a prior store click. Only deterministic routes exist: no fingerprinting, no device graph. */
export const ATTRIBUTION = ['DETERMINISTIC_LINK', 'REFERRAL_CODE', 'STORE_REFERRER', 'UNAVAILABLE'] as const;
export const USE_ACTIONS = ['VIEW_PASSPORT', 'SHARE_RECORD', 'CHECK_IN', 'UPLOAD', 'PAY', 'VIEW_RESULT', 'BOOK', 'MESSAGE'] as const;
export const WAITLIST_SCOPES = ['NOTIFY_ME', 'EARLY_ACCESS'] as const;
export const SERVICE_KINDS = ['DOCTOR', 'DENTAL', 'LAB', 'RADIOLOGY', 'PHARMACY', 'NURSING'] as const;
export const COHORTS = ['TREATED', 'HOLDOUT'] as const;
export const SURFACES = ['HOME_CARD', 'DISCOVER_TAB'] as const;
export const CONSENT_STATES = ['GRANTED', 'DENIED', 'UNKNOWN'] as const;

type PropSpec = { type: 'enum'; values: readonly string[]; optional?: boolean } | { type: 'boolean'; optional?: boolean } | { type: 'ref'; optional?: boolean };
const ref: PropSpec = { type: 'ref' }; const optRef: PropSpec = { type: 'ref', optional: true };
export interface AppEventDef { type: string; version: 1; subjectKind: AppSubjectKind; props: Record<string, PropSpec>; dedupe: 'EVENT_ID' | 'SUBJECT_ONCE'; description: string }
export const APP_EVENT_DICTIONARY: readonly AppEventDef[] = [
  { type: 'web.landing_view', version: 1, subjectKind: 'WEB_VISITOR', props: { landingRef: ref }, dedupe: 'EVENT_ID', description: 'An eligible web landing view (analytics consent granted, no contact data)' },
  { type: 'store.click', version: 1, subjectKind: 'WEB_VISITOR', props: { store: { type: 'enum', values: STORES }, landingRef: ref }, dedupe: 'EVENT_ID', description: 'The visitor pressed a store button. This is intent, never an install' },
  { type: 'app.first_open', version: 1, subjectKind: 'INSTALLATION', props: { store: { type: 'enum', values: STORES }, attribution: { type: 'enum', values: ATTRIBUTION }, visitorRef: optRef }, dedupe: 'SUBJECT_ONCE', description: 'First open of one installation. Attributed only through a deterministic route, otherwise UNAVAILABLE' },
  { type: 'passport.activated', version: 1, subjectKind: 'ACCOUNT', props: { personRef: ref, installationRef: optRef }, dedupe: 'SUBJECT_ONCE', description: 'Passport activated for an account in the app' },
  { type: 'app.session', version: 1, subjectKind: 'ACCOUNT', props: { personRef: ref, installationRef: ref, deviceRef: ref }, dedupe: 'EVENT_ID', description: 'A foreground session (counts distinct accounts, people, devices and installations separately)' },
  { type: 'app.meaningful_use', version: 1, subjectKind: 'ACCOUNT', props: { personRef: ref, action: { type: 'enum', values: USE_ACTIONS } }, dedupe: 'EVENT_ID', description: 'A meaningful use: a care action, not a screen view' },
  { type: 'teaser.impression', version: 1, subjectKind: 'ACCOUNT', props: { surface: { type: 'enum', values: SURFACES }, personRef: ref }, dedupe: 'EVENT_ID', description: 'The Discover teaser was shown (frequency limited by the app)' },
  { type: 'waitlist.confirmed', version: 1, subjectKind: 'WAITLIST', props: { scope: { type: 'enum', values: WAITLIST_SCOPES }, service: { type: 'enum', values: SERVICE_KINDS }, personRef: optRef }, dedupe: 'SUBJECT_ONCE', description: 'A waitlist entry was confirmed (one record per eligible scope)' },
  { type: 'waitlist.withdrawn', version: 1, subjectKind: 'WAITLIST', props: {}, dedupe: 'SUBJECT_ONCE', description: 'A waitlist entry was withdrawn' },
  { type: 'marketplace.opt_in', version: 1, subjectKind: 'PERSON', props: { accountRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'The person chose to participate in the Marketplace' },
  { type: 'marketplace.opt_out', version: 1, subjectKind: 'PERSON', props: {}, dedupe: 'EVENT_ID', description: 'The person left the Marketplace; direct care is unaffected' },
  { type: 'discovery.activated', version: 1, subjectKind: 'ACCOUNT', props: { personRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'First real use of Discover after opt-in' },
  { type: 'provider.connected', version: 1, subjectKind: 'RELATIONSHIP', props: { personRef: ref, orgRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'A provider connection became active (opaque pseudonyms only)' },
  { type: 'provider.disconnected', version: 1, subjectKind: 'RELATIONSHIP', props: { personRef: ref, orgRef: ref }, dedupe: 'EVENT_ID', description: 'A provider connection ended' },
  { type: 'booking.direct_rebooked', version: 1, subjectKind: 'BOOKING', props: { personRef: ref, orgRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'A repeat booking made directly with a connected provider' },
  { type: 'booking.marketplace_confirmed', version: 1, subjectKind: 'BOOKING', props: { personRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'A Marketplace booking was confirmed' },
  { type: 'booking.marketplace_completed', version: 1, subjectKind: 'BOOKING', props: { personRef: ref }, dedupe: 'SUBJECT_ONCE', description: 'A Marketplace booking was completed' },
  { type: 'booking.cancelled', version: 1, subjectKind: 'BOOKING', props: {}, dedupe: 'SUBJECT_ONCE', description: 'A booking was cancelled; it leaves the confirmed and completed counts' },
  { type: 'cohort.assigned', version: 1, subjectKind: 'PERSON', props: { cohort: { type: 'enum', values: COHORTS } }, dedupe: 'SUBJECT_ONCE', description: 'Deterministic assignment to a treated or holdout comparison cohort' },
];
/** Events a signed-in app may report about its own signed-in actor. Everything else is emitted by a server that owns the fact (bookings, relationships, cohorts, web). */
export const APP_ORIGIN_TYPES: readonly string[] = ['app.first_open', 'passport.activated', 'app.session', 'app.meaningful_use', 'teaser.impression', 'marketplace.opt_in', 'marketplace.opt_out', 'discovery.activated'];
export const appDefOf = (type: string, version: number): AppEventDef | undefined => APP_EVENT_DICTIONARY.find((d) => d.type === type && d.version === version);

/** Keys and value shapes that can carry clinical, contact, free-text, document, token or location data. Location is blocked at every precision finer than the market code. */
const BANNED_KEY = /(email|phone|mobile|msisdn|contact|name|address|query|search|keyword|note|text|message|diagnos|symptom|condition|medic|drug|clinical|document|report|result|file|token|secret|password|otp|code|url|link|lat|lng|lon|geo|gps|location|district|city|street|postcode|zip|ip|fingerprint|idfa|gaid|advertis)/i;
const EMAILISH = /[^\s@]+@[^\s@]+\.[^\s@]+/; const PHONEISH = /^\+?[\d\s().-]{8,}$/; const URLISH = /(:\/\/|^www\.)/i; const COORDISH = /^-?\d{1,3}\.\d{3,}\s*[,;]\s*-?\d{1,3}\.\d{3,}$/;
const ENVELOPE = ['eventId', 'type', 'version', 'subject', 'occurredAt', 'channel', 'market', 'synthetic', 'staff', 'consent', 'props'];

export interface RawAppEvent { eventId: string; type: string; version: number; subject: { kind: string; id: string }; occurredAt: string; channel: string; market: string; synthetic: boolean; staff: boolean; consent: string; props?: Record<string, unknown> }
export type AppEventCheck = { ok: true; def: AppEventDef; occurredAt: Date; props: Record<string, string | boolean> } | { ok: false; code: string; message: string };
export function validateAppEvent(e: Record<string, unknown>, now: Date): AppEventCheck {
  for (const k of Object.keys(e)) if (!ENVELOPE.includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', message: `Field ${k} is not part of the event envelope` };
  const r = e as unknown as RawAppEvent;
  if (typeof r.eventId !== 'string' || !/^[A-Za-z0-9_.:-]{8,80}$/.test(r.eventId)) return { ok: false, code: 'EVENT_ID_INVALID', message: 'eventId must be 8 to 80 safe characters' };
  if (typeof r.type !== 'string' || !Number.isInteger(r.version)) return { ok: false, code: 'TYPE_INVALID', message: 'type and integer version are required' };
  const def = appDefOf(r.type, r.version);
  if (!def) return { ok: false, code: 'EVENT_NOT_IN_DICTIONARY', message: `${r.type} v${r.version} is not in the ${APP_GROWTH_DICTIONARY_VERSION} dictionary` };
  if (!r.subject || r.subject.kind !== def.subjectKind || typeof r.subject.id !== 'string' || !r.subject.id || r.subject.id.length > 200) return { ok: false, code: 'SUBJECT_INVALID', message: `${r.type} needs a ${def.subjectKind} subject` };
  if (!(CHANNELS as readonly string[]).includes(r.channel)) return { ok: false, code: 'CHANNEL_INVALID', message: 'unknown channel' };
  if (typeof r.market !== 'string' || !/^[A-Za-z]{2}$/.test(r.market)) return { ok: false, code: 'MARKET_INVALID', message: 'market must be a 2 letter code; nothing finer is accepted' };
  if (typeof r.synthetic !== 'boolean' || typeof r.staff !== 'boolean') return { ok: false, code: 'MARKERS_REQUIRED', message: 'synthetic and staff markers are required booleans' };
  if (!(CONSENT_STATES as readonly string[]).includes(r.consent)) return { ok: false, code: 'CONSENT_INVALID', message: 'consent must be GRANTED, DENIED or UNKNOWN' };
  const at = new Date(r.occurredAt);
  if (typeof r.occurredAt !== 'string' || Number.isNaN(at.getTime())) return { ok: false, code: 'OCCURRED_AT_INVALID', message: 'occurredAt must be an ISO timestamp' };
  if (at.getTime() > now.getTime() + 5 * 60_000) return { ok: false, code: 'OCCURRED_AT_IN_FUTURE', message: 'occurredAt is in the future' };
  const props: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(r.props ?? {})) {
    const spec = def.props[k];
    if (BANNED_KEY.test(k) && !spec) return { ok: false, code: 'PROP_BANNED', message: `Property ${k} looks like clinical, contact, free-text, document, token or location data and is never accepted` };
    if (!spec) return { ok: false, code: 'PROP_NOT_IN_DICTIONARY', message: `${r.type} has no property ${k}` };
    if (spec.type === 'boolean') { if (typeof v !== 'boolean') return { ok: false, code: 'PROP_TYPE', message: `${k} must be boolean` }; props[k] = v; }
    else if (spec.type === 'enum') { if (typeof v !== 'string' || !spec.values.includes(v)) return { ok: false, code: 'PROP_ENUM', message: `${k} must be one of ${spec.values.join(', ')}` }; props[k] = v; }
    else { if (typeof v !== 'string' || !v || v.length > 120 || EMAILISH.test(v) || PHONEISH.test(v) || URLISH.test(v) || COORDISH.test(v)) return { ok: false, code: 'PROP_REF_INVALID', message: `${k} must be an opaque reference, not contact data, a link, a token or a location` }; props[k] = v; }
  }
  for (const [k, spec] of Object.entries(def.props)) if (!spec.optional && !(k in props)) return { ok: false, code: 'PROP_REQUIRED', message: `${r.type} requires ${k}` };
  // A first open with no deterministic route must not carry a visitor link: that would be probabilistic matching under another name.
  if (def.type === 'app.first_open') {
    if (props.attribution === 'UNAVAILABLE' && props.visitorRef) return { ok: false, code: 'ATTRIBUTION_INCONSISTENT', message: 'UNAVAILABLE attribution cannot carry a visitorRef' };
    if (props.attribution !== 'UNAVAILABLE' && !props.visitorRef) return { ok: false, code: 'ATTRIBUTION_INCONSISTENT', message: 'A deterministic attribution needs the visitorRef it came from' };
  }
  return { ok: true, def, occurredAt: at, props };
}

/** Consent gate evaluated before storage. Anything but GRANTED is dropped, never stored. Direct care never depends on the answer. */
export const consentAllows = (consent: string): boolean => consent === 'GRANTED';

// ───────────────────────────── metrics ─────────────────────────────
export type StoredEvent = BaseStored;
export type Label = 'MEASURED' | 'UNAVAILABLE' | 'SUPPRESSED';
export type Unit = 'ACCOUNTS' | 'PEOPLE' | 'DEVICES' | 'INSTALLATIONS' | 'VISITORS' | 'BOOKINGS' | 'RELATIONSHIPS' | 'ENTRIES' | 'RATE' | 'MINOR_CURRENCY';
export interface AppMetric {
  id: string; label: string; unit: Unit; value: number | null; status: Label; numerator?: number | null; denominator?: number | null;
  /** Plain-language denominator and formula so the figure can be checked by hand. */
  formula: string; ci95?: { low: number; high: number } | null; reason?: string; note?: string;
}
export interface Cell { key: string; value: number }
export interface SuppressedCell { key: string; value: number | null; suppressed: boolean }

/** Suppress cells below k. If exactly one cell is hidden and a total is published, also hide the next smallest so the total cannot reveal it. */
export function suppressCells(cells: Cell[], k = MIN_CELL, totalPublished = true): SuppressedCell[] {
  const out = cells.map((c) => ({ key: c.key, value: c.value, suppressed: c.value > 0 && c.value < k }));
  const hidden = out.filter((c) => c.suppressed).length;
  if (hidden === 1 && totalPublished) {
    const next = [...out].filter((c) => !c.suppressed && c.value > 0).sort((a, b) => a.value - b.value)[0];
    if (next) next.suppressed = true;
  }
  return out.map((c): SuppressedCell => (c.suppressed ? { key: c.key, value: null, suppressed: true } : c));
}

const DAY = 86_400_000;
const distinct = (xs: Iterable<string>) => new Set(xs).size;
const of = (events: StoredEvent[], type: string) => events.filter((e) => e.type === type);
const inW = (e: { occurredAt: Date }, w: Window) => e.occurredAt >= w.from && e.occurredAt < w.to;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const utcDay = (d: Date): number => Math.floor(d.getTime() / DAY);

export interface Exclusions { synthetic: number; staff: number; duplicates: number; cancelledBookings: number; consentDropped: number }
export interface AppGrowthCost { category: string; amountMinor: number; occurredAt: Date; synthetic: boolean }
export interface AppGrowthOptions { now: Date; minCell?: number; costs?: AppGrowthCost[]; attributionWindowDays?: number; duplicatesDropped?: number; consentDropped?: number }

/** Commercial figures exclude synthetic and staff traffic. TEST_SYNTHETIC shows only synthetic, non-staff traffic and is labelled so. */
export const selectView = (events: StoredEvent[], view: View): StoredEvent[] => events.filter((e) => (view === 'COMMERCIAL' ? !e.synthetic && !e.staff : e.synthetic && !e.staff));

function measured(id: string, label: string, unit: Unit, value: number, formula: string, k: number, extra: Partial<AppMetric> = {}): AppMetric {
  if (unit !== 'RATE' && unit !== 'MINOR_CURRENCY' && value > 0 && value < k) return { id, label, unit, value: null, status: 'SUPPRESSED', formula, reason: `Fewer than ${k} (small-cell suppression)`, ...extra };
  return { id, label, unit, value, status: 'MEASURED', formula, ...extra };
}
function rate(id: string, label: string, num: number, den: number, formula: string, k: number, extra: Partial<AppMetric> = {}): AppMetric {
  if (den <= 0) return { id, label, unit: 'RATE', value: null, status: 'UNAVAILABLE', numerator: null, denominator: 0, formula, reason: 'Denominator is zero in this window', ...extra };
  if (den < k || (num > 0 && num < k && den < 5 * k)) return { id, label, unit: 'RATE', value: null, status: 'SUPPRESSED', numerator: null, denominator: null, formula, reason: `Denominator or numerator is below the minimum cell size of ${k}`, ...extra };
  return { id, label, unit: 'RATE', value: num / den, status: 'MEASURED', numerator: num, denominator: den, ci95: wilson(num, den), formula, ...extra };
}
const unavailable = (id: string, label: string, unit: Unit, formula: string, reason: string): AppMetric => ({ id, label, unit, value: null, status: 'UNAVAILABLE', formula, reason });

export type AttributionConfidence = 'HIGH' | 'PARTIAL' | 'NONE';

export function computeAppGrowth(all: StoredEvent[], w: Window, view: View, o: AppGrowthOptions) {
  const k = o.minCell ?? MIN_CELL;
  const ev = selectView(all, view).filter((e) => e.occurredAt < w.to);
  const win = ev.filter((e) => inW(e, w));
  const now = o.now;
  /** Later behaviour (cancellations, day-N returns) is read up to now, never past it: a metric for a closed window can still mature. */
  const evNow = selectView(all, view).filter((e) => e.occurredAt < now);

  // Cancellations remove a booking from every booking-based figure.
  const cancelled = new Set(of(evNow, 'booking.cancelled').map((e) => e.subjectRef));
  const confirmedAll = of(ev, 'booking.marketplace_confirmed');
  const confirmed = confirmedAll.filter((e) => !cancelled.has(e.subjectRef)).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.subjectRef.localeCompare(b.subjectRef));
  const completed = of(ev, 'booking.marketplace_completed').filter((e) => !cancelled.has(e.subjectRef)).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.subjectRef.localeCompare(b.subjectRef));
  const cancelledInView = confirmedAll.filter((e) => cancelled.has(e.subjectRef)).length;

  // ---- funnel: visitors and clicks (intent) vs first opens (installations) ----
  const clickVisitors = new Set(of(win, 'store.click').map((e) => e.subjectRef));
  const landingVisitors = new Set(of(win, 'web.landing_view').map((e) => e.subjectRef));
  const firstOpens = of(ev, 'app.first_open'); const firstOpensWin = firstOpens.filter((e) => inW(e, w));
  const attributedOpens = firstOpensWin.filter((e) => e.props.attribution !== 'UNAVAILABLE' && typeof e.props.visitorRef === 'string');
  const clickedVisitorRefs = new Set(of(ev, 'store.click').map((e) => e.subjectRef));
  // Only first opens that can be tied to a real store click of a known visitor count as web-to-app conversions.
  const converted = new Set(attributedOpens.filter((e) => clickedVisitorRefs.has(String(e.props.visitorRef))).map((e) => String(e.props.visitorRef)));
  const convertedInClickCohort = [...converted].filter((v) => clickVisitors.has(v)).length;
  const unattributedOpens = firstOpensWin.length - attributedOpens.length;
  const confidence: AttributionConfidence = firstOpensWin.length === 0 ? 'NONE' : unattributedOpens === 0 ? 'HIGH' : attributedOpens.length === 0 ? 'NONE' : 'PARTIAL';

  // ---- active units, separated ----
  const mauFrom = new Date(w.to.getTime() - 30 * DAY);
  const sessions = of(ev, 'app.session').filter((e) => e.occurredAt >= mauFrom);
  const mauAccounts = distinct(sessions.map((e) => e.subjectRef));
  const mauPeople = distinct(sessions.map((e) => str(e.props.personRef)).filter(Boolean));
  const mauDevices = distinct(sessions.map((e) => str(e.props.deviceRef)).filter(Boolean));
  const mauInstallations = distinct(sessions.map((e) => str(e.props.installationRef)).filter(Boolean));
  const meaningfulAccounts = distinct(of(win, 'app.meaningful_use').map((e) => e.subjectRef));

  // ---- mature D7/D30/D90 retention by first-session cohort ----
  const sessionsByAccount = new Map<string, number[]>();
  for (const e of of(evNow, 'app.session')) (sessionsByAccount.get(e.subjectRef) ?? sessionsByAccount.set(e.subjectRef, []).get(e.subjectRef)!).push(utcDay(e.occurredAt));
  const retention = [7, 30, 90].map((n) => {
    let matureN = 0; let kept = 0; let immature = 0;
    for (const days of sessionsByAccount.values()) {
      const firstDay = Math.min(...days); const firstAt = new Date(firstDay * DAY);
      if (!inW({ occurredAt: firstAt }, w)) continue;
      // Mature only when day n has fully ended before now; immature cohorts are listed, never averaged in.
      if (utcDay(now) < firstDay + n + 1) { immature += 1; continue; }
      matureN += 1; if (days.includes(firstDay + n)) kept += 1;
    }
    return { n, matureN, kept, immature };
  });
  const retentionMetrics = retention.map((r) => rate(`retention_d${r.n}`, `Day ${r.n} retention (mature cohorts only)`, r.kept, r.matureN,
    `accounts with a session on day ${r.n} after their first session / accounts whose first session is in the window and whose day ${r.n} has ended`, k,
    { note: r.immature ? `${r.immature} accounts are not yet mature for day ${r.n} and are excluded from the denominator` : undefined }));

  // ---- provider connections (net of disconnects) ----
  const rel = new Map<string, { person: string; org: string; at: number; live: boolean }>();
  for (const e of [...of(ev, 'provider.connected'), ...of(ev, 'provider.disconnected')].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) {
    const key = `${e.props.personRef}|${e.props.orgRef}`;
    rel.set(key, { person: str(e.props.personRef), org: str(e.props.orgRef), at: e.occurredAt.getTime(), live: e.type === 'provider.connected' });
  }
  const liveRels = [...rel.values()].filter((r) => r.live);
  const orgsBy = new Map<string, Set<string>>(); for (const r of liveRels) (orgsBy.get(r.person) ?? orgsBy.set(r.person, new Set()).get(r.person)!).add(r.org);
  const multiProvider = [...orgsBy.values()].filter((s) => s.size >= 2).length;

  // ---- waitlist, opt-in, activation ----
  const withdrawn = new Set(of(ev, 'waitlist.withdrawn').map((e) => e.subjectRef));
  const waitlist = of(ev, 'waitlist.confirmed').filter((e) => !withdrawn.has(e.subjectRef));
  const teaserAccounts = new Set(of(win, 'teaser.impression').map((e) => e.subjectRef));
  const optedOut = new Set(of(ev, 'marketplace.opt_out').map((e) => e.subjectRef));
  const optIns = of(ev, 'marketplace.opt_in').filter((e) => !optedOut.has(e.subjectRef));
  const optInsWin = optIns.filter((e) => inW(e, w));
  const optInAccountsFromTeaser = optInsWin.filter((e) => teaserAccounts.has(str(e.props.accountRef))).length;
  const discoveryActivated = distinct(of(win, 'discovery.activated').map((e) => str(e.props.personRef) || e.subjectRef));
  const passportActivated = of(win, 'passport.activated');

  // ---- bookings ----
  const firstConfirmedAt = new Map<string, Date>(); for (const e of confirmed) { const p = str(e.props.personRef); if (!firstConfirmedAt.has(p)) firstConfirmedAt.set(p, e.occurredAt); }
  const firstCompletedAt = new Map<string, Date>(); for (const e of completed) { const p = str(e.props.personRef); if (!firstCompletedAt.has(p)) firstCompletedAt.set(p, e.occurredAt); }
  const firstConfirmedN = [...firstConfirmedAt.values()].filter((d) => inW({ occurredAt: d }, w)).length;
  const firstCompletedN = [...firstCompletedAt.values()].filter((d) => inW({ occurredAt: d }, w)).length;
  const directRebook = of(win, 'booking.direct_rebooked').filter((e) => !cancelled.has(e.subjectRef)).length;
  const repeatMp = confirmed.filter((e) => inW(e, w) && (firstConfirmedAt.get(str(e.props.personRef))?.getTime() ?? 0) < e.occurredAt.getTime()).length;
  const repeatUsers = distinct(of(win, 'app.session').map((e) => e.subjectRef)); // accounts with a session in the window
  const priorActive = new Set(of(ev.filter((e) => e.occurredAt < w.from), 'app.session').map((e) => e.subjectRef));
  const repeatUse = distinct(of(win, 'app.session').filter((e) => priorActive.has(e.subjectRef)).map((e) => e.subjectRef));

  // ---- cost per acquired patient, only with a comparator ----
  const cost = (o.costs ?? []).filter((c) => (view === 'COMMERCIAL' ? !c.synthetic : c.synthetic) && c.occurredAt >= w.from && c.occurredAt < w.to);
  const totalCost = cost.reduce((s, c) => s + c.amountMinor, 0);
  const cohortOf = new Map<string, string>(); for (const e of of(ev, 'cohort.assigned')) cohortOf.set(e.subjectRef, String(e.props.cohort));
  const treated = [...cohortOf.entries()].filter(([, c]) => c === 'TREATED').map(([s]) => s); const holdout = [...cohortOf.entries()].filter(([, c]) => c === 'HOLDOUT').map(([s]) => s);
  const activatedPeople = new Set(passportActivated.map((e) => str(e.props.personRef)));
  const tAct = treated.filter((s) => activatedPeople.has(s)).length; const hAct = holdout.filter((s) => activatedPeople.has(s)).length;
  const cpa = ((): AppMetric => {
    const f = 'total attributed cost in the window / (treated activations minus holdout rate x treated cohort size)';
    if (cost.length === 0) return unavailable('incremental_cost_per_acquired_patient', 'Incremental cost per acquired patient', 'MINOR_CURRENCY', f, 'No cost lines recorded in the window');
    if (treated.length < k || holdout.length < k) return unavailable('incremental_cost_per_acquired_patient', 'Incremental cost per acquired patient', 'MINOR_CURRENCY', f, `A defensible comparator needs at least ${k} people in both the treated and the holdout cohort (treated ${treated.length}, holdout ${holdout.length})`);
    const incremental = tAct - (hAct / holdout.length) * treated.length;
    if (incremental <= 0) return unavailable('incremental_cost_per_acquired_patient', 'Incremental cost per acquired patient', 'MINOR_CURRENCY', f, 'No measured incremental effect over the holdout, so no cost per acquired patient is stated');
    return { id: 'incremental_cost_per_acquired_patient', label: 'Incremental cost per acquired patient', unit: 'MINOR_CURRENCY', value: Math.round(totalCost / incremental), status: 'MEASURED', numerator: totalCost, denominator: Math.round(incremental * 100) / 100, formula: f, note: 'Costs: messaging, incentive, support and attributed acquisition lines as recorded; no forecast' };
  })();

  const funnel = [
    { step: 'web_landing_visitors', value: landingVisitors.size }, { step: 'store_click_visitors', value: clickVisitors.size },
    { step: 'first_open_installations', value: firstOpensWin.length }, { step: 'passport_activated_accounts', value: distinct(passportActivated.map((e) => e.subjectRef)) },
    { step: 'meaningful_use_accounts', value: meaningfulAccounts }, { step: 'marketplace_opt_in_people', value: optInsWin.length },
    { step: 'discovery_activated_people', value: discoveryActivated }, { step: 'first_confirmed_marketplace_people', value: firstConfirmedN }, { step: 'first_completed_marketplace_people', value: firstCompletedN },
  ];
  const funnelCells = suppressCells(funnel.map((f) => ({ key: f.step, value: f.value })), k, false);

  const metrics: AppMetric[] = [
    rate('web_to_app_conversion', 'Web-to-app conversion (store-click visitors with an attributable first open)', convertedInClickCohort, clickVisitors.size,
      'distinct store-click visitors in the window with a deterministic first open / distinct store-click visitors in the window', k,
      { note: 'A store click is intent, not an install. Unattributed first opens are never added to this figure.' }),
    measured('first_open_installations', 'Installations with a first open in the window', 'INSTALLATIONS', firstOpensWin.length, 'distinct installation references with app.first_open in the window', k),
    measured('attributed_first_opens', 'First opens with deterministic attribution', 'INSTALLATIONS', attributedOpens.length, 'first opens with attribution other than UNAVAILABLE', k),
    measured('unattributed_first_opens', 'First opens where attribution is unavailable', 'INSTALLATIONS', unattributedOpens, 'first opens with attribution UNAVAILABLE', k, { note: 'Reported explicitly instead of being guessed' }),
    unavailable('installations_from_historic_downloads', 'Current installations inferred from historic store downloads', 'INSTALLATIONS', 'not computed', 'Historic downloads are not installations. Current installations are never derived from them'),
    measured('passport_activations', 'Passport activations in the window', 'ACCOUNTS', distinct(passportActivated.map((e) => e.subjectRef)), 'distinct accounts with passport.activated in the window', k),
    measured('mau_accounts', 'Monthly active accounts (30 days to window end)', 'ACCOUNTS', mauAccounts, 'distinct accounts with an app session in the 30 days before the window end', k),
    measured('mau_people', 'Monthly active people', 'PEOPLE', mauPeople, 'distinct people (person pseudonym) with an app session in the 30 days', k, { note: 'People are not added to accounts: one person may have several accounts' }),
    measured('mau_devices', 'Monthly active devices', 'DEVICES', mauDevices, 'distinct device references with an app session in the 30 days', k),
    measured('mau_installations', 'Monthly active installations', 'INSTALLATIONS', mauInstallations, 'distinct installation references with an app session in the 30 days', k),
    measured('meaningful_use_accounts', 'Accounts with a meaningful use in the window', 'ACCOUNTS', meaningfulAccounts, 'distinct accounts with app.meaningful_use in the window', k),
    ...retentionMetrics,
    measured('active_provider_connections', 'Active provider connections', 'RELATIONSHIPS', liveRels.length, 'distinct (person, provider) pairs whose latest event is a connection', k),
    measured('multi_provider_people', 'People with two or more active providers', 'PEOPLE', multiProvider, 'people with at least two distinct providers in active connections', k),
    measured('early_access_entries', 'Early access and Notify Me entries (not withdrawn)', 'ENTRIES', waitlist.length, 'confirmed waitlist entries minus withdrawn entries', k, { note: 'Entries are scopes, not unique people' }),
    rate('marketplace_opt_in_rate', 'Marketplace opt-in among accounts that saw the teaser', optInAccountsFromTeaser, teaserAccounts.size,
      'opt-ins in the window by accounts with a teaser impression in the window / accounts with a teaser impression in the window', k),
    measured('marketplace_opt_ins', 'Marketplace opt-ins in the window (not left)', 'PEOPLE', optInsWin.length, 'distinct people with marketplace.opt_in in the window and no later opt-out', k),
    measured('discovery_activations', 'Discovery activations', 'PEOPLE', discoveryActivated, 'distinct people with discovery.activated in the window', k),
    measured('first_confirmed_marketplace_bookings', 'People whose first confirmed Marketplace booking is in the window', 'PEOPLE', firstConfirmedN, 'first confirmed, not cancelled Marketplace booking per person falls in the window', k),
    measured('first_completed_marketplace_bookings', 'People whose first completed Marketplace booking is in the window', 'PEOPLE', firstCompletedN, 'first completed, not cancelled Marketplace booking per person falls in the window', k),
    measured('direct_rebooking', 'Direct rebookings with a connected provider', 'BOOKINGS', directRebook, 'booking.direct_rebooked in the window, minus cancellations', k),
    measured('repeat_marketplace_bookings', 'Repeat Marketplace bookings confirmed in the window', 'BOOKINGS', repeatMp, 'confirmed bookings after the person\'s first confirmed booking', k),
    rate('repeat_use', 'Repeat use (accounts active before the window and in it)', repeatUse, repeatUsers, 'accounts with a session in the window that also had a session before it / accounts with a session in the window', k),
    cpa,
  ];

  return {
    view, label: view === 'COMMERCIAL' ? 'COMMERCIAL' : 'TEST_SYNTHETIC_NOT_COMMERCIAL', dictionaryVersion: APP_GROWTH_DICTIONARY_VERSION,
    window: { from: w.from.toISOString(), to: w.to.toISOString() }, minCell: k, forecastsIncluded: false as const,
    attribution: { confidence, deterministicRoutesOnly: true as const, attributedFirstOpens: attributedOpens.length, unattributedFirstOpens: unattributedOpens, note: confidence === 'HIGH' ? 'All first opens in the window carry a deterministic attribution' : confidence === 'PARTIAL' ? 'Some first opens could not be attributed; the web-to-app rate is a lower bound' : 'No attributable first opens in the window' },
    funnel: funnelCells, metrics,
    comparator: { treated: treated.length, holdout: holdout.length, treatedActivated: tAct, holdoutActivated: hAct, state: treated.length >= k && holdout.length >= k ? 'AVAILABLE' : 'UNAVAILABLE' },
    exclusions: {
      synthetic: view === 'COMMERCIAL' ? all.filter((e) => e.synthetic && !e.staff).length : 0, staff: all.filter((e) => e.staff).length,
      duplicates: o.duplicatesDropped ?? 0, cancelledBookings: cancelledInView, consentDropped: o.consentDropped ?? 0,
    } satisfies Exclusions,
    definitions: ['Account, person, device, installation, visitor and cohort counts are different units and are never added together.', 'Retention counts mature cohorts only; immature cohorts are listed and never averaged in.', `Any cell below ${k} is suppressed; a single hidden cell also hides the next smallest.`],
  };
}

/** Plain description of the metric set for the Control Center help panel and the dashboard definition document. */
export const METRIC_DEFINITIONS = (): { id: string; formula: string }[] => computeAppGrowth([], { from: new Date(0), to: new Date(1) }, 'COMMERCIAL', { now: new Date(1) }).metrics.map((m) => ({ id: m.id, formula: m.formula }));
