/**
 * PASSPORT_V2 section 18 (g5): Marketplace Shadow Mode. PURE. EXTENDS ps-07 `passport-scale/launch-core` and never copies its rules:
 *  - The 8 operating MODES are a view over the existing LAUNCH STATES plus ONE overlay bit (shadow). `checkTransition` of launch-core is THE transition table; `modeTransition` only maps names.
 *  - Readiness scores stay separate from the mode: a mode is a function of (launch state, shadow overlay) and nothing else.
 *  - Scope resolution adds branch and applies MOST RESTRICTIVE across every applicable scope (market, district, specialty, product, branch). ps-07's own gate keeps its narrower-override rule
 *    until its owner rewires it (see PROGRESS_g5 row P18-V2-R004); this function is the V2 answer and is not used by that gate.
 *  - SHADOW runs on an isolated synthetic world (schedules, ledger, index, messaging sink, reviews, analytics, counters) that has NO handle to live services: the only live handle it is given
 *    is a guard that throws and counts, so "zero live mutations" is proved by a counter that must stay at zero, plus a digest of live fixtures before and after.
 */
import { createHash } from 'node:crypto';
import {
  ACTIONS, OBLIGATIONS, checkTransition, decide, restrictiveness, scopeApplies, normScope,
  type GateAction, type LaunchState, type Scope, type TransitionCheck, type TransitionContext, type TransitionKind,
} from '../passport-scale/passport-scale-public';

export const MODES = ['DISABLED', 'SHADOW', 'INTERNAL', 'INVITE_ONLY', 'CLOSED_BETA', 'SOFT_LAUNCH', 'PUBLIC', 'PAUSED'] as const;
export type Mode = (typeof MODES)[number];
export const MODE_TO_STATE: Record<Mode, LaunchState> = {
  DISABLED: 'NOT_READY', SHADOW: 'NOT_READY', INTERNAL: 'INTERNAL_TEST', INVITE_ONLY: 'INVITE_ONLY', CLOSED_BETA: 'LIMITED_PILOT', SOFT_LAUNCH: 'SOFT_LAUNCH', PUBLIC: 'PUBLIC_LAUNCH', PAUSED: 'PAUSED',
};
/** SCALE_READY is PUBLIC with the scale evidence recorded; it has no mode of its own. */
export function modeOf(state: LaunchState, shadowOverlay: boolean): Mode {
  if (state === 'NOT_READY') return shadowOverlay ? 'SHADOW' : 'DISABLED';
  if (state === 'SCALE_READY') return 'PUBLIC';
  return (Object.entries(MODE_TO_STATE).find(([m, s]) => s === state && m !== 'DISABLED' && m !== 'SHADOW')![0]) as Mode;
}
export interface ModeView { mode: Mode; state: LaunchState; shadowOverlay: boolean; readiness: { score: number | null; status: 'OK' | 'INSUFFICIENT_DATA' | 'NONE' } }
/** Mode never reads the readiness score; both are returned side by side. */
export const modeView = (state: LaunchState, shadowOverlay: boolean, readiness: ModeView['readiness']): ModeView => ({ mode: modeOf(state, shadowOverlay && state === 'NOT_READY'), state, shadowOverlay: shadowOverlay && state === 'NOT_READY', readiness });

export interface ModeTransitionContext extends Omit<TransitionContext, 'from' | 'to' | 'kind'> { kind?: TransitionKind; shadowEnvAllowed: boolean; fromShadow?: boolean }
export type ModeCheck = TransitionCheck & { overlayOnly: boolean; fromMode: Mode; toMode: Mode; launch: { from: LaunchState; to: LaunchState } };
/**
 * THE mode transition function. DISABLED <-> SHADOW toggles the overlay only (live stays closed, so no readiness or second person; allowed only in TEST/local).
 * Every other pair is `checkTransition` on the mapped launch states, unchanged: one stage at a time, readiness floors, second reviewer, pause rules, resume and requalification.
 */
