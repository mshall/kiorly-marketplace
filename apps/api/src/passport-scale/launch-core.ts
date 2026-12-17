/**
 * PASSPORT_SCALE_01 s23: launch state machine and gate resolution. PURE.
 *
 * States: NOT_READY -> INTERNAL_TEST -> INVITE_ONLY -> LIMITED_PILOT -> SOFT_LAUNCH -> PUBLIC_LAUNCH -> SCALE_READY, and PAUSED from any active stage (INTERNAL_TEST and above).
 * A scope narrows by country, governorate, city, area, specialty, provider type and service. Resolution for one request context:
 *   1. every scope whose set dimensions all equal the context applies (a country of "*" is the kill switch and applies everywhere);
 *   2. a narrower applicable scope (it sets every dimension the broader one sets, plus more) overrides the broader one, so a single district can be piloted inside a closed country;
 *      PAUSED is never overridden (a pause and the kill switch always win);
 *   3. among what remains the MOST RESTRICTIVE state wins.
 * A context no scope applies to is UNMANAGED: today's behaviour is kept (nothing is closed by the absence of a row).
 * Obligations to people already in the system never depend on the state: see ACTION_MATRIX.
 */
export const STATES = ['NOT_READY', 'INTERNAL_TEST', 'INVITE_ONLY', 'LIMITED_PILOT', 'SOFT_LAUNCH', 'PUBLIC_LAUNCH', 'SCALE_READY', 'PAUSED'] as const;
export type LaunchState = (typeof STATES)[number];
export const LADDER: readonly LaunchState[] = STATES.slice(0, 7);
export const SCOPE_DIMS = ['country', 'governorate', 'city', 'area', 'specialty', 'providerType', 'service'] as const;
export type ScopeDim = (typeof SCOPE_DIMS)[number];
export type Scope = { country: string } & Partial<Record<Exclude<ScopeDim, 'country'>, string | null>>;
export const KILL_COUNTRY = '*';

/** PAUSED is the most restrictive; then the ladder from the bottom. */
export const restrictiveness = (s: LaunchState): number => (s === 'PAUSED' ? -1 : LADDER.indexOf(s));
export const isActive = (s: LaunchState): boolean => s !== 'NOT_READY' && s !== 'PAUSED';
/** A person-facing opening needs a second reviewer; anything more restrictive (step back, pause, kill, rollback to a lower state) does not. */
export const needsTwoPerson = (from: LaunchState, to: LaunchState, kind: TransitionKind): boolean => kind === 'RESUME' || kind === 'KILL_RELEASE' || (kind === 'TRANSITION' && to !== 'PAUSED' && restrictiveness(to) > restrictiveness(from) && restrictiveness(to) >= restrictiveness('INVITE_ONLY'));
export type TransitionKind = 'TRANSITION' | 'ROLLBACK' | 'KILL' | 'KILL_RELEASE' | 'RESUME';

export const normScope = (s: Scope): Scope => {
  const out: Scope = { country: s.country.trim().toUpperCase() === KILL_COUNTRY ? KILL_COUNTRY : s.country.trim().toUpperCase() };
  for (const d of SCOPE_DIMS.slice(1) as Exclude<ScopeDim, 'country'>[]) { const v = s[d]; if (v !== undefined && v !== null && v.trim() !== '') out[d] = v.trim().toLowerCase(); }
  return out;
};
export const scopeKey = (s: Scope): string => { const n = normScope(s); return SCOPE_DIMS.map((d) => `${d}=${(n as Record<string, string | null | undefined>)[d] ?? ''}`).join('|'); };
export const specificity = (s: Scope): number => SCOPE_DIMS.filter((d) => !!(s as Record<string, string | null | undefined>)[d] && (d !== 'country' || s.country !== KILL_COUNTRY)).length;

export function scopeApplies(scope: Scope, ctx: Scope): boolean {
  const n = normScope(scope); const c = normScope(ctx);
  if (n.country !== KILL_COUNTRY && n.country !== c.country) return false;
  for (const d of SCOPE_DIMS.slice(1) as Exclude<ScopeDim, 'country'>[]) { const v = n[d]; if (v && v !== c[d]) return false; }
  return true;
}
/** `narrow` strictly narrows `broad`: it sets every dimension `broad` sets (same values) and at least one more. */
export function narrows(narrow: Scope, broad: Scope): boolean {
  const a = normScope(narrow); const b = normScope(broad);
  if (b.country !== KILL_COUNTRY && a.country !== b.country) return false;
  if (a.country === KILL_COUNTRY && b.country !== KILL_COUNTRY) return false;
  let extra = a.country !== b.country;
  for (const d of SCOPE_DIMS.slice(1) as Exclude<ScopeDim, 'country'>[]) { if (b[d]) { if (a[d] !== b[d]) return false; } else if (a[d]) extra = true; }
  return extra;
}

