/**
 * PASSPORT V3 (One Patient App) section 07: module visibility. PURE: no clock, no database, no network.
 *
 * The app shows or hides a MODULE from a versioned, validated configuration. Visibility is never entitlement:
 * every decision carries `entitled: false` as a literal, and the server re-checks every sensitive action (see `recheck`).
 *
 * THE DECISION TABLE (single source; `DECISION_TABLE` below is generated into the docs and tests, never hand-copied):
 *   visibility     -> V2 market mode it needs at least (ceiling of the market)   -> what the person sees                      -> new commerce
 *   HIDDEN         -> any                                                           nothing                                     no
 *   COMING_SOON    -> DISABLED, SHADOW (teaser only)                                 approved teaser card, no booking button     no
 *   WAITLIST       -> DISABLED, SHADOW                                               teaser with notify / early access           no
 *   INTERNAL_TEST  -> INTERNAL                                                       full module, internal audience only         internal audience only
 *   INVITE_ONLY    -> INVITE_ONLY                                                    full module for invited (and internal)      invited/internal
 *   BETA           -> CLOSED_BETA                                                    full module for the beta cohort             beta cohort/invited/internal
 *   ACTIVE         -> SOFT_LAUNCH (scoped rules only) or PUBLIC                      full module                                 yes
 *   MAINTENANCE    -> any                                                            visible, read only, explained               no
 *   PAUSED         -> any                                                            no new acquisition; existing obligations kept  no
 * The market mode is a CEILING: the effective visibility is never more open than the market mode allows, whatever the configuration says.
 * DISABLED forbids commerce even when an approved teaser is visible. SHADOW never exposes simulated supply to a real person.
 *
 * Evaluation order (most restrictive gate wins): 1 strict safety constraints (kill switch, cross-market, uncertain config)
 *   2 market ceiling  3 applicable restrictions (HIDDEN, PAUSED, MAINTENANCE rules)  4 positive rollout (audience, platform, build, cohort, deterministic percentage).
 * Core access (Passport, Appointments, My Care, My Providers, Family, Profile) is never closed by this configuration: it has its own safe default and ignores the kill switch.
 */
import { createHash } from 'node:crypto';

export const VISIBILITIES = ['HIDDEN', 'COMING_SOON', 'WAITLIST', 'INTERNAL_TEST', 'INVITE_ONLY', 'BETA', 'ACTIVE', 'MAINTENANCE', 'PAUSED'] as const;
export type Visibility = (typeof VISIBILITIES)[number];
/** V2 operating modes (passport-v2-g5 shadow-core MODES; repeated as a type only so this module has no runtime dependency on that file). */
export const MARKET_MODES = ['DISABLED', 'SHADOW', 'INTERNAL', 'INVITE_ONLY', 'CLOSED_BETA', 'SOFT_LAUNCH', 'PUBLIC', 'PAUSED'] as const;
export type MarketMode = (typeof MARKET_MODES)[number];

export const CORE_MODULES = ['PASSPORT', 'APPOINTMENTS', 'MY_CARE', 'MY_PROVIDERS', 'FAMILY', 'PROFILE'] as const;
export const COMMERCE_MODULES = ['DISCOVER', 'PAY'] as const;
export const MODULES = [...CORE_MODULES, ...COMMERCE_MODULES] as const;
export type ModuleKey = (typeof MODULES)[number];
export const isCore = (m: ModuleKey): boolean => (CORE_MODULES as readonly string[]).includes(m);

/** Openness rank, lowest = most restrictive. Equal rank never happens between distinct visibilities. */
export const RANK: Record<Visibility, number> = { HIDDEN: 0, PAUSED: 1, MAINTENANCE: 2, COMING_SOON: 3, WAITLIST: 4, INTERNAL_TEST: 5, INVITE_ONLY: 6, BETA: 7, ACTIVE: 8 };
export const RESTRICTIONS: readonly Visibility[] = ['HIDDEN', 'PAUSED', 'MAINTENANCE'];
const isRestriction = (v: Visibility): boolean => RESTRICTIONS.includes(v);
const minVis = (a: Visibility, b: Visibility): Visibility => (RANK[a] <= RANK[b] ? a : b);