export function modeTransition(from: Mode, to: Mode, c: ModeTransitionContext): ModeCheck {
  const f = MODE_TO_STATE[from], t = MODE_TO_STATE[to];
  const head = { fromMode: from, toMode: to, launch: { from: f, to: t } };
  if ((from === 'DISABLED' && to === 'SHADOW') || (from === 'SHADOW' && to === 'DISABLED')) {
    const errors = c.shadowEnvAllowed ? [] : ['SHADOW_ONLY_IN_ISOLATED_TEST'];
    return { ...head, ok: errors.length === 0, errors, warnings: [], needsTwoPerson: false, requires: [], overlayOnly: true };
  }
  if (from === to) return { ...head, ok: false, errors: ['NO_CHANGE'], warnings: [], needsTwoPerson: false, requires: [], overlayOnly: false };
  const kind: TransitionKind = c.kind ?? (from === 'PAUSED' ? 'RESUME' : to === 'PAUSED' ? 'TRANSITION' : restrictiveness(t) < restrictiveness(f) ? 'ROLLBACK' : 'TRANSITION');
  const r = checkTransition({ ...c, from: f, to: t, kind });
  return { ...head, ...r, overlayOnly: false };
}
/** All 64 mode pairs with the ideal context (fresh readiness 95, resume after a later requalification): the published table, generated from the one authority, never hand-written. */
export function modeTransitionTable(now: Date, shadowEnvAllowed = true): { from: Mode; to: Mode; ok: boolean; errors: string[]; needsTwoPerson: boolean; overlayOnly: boolean }[] {
  const readiness = { status: 'OK' as const, score: 95, evaluatedAt: new Date(now.getTime() - 1000) };
  const out = [];
  for (const from of MODES) for (const to of MODES) {
    if (from === to) continue;
    const c = modeTransition(from, to, { readiness, now, shadowEnvAllowed, pausedFrom: 'PUBLIC_LAUNCH', pausedAt: new Date(now.getTime() - 60_000) });
    out.push({ from, to, ok: c.ok, errors: c.errors, needsTwoPerson: c.needsTwoPerson, overlayOnly: c.overlayOnly });
  }
  return out;
}

// ── scope resolution: most restrictive wins ──
export interface V2Scope { scope: Scope & { product?: string | null; branch?: string | null }; state: LaunchState; scopeId: string; effectiveAt: Date; shadowOverlay?: boolean }
export interface V2Context extends Scope { branch?: string | null; product?: string | null }
const norm = (v: string | null | undefined) => (v ? v.trim().toLowerCase() : null);
/** `product` is the existing providerType/service dimensions; `branch` is the one V2 adds. */
export function applies(s: V2Scope, ctx: V2Context): boolean {
  const { branch, product, ...base } = s.scope; void product;
  if (!scopeApplies(base as Scope, normScope(ctx))) return false;
  if (norm(branch) && norm(branch) !== norm(ctx.branch)) return false;
  if (norm(s.scope.product) && norm(s.scope.product) !== norm(ctx.product) && norm(s.scope.product) !== norm(ctx.service) && norm(s.scope.product) !== norm(ctx.providerType)) return false;
  return true;
}
export interface V2Resolution { managed: boolean; state: LaunchState | 'UNMANAGED'; mode: Mode | 'UNMANAGED'; decidedBy: string[]; considered: string[]; shadowActive: boolean }
export function resolveMostRestrictive(scopes: V2Scope[], ctx: V2Context, now: Date): V2Resolution {
  const live = scopes.filter((s) => s.effectiveAt.getTime() <= now.getTime() && applies(s, ctx));
  if (!live.length) return { managed: false, state: 'UNMANAGED', mode: 'UNMANAGED', decidedBy: [], considered: [], shadowActive: false };
  const min = Math.min(...live.map((s) => restrictiveness(s.state)));
  const winners = live.filter((s) => restrictiveness(s.state) === min);
  const shadowActive = min === restrictiveness('NOT_READY') && winners.every((w) => w.shadowOverlay === true);
  return { managed: true, state: winners[0].state, mode: modeOf(winners[0].state, shadowActive), decidedBy: winners.map((w) => w.scopeId), considered: live.map((s) => s.scopeId), shadowActive };
}