export interface ScopedState { scopeId: string; scope: Scope; state: LaunchState; effectiveAt: Date }
export interface Resolution { managed: boolean; state: LaunchState | 'UNMANAGED'; decidedBy: string[]; considered: string[]; overridden: string[] }

export function resolveState(scopes: ScopedState[], ctx: Scope, now: Date): Resolution {
  const live = scopes.filter((s) => s.effectiveAt.getTime() <= now.getTime() && scopeApplies(s.scope, ctx));
  if (!live.length) return { managed: false, state: 'UNMANAGED', decidedBy: [], considered: [], overridden: [] };
  const overridden = new Set<string>();
  for (const a of live) for (const b of live) if (a !== b && b.state !== 'PAUSED' && narrows(a.scope, b.scope)) overridden.add(b.scopeId);
  const remaining = live.filter((s) => !overridden.has(s.scopeId));
  const min = Math.min(...remaining.map((s) => restrictiveness(s.state)));
  const winners = remaining.filter((s) => restrictiveness(s.state) === min);
  return { managed: true, state: winners[0].state, decidedBy: winners.map((w) => w.scopeId), considered: live.map((s) => s.scopeId), overridden: [...overridden] };
}

export const ACTIONS = ['LISTING_DISCOVERY', 'WIDGET_DISPLAY', 'NEW_MARKETPLACE_BOOKING', 'WAITLIST_SIGNUP', 'WAITLIST_OUTREACH', 'PROVIDER_DIRECT_OPERATION', 'EXISTING_BOOKING_SERVICE', 'APPOINTMENT_RECOVERY', 'RECORDS_ACCESS', 'SUPPORT', 'REFUND'] as const;
export type GateAction = (typeof ACTIONS)[number];
export const AUDIENCES = ['PUBLIC', 'INVITED', 'PILOT', 'INTERNAL'] as const;
export type Audience = (typeof AUDIENCES)[number];
/** Obligations: never closed by any state, including PAUSED and the kill switch. */
export const OBLIGATIONS: readonly GateAction[] = ['PROVIDER_DIRECT_OPERATION', 'EXISTING_BOOKING_SERVICE', 'APPOINTMENT_RECOVERY', 'RECORDS_ACCESS', 'SUPPORT', 'REFUND'];
/** Who may use marketplace discovery and new bookings in each state. `null` = nobody. */
const REACH: Record<LaunchState, Audience[] | null> = {
  NOT_READY: null, INTERNAL_TEST: ['INTERNAL'], INVITE_ONLY: ['INTERNAL', 'INVITED'], LIMITED_PILOT: ['INTERNAL', 'INVITED', 'PILOT'],
  SOFT_LAUNCH: ['INTERNAL', 'INVITED', 'PILOT', 'PUBLIC'], PUBLIC_LAUNCH: ['INTERNAL', 'INVITED', 'PILOT', 'PUBLIC'], SCALE_READY: ['INTERNAL', 'INVITED', 'PILOT', 'PUBLIC'], PAUSED: null,
};
export interface GateDecision { allowed: boolean; state: LaunchState | 'UNMANAGED'; action: GateAction; audience: Audience; reason: string; capped: boolean }

export function decide(res: Resolution, action: GateAction, audience: Audience): GateDecision {
  const base = { state: res.state, action, audience, capped: res.state === 'SOFT_LAUNCH' && (action === 'NEW_MARKETPLACE_BOOKING') };
  if (OBLIGATIONS.includes(action)) return { ...base, allowed: true, reason: 'OBLIGATION_ALWAYS_OPEN' };
  if (res.state === 'UNMANAGED') return { ...base, allowed: true, reason: 'NO_LAUNCH_SCOPE_APPLIES' };
  if (action === 'WAITLIST_SIGNUP') return { ...base, allowed: true, reason: res.state === 'PAUSED' ? 'WAITLIST_SIGNUP_STAYS_OPEN_BUT_NO_OUTREACH' : 'WAITLIST_SIGNUP_OPEN' };
  if (action === 'WAITLIST_OUTREACH') return { ...base, allowed: res.state !== 'PAUSED' && res.state !== 'NOT_READY', reason: res.state === 'PAUSED' ? 'PAUSED' : res.state === 'NOT_READY' ? 'NOT_READY_NO_OUTREACH' : 'OUTREACH_PERMITTED_FOR_PLANNING' };
  const reach = REACH[res.state as LaunchState];
  if (!reach) return { ...base, allowed: false, reason: res.state === 'PAUSED' ? 'PAUSED' : 'NOT_READY' };
  const ok = reach.includes(audience);
  return { ...base, allowed: ok, reason: ok ? `STATE_${res.state}_ALLOWS_${audience}` : `STATE_${res.state}_EXCLUDES_${audience}` };
}

