/**
 * PASSPORT V3 g2 s05: navigation by stage. PURE.
 *
 * Pre-launch default (Egypt TEST): Home, Appointments, Passport, Profile and a dismissible, frequency limited Discover coming-soon card on Home.
 * Near launch a configurable placement setting adds the fifth tab (Discover). After launch: Home, Appointments, Passport, Discover, Profile. Never more than five tabs.
 * Route ids are stable: a tab appearing or disappearing never renames another. Navigation visibility never confers entitlement: the server rechecks eligibility on every action.
 * Per-module visibility uses the V3 vocabulary; g3 owns the full decision table (s07). Until it lands, `visibilityFromLaunch` in the service is the single adapter.
 */
export const VISIBILITIES = ['HIDDEN', 'COMING_SOON', 'WAITLIST', 'INTERNAL_TEST', 'INVITE_ONLY', 'BETA', 'ACTIVE', 'MAINTENANCE', 'PAUSED'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const ROUTE = { home: 'home', appointments: 'appointments', passport: 'passport', discover: 'discover', profile: 'profile' } as const;
export type RouteId = (typeof ROUTE)[keyof typeof ROUTE];
export const MAX_TABS = 5;
/** Order is fixed: Discover sits between Passport and Profile when present. */
const ORDER: readonly RouteId[] = ['home', 'appointments', 'passport', 'discover', 'profile'];
export const CORE_TABS: readonly RouteId[] = ['home', 'appointments', 'passport', 'profile'];

/** Who can actually use discovery: positive only when the server has verified the person for this scope. */
export type DiscoverAudience = 'PUBLIC' | 'INVITED';

export interface NavInput {
  /** Visibility of each service area for the person's scope (already resolved by the server). */
  areas: Visibility[];
  audience: DiscoverAudience;
  /** The configurable placement setting: the fifth tab may only appear when set. */
  discoverTabEnabled: boolean;
  /** The caller's build can render Discover (minimum compatible build). */
  buildSupportsDiscover: boolean;
  /** false when config was missing, corrupt, expired or conflicting: safe defaults apply. */
  configTrusted: boolean;
}

export type DiscoverMode = 'OPEN' | 'TEASER' | 'UNAVAILABLE' | 'NONE';
export type CardKind = 'COMING_SOON' | 'WAITLIST' | 'INVITED' | 'DISCOVER_OPEN';
export interface NavDecision {
  tabs: RouteId[];
  discoverMode: DiscoverMode;
  /** Why Discover is not open, as a stable code the client maps to translated copy. */
  discoverReason: 'NOT_OFFERED' | 'COMING_SOON' | 'WAITLIST' | 'NOT_ELIGIBLE' | 'MAINTENANCE' | 'PAUSED' | 'BUILD_TOO_OLD' | 'CONFIG_UNTRUSTED' | 'TAB_NOT_ENABLED' | null;
  homeCard: CardKind | null;
  /** New commerce through Discover: false in every state except open. Existing bookings, payments and records are never gated by this. */
  commerceAllowed: boolean;
  /** Safe return when Discover disappears while open. */
  fallbackRoute: RouteId;
  fallbackLinks: ('home' | 'appointments')[];
}

/** A person can be served by an area now only when the state is live AND the audience check passed. INTERNAL_TEST is never reachable from a patient request. */
export function areaOpenFor(v: Visibility, a: DiscoverAudience): boolean {
  if (v === 'ACTIVE') return true;
  if (v === 'BETA' || v === 'INVITE_ONLY') return a === 'INVITED';
  return false;
}

export function resolveNavigation(i: NavInput): NavDecision {
  const base = { fallbackRoute: ROUTE.home, fallbackLinks: ['home', 'appointments'] as ('home' | 'appointments')[] };
  const closed = (reason: NavDecision['discoverReason'], mode: DiscoverMode, card: CardKind | null): NavDecision => ({ tabs: [...CORE_TABS], discoverMode: mode, discoverReason: reason, homeCard: card, commerceAllowed: false, ...base });
  if (!i.configTrusted) return closed('CONFIG_UNTRUSTED', 'NONE', null); // safe core access, no new commerce, no invented teaser
  const areas = i.areas.length ? i.areas : (['HIDDEN'] as Visibility[]);
  const open = areas.some((v) => areaOpenFor(v, i.audience));
  if (open) {
    if (!i.buildSupportsDiscover) return closed('BUILD_TOO_OLD', 'UNAVAILABLE', null);
    const tab = i.discoverTabEnabled;
    return { tabs: tab ? [...ORDER] : [...CORE_TABS], discoverMode: 'OPEN', discoverReason: tab ? null : 'TAB_NOT_ENABLED', homeCard: tab ? null : 'DISCOVER_OPEN', commerceAllowed: true, ...base };
  }
  if (areas.some((v) => v === 'PAUSED')) return closed('PAUSED', 'UNAVAILABLE', null);
  if (areas.some((v) => v === 'MAINTENANCE')) return closed('MAINTENANCE', 'UNAVAILABLE', null);
  if (areas.some((v) => (v === 'BETA' || v === 'INVITE_ONLY'))) return closed('NOT_ELIGIBLE', 'NONE', i.audience === 'INVITED' ? 'INVITED' : null);
  const teaser = areas.filter((v) => v === 'WAITLIST' || v === 'COMING_SOON');
  if (!teaser.length) return closed('NOT_OFFERED', 'NONE', null);
  const best = teaser.some((v) => v === 'WAITLIST') ? 'WAITLIST' : 'COMING_SOON';
  return closed(best, 'TEASER', best);
}

/** Never exceed five tabs and keep ids unique and ordered: used by tests and as a runtime guard on the way out. */
export const assertTabs = (tabs: readonly RouteId[]): boolean => tabs.length <= MAX_TABS && new Set(tabs).size === tabs.length && tabs.every((t, k) => k === 0 || ORDER.indexOf(tabs[k - 1]) < ORDER.indexOf(t)) && CORE_TABS.every((t) => tabs.includes(t));

/**
 * Selection continuity when the tab set changes: the selected tab, its scroll position and the active subject are kept when the tab still exists.
 * When Discover disappears while open the person lands on Home with an explanation and links to Home and existing appointments. An in-progress payment or draft is never reset:
 * `inFlight` keeps the current screen until the person finishes or leaves it.
 */
export function reconcileSelection(prev: { tab: RouteId; subjectId: string | null; scroll: number; inFlight: boolean }, tabs: readonly RouteId[], reasonWhenGone: NavDecision['discoverReason']):
  { tab: RouteId; subjectId: string | null; scroll: number; notice: NavDecision['discoverReason'] | null; deferred: boolean } {
  if (tabs.includes(prev.tab)) return { tab: prev.tab, subjectId: prev.subjectId, scroll: prev.scroll, notice: null, deferred: false };
  if (prev.inFlight) return { tab: prev.tab, subjectId: prev.subjectId, scroll: prev.scroll, notice: reasonWhenGone, deferred: true };
  return { tab: ROUTE.home, subjectId: prev.subjectId, scroll: 0, notice: reasonWhenGone, deferred: false };
}

// ───────────── Home card: dismissible and frequency limited ─────────────
export const CARD_COOLDOWN_DAYS = 14;
export const CARD_MAX_DISMISSALS = 3;
export interface CardState { dismissCount: number; lastDismissedAt: Date | null; lastShownKind: CardKind | null }
/** A dismissal hides the card for the cooldown. After the maximum number of dismissals it stays hidden until the kind changes (a new stage is new information). */
export function shouldShowCard(kind: CardKind | null, s: CardState | null, now: Date): boolean {
  if (!kind) return false;
  if (!s || !s.lastDismissedAt) return true;
  if (s.lastShownKind !== kind) return true;
  if (s.dismissCount >= CARD_MAX_DISMISSALS) return false;
  return now.getTime() - s.lastDismissedAt.getTime() >= CARD_COOLDOWN_DAYS * 86_400_000;
}
export const afterDismiss = (kind: CardKind, s: CardState | null, now: Date): CardState => ({ dismissCount: s && s.lastShownKind === kind ? s.dismissCount + 1 : 1, lastDismissedAt: now, lastShownKind: kind });

// ───────────── Patient situations (s05 states) ─────────────
export const SITUATIONS = ['NEW_INDEPENDENT', 'INVITED_PATIENT', 'RETURNING', 'NO_LINKED_PROVIDER', 'PENDING_CLAIM', 'MULTIPLE_PROVIDERS', 'GUARDIAN', 'REVOKED_ACCESS', 'OFFLINE', 'SLOW_NETWORK', 'DOWNTIME'] as const;
export type Situation = (typeof SITUATIONS)[number];
export interface SituationFacts { online: boolean; slow: boolean; downtime: boolean; providers: number; pendingClaims: number; invited: boolean; guardianOf: number; revoked: number; hasVisited: boolean }
export interface SituationView { primary: Situation; also: Situation[]; /** Every situation has a next step and a way out: never an empty dead end. */ actions: ('SHOW_PASSPORT_QR' | 'CLAIM_RECORDS' | 'ADD_PROVIDER_BY_CODE' | 'BROWSER_ALTERNATIVE' | 'RETRY' | 'ASSISTED_HELP' | 'SWITCH_PERSON' | 'REVIEW_ACCESS' | 'OPEN_CACHED' | 'CONTACT_SUPPORT')[] }
const ACT: Record<Situation, SituationView['actions']> = {
  NEW_INDEPENDENT: ['SHOW_PASSPORT_QR', 'ADD_PROVIDER_BY_CODE', 'ASSISTED_HELP'],
  INVITED_PATIENT: ['CLAIM_RECORDS', 'SHOW_PASSPORT_QR', 'ASSISTED_HELP'],
  RETURNING: ['SHOW_PASSPORT_QR'],
  NO_LINKED_PROVIDER: ['ADD_PROVIDER_BY_CODE', 'SHOW_PASSPORT_QR', 'BROWSER_ALTERNATIVE'],
  PENDING_CLAIM: ['CLAIM_RECORDS', 'ASSISTED_HELP'],
  MULTIPLE_PROVIDERS: ['SHOW_PASSPORT_QR'],
  GUARDIAN: ['SWITCH_PERSON', 'SHOW_PASSPORT_QR'],
  REVOKED_ACCESS: ['REVIEW_ACCESS', 'CONTACT_SUPPORT'],
  OFFLINE: ['OPEN_CACHED', 'RETRY', 'BROWSER_ALTERNATIVE'],
  SLOW_NETWORK: ['OPEN_CACHED', 'RETRY'],
  DOWNTIME: ['OPEN_CACHED', 'BROWSER_ALTERNATIVE', 'CONTACT_SUPPORT'],
};
export function resolveSituation(f: SituationFacts): SituationView {
  const found: Situation[] = [];
  if (!f.online) found.push('OFFLINE'); else if (f.downtime) found.push('DOWNTIME'); else if (f.slow) found.push('SLOW_NETWORK');
  if (f.revoked > 0) found.push('REVOKED_ACCESS');
  if (f.guardianOf > 0) found.push('GUARDIAN');
  if (f.pendingClaims > 0) found.push('PENDING_CLAIM');
  if (f.providers > 1) found.push('MULTIPLE_PROVIDERS');
  else if (f.providers === 0 && !f.invited && !f.hasVisited) found.push('NEW_INDEPENDENT');
  else if (f.providers === 0) found.push(f.invited ? 'INVITED_PATIENT' : 'NO_LINKED_PROVIDER');
  if (f.invited && !found.includes('INVITED_PATIENT') && f.providers <= 1 && f.pendingClaims === 0 && !f.hasVisited) found.push('INVITED_PATIENT');
  if (!found.length || (!found.some((s) => !['OFFLINE', 'DOWNTIME', 'SLOW_NETWORK'].includes(s)) && f.hasVisited)) found.push('RETURNING');
  const primary = found[0];
  const actions = [...new Set(found.flatMap((s) => ACT[s]))] as SituationView['actions'];
  return { primary, also: found.slice(1), actions };
}

// ───────────── Interim adapter from the launch state ladder to module visibility ─────────────
/**
 * The single place that maps the existing launch ladder (ps-07) onto the V3 visibility vocabulary. g3 owns the full decision table (s07) and replaces this function; until then it is the
 * documented interim. For NOT_READY and UNMANAGED the explicit teaser setting decides (default HIDDEN: nothing is shown unless Control Center chose to show it).
 */
export type LaunchStateLike = 'NOT_READY' | 'INTERNAL_TEST' | 'INVITE_ONLY' | 'LIMITED_PILOT' | 'SOFT_LAUNCH' | 'PUBLIC_LAUNCH' | 'SCALE_READY' | 'PAUSED' | 'UNMANAGED';
export const TEASER_SETTINGS = ['HIDDEN', 'COMING_SOON', 'WAITLIST', 'MAINTENANCE'] as const;
export type TeaserSetting = (typeof TEASER_SETTINGS)[number];
export function visibilityFromLaunch(state: LaunchStateLike, teaser: TeaserSetting): Visibility {
  switch (state) {
    case 'PAUSED': return 'PAUSED';
    case 'INTERNAL_TEST': return 'INTERNAL_TEST';
    case 'INVITE_ONLY': return 'INVITE_ONLY';
    case 'LIMITED_PILOT': return 'BETA';
    case 'SOFT_LAUNCH': case 'PUBLIC_LAUNCH': case 'SCALE_READY': return 'ACTIVE';
    default: return teaser;
  }
}