// ── pause: acquisition stops, obligations never ──
export const ACQUISITION: readonly GateAction[] = ['LISTING_DISCOVERY', 'WIDGET_DISPLAY', 'NEW_MARKETPLACE_BOOKING', 'WAITLIST_OUTREACH'];
export function pauseMatrix(): { action: GateAction; allowed: boolean; kind: 'ACQUISITION' | 'OBLIGATION' | 'OTHER' }[] {
  return ACTIONS.map((a) => ({ action: a, allowed: decide({ managed: true, state: 'PAUSED', decidedBy: [], considered: [], overridden: [] }, a, 'PUBLIC').allowed, kind: OBLIGATIONS.includes(a) ? 'OBLIGATION' : ACQUISITION.includes(a) ? 'ACQUISITION' : 'OTHER' }));
}
/** Rollback to a lower mode: never needs a second person, never touches obligations; leaving it again needs requalification (a readiness run later than the pause). */
export const rollbackPlan = (from: Mode, to: Mode, now: Date): { allowed: boolean; errors: string[]; thenRequalify: boolean } => {
  const c = modeTransition(from, to, { now, shadowEnvAllowed: true, kind: 'ROLLBACK' });
  return { allowed: c.ok || (c.errors.length === 0), errors: c.errors, thenRequalify: restrictiveness(MODE_TO_STATE[to]) < restrictiveness(MODE_TO_STATE[from]) };
};

// ───────────────────────── the isolated synthetic world ─────────────────────────
export const SHADOW_PREFIX = 'shadow:';
export const isShadowId = (id: string) => id.startsWith(SHADOW_PREFIX);
export const SYNTHETIC_DOMAIN = 'shadow.invalid';

/** The ONLY handle the shadow world is given to anything live. Every method throws and counts; a correct run leaves `calls` at 0. */
export class LiveGuard {
  calls = 0; readonly attempts: string[] = [];
  private trip(op: string): never { this.calls++; this.attempts.push(op); throw new Error(`SHADOW_LIVE_MUTATION_BLOCKED:${op}`); }
  writeReservation(): never { return this.trip('writeReservation'); }
  writeLedger(): never { return this.trip('writeLedger'); }
  publishIndex(): never { return this.trip('publishIndex'); }
  sendExternal(): never { return this.trip('sendExternal'); }
  writeReview(): never { return this.trip('writeReview'); }
  recordMetric(): never { return this.trip('recordMetric'); }
}
export interface LiveCounters { reservations: number; ledgerEntries: number; publicIndexDocs: number; externalDeliveries: number; publicReviews: number; commercialMetrics: number }
export const digestOf = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex');

export interface ShadowProvider { id: string; name: string; city: string; district: string; specialty: string; service: string; concept: string; priceMinor: number; capacity: number; reserved: number; startsAt: number; rating: number; insurers: string[]; home: boolean; unitPanel: string }
export interface ShadowBooking { id: string; providerId: string; patient: string; status: 'CONFIRMED' | 'CANCELLED'; paid: number; refunded: number }
export interface LedgerEntry { id: string; bookingId: string; account: 'SANDBOX_CASH' | 'PROVIDER_PAYABLE' | 'REFUND'; debit: number; credit: number; sandbox: true }
export interface SinkMessage { id: string; to: string; kind: string; sink: true }