/** The full truth table launch state x action x audience, used by tests and the documentation. */
export function truthTable(): { state: LaunchState; action: GateAction; audience: Audience; allowed: boolean }[] {
  const out: { state: LaunchState; action: GateAction; audience: Audience; allowed: boolean }[] = [];
  for (const state of STATES) for (const action of ACTIONS) for (const audience of AUDIENCES)
    out.push({ state, action, audience, allowed: decide({ managed: true, state, decidedBy: [], considered: [], overridden: [] }, action, audience).allowed });
  return out;
}

export interface TransitionCheck { ok: boolean; errors: string[]; warnings: string[]; needsTwoPerson: boolean; requires: string[] }
export interface TransitionContext {
  from: LaunchState; to: LaunchState; kind: TransitionKind;
  /** Latest readiness run for this scope, if any. */
  readiness?: { status: 'OK' | 'INSUFFICIENT_DATA'; score: number | null; evaluatedAt: Date } | null;
  /** For RESUME: the state before the pause and when the pause was applied. */
  pausedFrom?: LaunchState | null; pausedAt?: Date | null;
  now: Date;
}
export const READINESS_VALID_DAYS = 7;
export const FLOOR_BY_STATE: Partial<Record<LaunchState, number>> = { INVITE_ONLY: 50, LIMITED_PILOT: 60, SOFT_LAUNCH: 70, PUBLIC_LAUNCH: 80, SCALE_READY: 90 };

/** Legal edges and the gates on them. Used by the dry run and again, unchanged, at apply time. */
export function checkTransition(c: TransitionContext): TransitionCheck {
  const errors: string[] = []; const warnings: string[] = []; const requires: string[] = [];
  const { from, to, kind } = c;
  const fi = restrictiveness(from); const ti = restrictiveness(to);
  const two = needsTwoPerson(from, to, kind);
  if (from === to) errors.push('NO_CHANGE');
  if (kind === 'KILL') {
    if (to !== 'PAUSED') errors.push('KILL_MUST_PAUSE');
  } else if (kind === 'RESUME' || kind === 'KILL_RELEASE') {
    if (from !== 'PAUSED') errors.push('NOT_PAUSED');
    if (to === 'PAUSED') errors.push('RESUME_TARGET_INVALID');
    if (kind === 'RESUME' && c.pausedFrom && restrictiveness(to) > restrictiveness(c.pausedFrom)) errors.push(`RESUME_ABOVE_PRE_PAUSE_STATE:${c.pausedFrom}`);
    requires.push('REQUALIFICATION');
    if (!c.readiness || c.readiness.status !== 'OK') errors.push('REQUALIFICATION_REQUIRED_READINESS_NOT_OK');
    else if (c.pausedAt && c.readiness.evaluatedAt.getTime() <= c.pausedAt.getTime()) errors.push('REQUALIFICATION_MUST_POST_DATE_THE_PAUSE');
    else if (kind === 'RESUME' && (FLOOR_BY_STATE[to] ?? 0) > (c.readiness.score ?? 0)) errors.push(`READINESS_BELOW_FLOOR:${FLOOR_BY_STATE[to]}`);
  } else if (to === 'PAUSED') {
    if (!isActive(from)) errors.push('PAUSE_ONLY_FROM_ACTIVE_STAGE');
  } else if (from === 'PAUSED') {
    errors.push('USE_RESUME_AFTER_REQUALIFICATION');
  } else if (ti > fi) {
    if (ti !== fi + 1) errors.push('ONE_STAGE_AT_A_TIME');
    if (FLOOR_BY_STATE[to] !== undefined) {
      requires.push('READINESS_RUN');
      const r = c.readiness;
      if (!r) errors.push('READINESS_RUN_REQUIRED');
      else if (r.status !== 'OK') errors.push('READINESS_INSUFFICIENT_DATA');
      else if ((c.now.getTime() - r.evaluatedAt.getTime()) / 86_400_000 > READINESS_VALID_DAYS) errors.push('READINESS_RUN_OLDER_THAN_7_DAYS');
      else if (r.score! < FLOOR_BY_STATE[to]!) errors.push(`READINESS_BELOW_FLOOR:${FLOOR_BY_STATE[to]}`);
    }
  } else if (kind === 'TRANSITION' || kind === 'ROLLBACK') {
    warnings.push('MORE_RESTRICTIVE_STEP_NEEDS_NO_SECOND_PERSON');
  }
  if (two) requires.push('SECOND_REVIEWER');
  return { ok: errors.length === 0, errors, warnings, needsTwoPerson: two, requires };
}

/** Current state of one scope at time t from its applied transitions (effective time respected; later effective wins, ties by sequence). */
export function stateAt(applied: { toState: LaunchState; effectiveAt: Date; seq: number }[], t: Date): { state: LaunchState; effectiveAt: Date } | null {
  const live = applied.filter((a) => a.effectiveAt.getTime() <= t.getTime()).sort((a, b) => a.effectiveAt.getTime() - b.effectiveAt.getTime() || a.seq - b.seq);
  const last = live[live.length - 1];
  return last ? { state: last.toState, effectiveAt: last.effectiveAt } : null;
}