/** Highest visibility each market mode permits. */
export const MODE_CEILING: Record<MarketMode, Visibility> = {
  DISABLED: 'WAITLIST', SHADOW: 'WAITLIST', INTERNAL: 'INTERNAL_TEST', INVITE_ONLY: 'INVITE_ONLY', CLOSED_BETA: 'BETA', SOFT_LAUNCH: 'ACTIVE', PUBLIC: 'ACTIVE', PAUSED: 'PAUSED',
};
export type Nav = 'NONE' | 'TEASER' | 'FULL' | 'FULL_READONLY';
const NAV: Record<Visibility, Nav> = { HIDDEN: 'NONE', COMING_SOON: 'TEASER', WAITLIST: 'TEASER', INTERNAL_TEST: 'FULL', INVITE_ONLY: 'FULL', BETA: 'FULL', ACTIVE: 'FULL', MAINTENANCE: 'FULL_READONLY', PAUSED: 'NONE' };

export const DECISION_TABLE = VISIBILITIES.map((v) => ({
  visibility: v, rank: RANK[v], nav: NAV[v],
  minimumMarketMode: v === 'HIDDEN' || v === 'MAINTENANCE' || v === 'PAUSED' ? 'ANY' : (MARKET_MODES.find((m) => RANK[MODE_CEILING[m]] >= RANK[v]) as MarketMode),
  audience: v === 'INTERNAL_TEST' ? 'INTERNAL' : v === 'INVITE_ONLY' ? 'INVITED_OR_INTERNAL' : v === 'BETA' ? 'BETA_COHORT_INVITED_OR_INTERNAL' : v === 'ACTIVE' ? 'ELIGIBLE_IN_SCOPE' : 'ANYONE_IN_SCOPE',
  newCommerce: v === 'INTERNAL_TEST' || v === 'INVITE_ONLY' || v === 'BETA' || v === 'ACTIVE',
}));

export const PLATFORMS = ['ios', 'android', 'web'] as const;
export const ENVIRONMENTS = ['local', 'test', 'pilot', 'prod'] as const;
export type Platform = (typeof PLATFORMS)[number];
export type Environment = (typeof ENVIRONMENTS)[number];

export interface RuleScope {
  env?: Environment; country?: string; governorate?: string; city?: string; district?: string; vertical?: string; service?: string;
  platforms?: Platform[]; minBuild?: number; cohorts?: string[];
}
export interface ModuleRule { id: string; module: ModuleKey; visibility: Visibility; scope: RuleScope; /** 0..100, default 100; deterministic by pseudonymous cohort key */ rolloutPercent?: number; note?: string }
export interface ConfigDoc {
  schema: 1; version: number; env: Environment; issuedAt: string; effectiveAt: string; expiresAt: string;
  rules: ModuleRule[]; kill: { modules: (ModuleKey | '*')[]; reason?: string } | null; rollbackOf?: number | null; checksum?: string;
}
export interface EvalContext {
  env: Environment; country: string; homeMarket: string; governorate?: string; city?: string; district?: string; vertical?: string; service?: string;
  platform: Platform; build?: number; cohorts: string[]; /** pseudonymous, stable across devices and restarts; never the account id */ cohortKey: string;
  internal: boolean; invited: boolean; marketMode: MarketMode;
  /** CONFIRMED = a validated, fresh configuration; UNCERTAIN = stale, conflicting or safe default. New commerce stops, core access stays. */
  confidence: 'CONFIRMED' | 'UNCERTAIN';
}
export interface Decision {
  module: ModuleKey; visibility: Visibility; nav: Nav; allowNewCommerce: boolean; obligationsOpen: true; entitled: false;
  simulatedSupplyVisible: false; reasons: string[]; decidedBy: string[]; configVersion: number | null;
}

const D = 10_000;
/** Deterministic 0..9999 bucket: stable for the same key, module and rule across restarts and devices. Raising a percentage only ever adds people. */
export const bucketOf = (cohortKey: string, module: string, ruleId: string): number => parseInt(createHash('sha256').update(`${cohortKey}|${module}|${ruleId}`).digest('hex').slice(0, 8), 16) % D;
export const inRollout = (cohortKey: string, module: string, rule: Pick<ModuleRule, 'id' | 'rolloutPercent'>): boolean => {
  const p = rule.rolloutPercent ?? 100; if (p >= 100) return true; if (p <= 0) return false;
  return bucketOf(cohortKey, module, rule.id) < Math.round(p * (D / 100));
};