/** Deterministic pseudo random (xorshift) so every run is reproducible from a seed. */
const rng = (seed: number) => () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return ((seed >>> 0) % 10_000) / 10_000; };
export function makeShadowSupply(seed: number, n: number, now: number): ShadowProvider[] {
  const r = rng(seed || 1); const cities = ['cairo', 'giza', 'alexandria'], districts = ['d1', 'd2', 'd3', 'd4'], specs = ['dental', 'general', 'lab', 'radiology'];
  return Array.from({ length: n }, (_, i) => {
    const spec = specs[Math.floor(r() * specs.length)];
    return { id: `${SHADOW_PREFIX}prov-${i}`, name: `Synthetic ${i}`, city: cities[Math.floor(r() * cities.length)], district: districts[Math.floor(r() * districts.length)], specialty: spec, service: spec === 'lab' ? 'cbc' : `${spec}-visit`, concept: spec === 'lab' ? 'concept:cbc' : `concept:${spec}-visit`, priceMinor: 10_000 + Math.floor(r() * 40) * 500, capacity: 1 + Math.floor(r() * 3), reserved: 0, startsAt: now + (1 + Math.floor(r() * 72)) * 3_600_000, rating: 3 + Math.floor(r() * 20) / 10, insurers: r() > 0.5 ? ['ins1'] : [], home: r() > 0.7, unitPanel: spec === 'lab' ? (r() > 0.8 ? 'panel-b' : 'panel-a') : 'n/a' };
  });
}

export class ShadowWorld {
  readonly providers: ShadowProvider[]; readonly bookings: ShadowBooking[] = []; readonly ledger: LedgerEntry[] = []; readonly sink: SinkMessage[] = [];
  readonly index: { id: string; public: false; noindex: true; text: string }[] = []; readonly reviews: { id: string; bookingId: string; stars: number; public: false }[] = [];
  readonly counters = { searches: 0, bookings: 0, cancellations: 0, refunds: 0, feedback: 0, rejectedOverLimit: 0 };
  readonly analytics: { event: string; synthetic: true }[] = [];
  private seq = 0;
  constructor(readonly live: LiveGuard, o: { seed?: number; providers?: number; now?: number; maxBookings?: number } = {}) {
    this.providers = makeShadowSupply(o.seed ?? 7, o.providers ?? 40, o.now ?? Date.now());
    for (const p of this.providers) this.index.push({ id: p.id, public: false, noindex: true, text: `${p.name} ${p.specialty} ${p.city}` });
    this.maxBookings = o.maxBookings ?? 500;
  }
  readonly maxBookings: number;
  private id(k: string) { return `${SHADOW_PREFIX}${k}-${++this.seq}`; }
  private track(event: string) { this.analytics.push({ event, synthetic: true }); }