const DIMS = ['env', 'country', 'governorate', 'city', 'district', 'vertical', 'service'] as const;
const lc = (v: string | undefined | null): string => (v ?? '').trim().toLowerCase();
/** Scope matching only: every dimension a rule sets must equal the context. Platform, build and cohort are audience checks, evaluated separately. */
export function scopeMatches(s: RuleScope, c: EvalContext): boolean {
  for (const d of DIMS) { const want = s[d]; if (want === undefined || want === null || String(want).trim() === '') continue; if (lc(String(want)) !== lc((c as unknown as Record<string, string | undefined>)[d])) return false; }
  return true;
}
const scopeDepth = (s: RuleScope): number => DIMS.filter((d) => !!s[d]).length;
function audienceOk(r: ModuleRule, c: EvalContext): { ok: boolean; why?: string } {
  const s = r.scope;
  if (s.platforms && s.platforms.length && !s.platforms.includes(c.platform)) return { ok: false, why: 'PLATFORM_NOT_IN_RULE' };
  if (s.minBuild !== undefined && (c.build === undefined || c.build < s.minBuild)) return { ok: false, why: 'BUILD_BELOW_MINIMUM' };
  if (s.cohorts && s.cohorts.length && !s.cohorts.some((x) => c.cohorts.map(lc).includes(lc(x)))) return { ok: false, why: 'COHORT_NOT_ELIGIBLE' };
  if (r.visibility === 'INTERNAL_TEST' && !c.internal) return { ok: false, why: 'INTERNAL_AUDIENCE_REQUIRED' };
  if (r.visibility === 'INVITE_ONLY' && !(c.invited || c.internal)) return { ok: false, why: 'INVITATION_REQUIRED' };
  if (r.visibility === 'BETA' && !(c.internal || c.invited || (s.cohorts && s.cohorts.length))) return { ok: false, why: 'BETA_COHORT_REQUIRED' };
  return { ok: true };
}

/** Core modules fall back to ACTIVE when nothing applies, optional commerce modules to HIDDEN. */
export const SAFE_DEFAULT_VISIBILITY = (m: ModuleKey): Visibility => (isCore(m) ? 'ACTIVE' : 'HIDDEN');

export function evaluateModule(doc: ConfigDoc | null, module: ModuleKey, c: EvalContext): Decision {
  const reasons: string[] = []; const decidedBy: string[] = [];
  const base = { module, obligationsOpen: true as const, entitled: false as const, simulatedSupplyVisible: false as const, configVersion: doc?.version ?? null };
  const done = (visibility: Visibility, extraCommerceOk = true): Decision => {
    const commerceVis = visibility === 'INTERNAL_TEST' ? c.internal : visibility === 'INVITE_ONLY' ? (c.invited || c.internal) : visibility === 'BETA' || visibility === 'ACTIVE';
    const allowNewCommerce = !isCore(module) && commerceVis && extraCommerceOk && c.confidence === 'CONFIRMED' && c.marketMode !== 'DISABLED' && c.marketMode !== 'SHADOW' && c.marketMode !== 'PAUSED';
    if (!allowNewCommerce && !isCore(module) && c.confidence === 'UNCERTAIN') reasons.push('CONFIG_UNCERTAIN_COMMERCE_STOPPED');
    if ((c.marketMode === 'DISABLED' || c.marketMode === 'SHADOW') && !isCore(module)) reasons.push('MARKET_MODE_FORBIDS_COMMERCE');
    return { ...base, visibility, nav: NAV[visibility], allowNewCommerce, reasons, decidedBy };
  };
  // 1. strict safety constraints
  if (!isCore(module)) {
    if (doc?.kill && (doc.kill.modules.includes('*') || doc.kill.modules.includes(module))) { reasons.push('KILL_SWITCH'); return done('PAUSED', false); }
    if (lc(c.country) !== lc(c.homeMarket)) { reasons.push('CROSS_MARKET_DENIED'); return done('HIDDEN', false); }
  }
  const rules = (doc?.rules ?? []).filter((r) => r.module === module && scopeMatches(r.scope, c));
  // 2. market ceiling (core modules are not market-gated)
  const ceiling: Visibility = isCore(module) ? 'ACTIVE' : MODE_CEILING[c.marketMode];
  if (!isCore(module) && ceiling !== 'ACTIVE') reasons.push(`MARKET_MODE_${c.marketMode}_CEILING_${ceiling}`);
  // 3. restrictions
  let restriction: Visibility | null = null;
  for (const r of rules.filter((x) => isRestriction(x.visibility))) {
    if (!inRollout(c.cohortKey, module, r)) continue;
    const a = audienceOk(r, c); if (!a.ok) continue;
    if (restriction === null || RANK[r.visibility] < RANK[restriction]) { restriction = r.visibility; }
  }
  if (restriction) for (const r of rules) if (r.visibility === restriction) decidedBy.push(r.id);
  // 4. positive rollout: the most open rule that grants this person
  let positive: Visibility | null = null; let positiveRule: ModuleRule | null = null;
  for (const r of rules.filter((x) => !isRestriction(x.visibility))) {
    const a = audienceOk(r, c);
    if (!a.ok) { reasons.push(`RULE_${r.id}_${a.why}`); continue; }
    if (!inRollout(c.cohortKey, module, r)) { reasons.push(`RULE_${r.id}_NOT_IN_ROLLOUT`); continue; }
    if (positive === null || RANK[r.visibility] > RANK[positive] || (RANK[r.visibility] === RANK[positive] && scopeDepth(r.scope) > scopeDepth(positiveRule!.scope))) { positive = r.visibility; positiveRule = r; }
  }
  let scopedOk = true;
  if (positive === 'ACTIVE' && !isCore(module) && c.marketMode === 'SOFT_LAUNCH' && positiveRule && scopeDepth(positiveRule.scope) < 2) { reasons.push('SOFT_LAUNCH_NEEDS_SCOPED_RULE'); positive = 'COMING_SOON'; scopedOk = false; }
  if (positiveRule && positive === positiveRule.visibility) decidedBy.push(positiveRule.id);
  let v: Visibility = positive ?? SAFE_DEFAULT_VISIBILITY(module);
  if (positive === null) reasons.push('NO_RULE_GRANTS_SAFE_DEFAULT');
  v = minVis(v, ceiling);
  if (restriction) v = minVis(v, restriction);
  // a PAUSED / MAINTENANCE restriction on core modules would break care access: core stays reachable, read only
  if (isCore(module) && (v === 'PAUSED' || v === 'HIDDEN')) { reasons.push('CORE_ACCESS_PRESERVED'); v = 'MAINTENANCE'; }
  return done(v, scopedOk);
}