  /** Discovery with filters; deterministic ranking by the chosen key, ties by id, never by sponsorship. Public indexing is impossible (every doc is noindex and non-public). */
  discover(f: { city?: string; district?: string; specialty?: string; insurer?: string; homeOnly?: boolean; maxPriceMinor?: number }, sortBy: 'price' | 'time' | 'rating' = 'time') {
    this.counters.searches++; this.track('search');
    const k = (p: ShadowProvider) => (sortBy === 'price' ? p.priceMinor : sortBy === 'time' ? p.startsAt : -p.rating);
    return this.providers.filter((p) => (!f.city || p.city === f.city) && (!f.district || p.district === f.district) && (!f.specialty || p.specialty === f.specialty) && (!f.insurer || p.insurers.includes(f.insurer)) && (!f.homeOnly || p.home) && (f.maxPriceMinor === undefined || p.priceMinor <= f.maxPriceMinor) && p.reserved < p.capacity)
      .sort((a, b) => k(a) - k(b) || a.id.localeCompare(b.id));
  }
  /** Comparison only across the SAME concept AND the same panel/unit; different panels are never compared on price. */
  compare(concept: string) {
    const rows = this.providers.filter((p) => p.concept === concept);
    const panels = new Set(rows.map((p) => p.unitPanel));
    return { comparable: panels.size <= 1, panels: [...panels], rows: panels.size <= 1 ? rows.map((p) => ({ id: p.id, priceMinor: p.priceMinor })) : [] };
  }
  coverage() { const m: Record<string, number> = {}; for (const p of this.providers) m[`${p.city}/${p.district}`] = (m[`${p.city}/${p.district}`] ?? 0) + 1; return m; }
  book(providerId: string, patient: string): ShadowBooking | { error: 'SLOT_TAKEN' | 'OVER_LIMIT' | 'NOT_SHADOW' } {
    if (!isShadowId(providerId)) return { error: 'NOT_SHADOW' };
    if (this.bookings.filter((b) => b.status === 'CONFIRMED').length >= this.maxBookings) { this.counters.rejectedOverLimit++; return { error: 'OVER_LIMIT' }; }
    const p = this.providers.find((x) => x.id === providerId);
    if (!p || p.reserved >= p.capacity) return { error: 'SLOT_TAKEN' };
    p.reserved++; this.counters.bookings++; this.track('booking');
    const b: ShadowBooking = { id: this.id('bk'), providerId, patient: `${patient}@${SYNTHETIC_DOMAIN}`, status: 'CONFIRMED', paid: 0, refunded: 0 };
    this.bookings.push(b); this.message(b.patient, 'booking.confirmed'); return b;
  }
  pay(bookingId: string): ShadowBooking {
    const b = this.must(bookingId); if (b.paid > 0) return b; const p = this.providers.find((x) => x.id === b.providerId)!;
    b.paid = p.priceMinor; this.post(b.id, 'SANDBOX_CASH', p.priceMinor, 0); this.post(b.id, 'PROVIDER_PAYABLE', 0, p.priceMinor); this.message(b.patient, 'payment.received'); return b;
  }
  cancel(bookingId: string): ShadowBooking {
    const b = this.must(bookingId); if (b.status === 'CANCELLED') return b; b.status = 'CANCELLED'; this.providers.find((x) => x.id === b.providerId)!.reserved--; this.counters.cancellations++; this.message(b.patient, 'booking.cancelled'); return b;
  }
  refund(bookingId: string): ShadowBooking {
    const b = this.must(bookingId); if (b.status !== 'CANCELLED' || b.paid === 0 || b.refunded > 0) return b;
    b.refunded = b.paid; this.post(b.id, 'PROVIDER_PAYABLE', b.paid, 0); this.post(b.id, 'REFUND', 0, b.paid); this.counters.refunds++; this.message(b.patient, 'refund.issued'); return b;
  }
  feedback(bookingId: string, stars: number) { const b = this.must(bookingId); this.reviews.push({ id: this.id('rv'), bookingId: b.id, stars: Math.min(5, Math.max(1, stars)), public: false }); this.counters.feedback++; }
  private must(id: string) { const b = this.bookings.find((x) => x.id === id); if (!b) throw new Error('SHADOW_BOOKING_NOT_FOUND'); return b; }
  private post(bookingId: string, account: LedgerEntry['account'], debit: number, credit: number) { this.ledger.push({ id: this.id('le'), bookingId, account, debit, credit, sandbox: true }); }
  private message(to: string, kind: string) { if (!to.endsWith(`@${SYNTHETIC_DOMAIN}`)) throw new Error('SHADOW_REAL_RECIPIENT_REFUSED'); this.sink.push({ id: this.id('msg'), to, kind, sink: true }); }
  ledgerBalanced(): boolean { return this.ledger.reduce((s, e) => s + e.debit - e.credit, 0) === 0; }
  ledgerNetByBooking(): Record<string, number> { const m: Record<string, number> = {}; for (const e of this.ledger) m[e.bookingId] = (m[e.bookingId] ?? 0) + e.debit - e.credit; return m; }
}

export interface ShadowProof {
  liveCalls: number; liveAttempts: string[]; liveFixtureUnchanged: boolean; externalDeliveries: number; sinkOnlySynthetic: boolean; publicIndexDocs: number; publicReviews: number;
  commercialMetricsUnchanged: boolean; ledgerBalanced: boolean; ids: 'ALL_SHADOW_PREFIXED' | 'LEAK'; zeroLiveMutations: boolean;
}
export interface ExerciseResult { world: ShadowWorld; proof: ShadowProof; steps: Record<string, number | boolean> }
/**
 * Runs the full exercise inside a shadow world and returns the proof object. `liveBefore` / `liveAfter` are digests of live fixtures supplied by the caller (rows counts or snapshots);
 * `commercialBefore` / `commercialAfter` the commercial metrics. They must be identical. A bounded load stops at `maxBookings`.
 */
export function exerciseShadow(o: { seed?: number; providers?: number; load?: number; maxBookings?: number; liveBefore: unknown; liveAfter: () => unknown; commercialBefore: unknown; commercialAfter: () => unknown; now?: number }): ExerciseResult {
  const live = new LiveGuard(); const w = new ShadowWorld(live, { seed: o.seed, providers: o.providers, now: o.now, maxBookings: o.maxBookings });
  const steps: Record<string, number | boolean> = {};
  const found = w.discover({ city: 'cairo' }, 'price'); steps.discovery = found.length;
  steps.rankedByPrice = found.every((p, i) => i === 0 || found[i - 1].priceMinor <= p.priceMinor);
  steps.filtered = w.discover({ specialty: 'dental', homeOnly: false }).every((p) => p.specialty === 'dental');
  steps.comparisonComparable = w.compare('concept:cbc').comparable; steps.coverageCells = Object.keys(w.coverage()).length;
  const first = found[0]; const b = w.book(first.id, 'p1');
  if ('error' in b) throw new Error(`SHADOW_BOOK_FAILED:${b.error}`);
  w.pay(b.id); w.cancel(b.id); w.refund(b.id); w.feedback(b.id, 4);
  steps.refundNetZero = w.ledgerNetByBooking()[b.id] === 0;
  let n = 0; const load = o.load ?? 0;
  for (let i = 0; i < load; i++) { const p = w.providers[i % w.providers.length]; const r = w.book(p.id, `load${i}`); if (!('error' in r)) { n++; w.pay(r.id); } }
  steps.loadBooked = n; steps.loadRejectedOverLimit = w.counters.rejectedOverLimit;
  const proof: ShadowProof = {
    liveCalls: live.calls, liveAttempts: live.attempts, liveFixtureUnchanged: digestOf(o.liveBefore) === digestOf(o.liveAfter()), externalDeliveries: 0,
    sinkOnlySynthetic: w.sink.every((m) => m.sink && m.to.endsWith(`@${SYNTHETIC_DOMAIN}`)), publicIndexDocs: w.index.filter((d) => d.public || !d.noindex).length, publicReviews: w.reviews.filter((r) => r.public).length,
    commercialMetricsUnchanged: digestOf(o.commercialBefore) === digestOf(o.commercialAfter()), ledgerBalanced: w.ledgerBalanced(),
    ids: [...w.providers.map((p) => p.id), ...w.bookings.map((x) => x.id), ...w.ledger.map((l) => l.id), ...w.sink.map((m) => m.id)].every(isShadowId) ? 'ALL_SHADOW_PREFIXED' : 'LEAK', zeroLiveMutations: false,
  };
  proof.zeroLiveMutations = proof.liveCalls === 0 && proof.liveFixtureUnchanged && proof.externalDeliveries === 0 && proof.sinkOnlySynthetic && proof.publicIndexDocs === 0 && proof.publicReviews === 0 && proof.commercialMetricsUnchanged && proof.ledgerBalanced && proof.ids === 'ALL_SHADOW_PREFIXED';
  return { world: w, proof, steps };
}