export function evaluateAll(doc: ConfigDoc | null, c: EvalContext): Record<ModuleKey, Decision> {
  return Object.fromEntries(MODULES.map((m) => [m, evaluateModule(doc, m, c)])) as Record<ModuleKey, Decision>;
}

/** Direct services (own booking page, check-in, receipts, results) never depend on Marketplace restrictions; only an independent provider-level suspension closes one. */
export const directCareAllowed = (independent: { providerSuspended?: boolean } = {}): { allowed: boolean; reason: string } =>
  independent.providerSuspended ? { allowed: false, reason: 'PROVIDER_SUSPENDED_INDEPENDENTLY' } : { allowed: true, reason: 'DIRECT_CARE_NOT_GATED_BY_MARKETPLACE' };

export type SensitiveAction = 'OPEN_LINK' | 'VIEW' | 'START_BOOKING' | 'PAY' | 'CONFIRM_BOOKING' | 'JOIN_WAITLIST' | 'OPT_IN' | 'RESCHEDULE_EXISTING' | 'REFUND' | 'VIEW_RESULT' | 'COMPLAINT';
const OBLIGATION_ACTIONS: readonly SensitiveAction[] = ['RESCHEDULE_EXISTING', 'REFUND', 'VIEW_RESULT', 'COMPLAINT'];
/** The server re-evaluates on every sensitive action, including links. Opening a link never performs a payment, grant or check-in. */
export function recheck(doc: ConfigDoc | null, module: ModuleKey, action: SensitiveAction, c: EvalContext): { allowed: boolean; reason: string; decision: Decision } {
  const d = evaluateModule(doc, module, c);
  if (OBLIGATION_ACTIONS.includes(action)) return { allowed: true, reason: 'OBLIGATION_ALWAYS_OPEN', decision: d };
  if (action === 'OPEN_LINK' || action === 'VIEW') return { allowed: d.nav !== 'NONE' || isCore(module), reason: d.nav === 'NONE' ? 'MODULE_NOT_VISIBLE_SAFE_FALLBACK' : 'VISIBLE', decision: d };
  if (action === 'JOIN_WAITLIST') return { allowed: d.nav === 'TEASER' || d.nav === 'FULL', reason: d.nav === 'NONE' ? 'NOT_VISIBLE' : 'OK', decision: d };
  return { allowed: d.allowNewCommerce, reason: d.allowNewCommerce ? 'COMMERCE_ALLOWED' : (d.reasons[0] ?? `VISIBILITY_${d.visibility}`), decision: d };
}
