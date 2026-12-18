/**
 * Passport V3 g2 s05: the stage navigation the server decided, validated and cached on the device. PURE (storage is injected).
 *
 * The client never decides a stage. It validates the server answer and, when the answer is missing, corrupt, expired or from an older contract, falls back to the SAFE default: the four core
 * tabs, no Home teaser, no new commerce. Visibility is advice for the UI only: the server rechecks eligibility on every sensitive action.
 */
export const TAB_IDS = ["home", "appointments", "passport", "discover", "profile"] as const;
export type TabId = (typeof TAB_IDS)[number];
export const CORE_TABS: readonly TabId[] = ["home", "appointments", "passport", "profile"];
export const MAX_TABS = 5;
export type DiscoverMode = "OPEN" | "TEASER" | "UNAVAILABLE" | "NONE";
export type CardKind = "COMING_SOON" | "WAITLIST" | "INVITED" | "DISCOVER_OPEN";
export type Reason = "NOT_OFFERED" | "COMING_SOON" | "WAITLIST" | "NOT_ELIGIBLE" | "MAINTENANCE" | "PAUSED" | "BUILD_TOO_OLD" | "CONFIG_UNTRUSTED" | "TAB_NOT_ENABLED";
const MODES: readonly string[] = ["OPEN", "TEASER", "UNAVAILABLE", "NONE"];
const CARDS: readonly string[] = ["COMING_SOON", "WAITLIST", "INVITED", "DISCOVER_OPEN"];
const REASONS: readonly string[] = ["NOT_OFFERED", "COMING_SOON", "WAITLIST", "NOT_ELIGIBLE", "MAINTENANCE", "PAUSED", "BUILD_TOO_OLD", "CONFIG_UNTRUSTED", "TAB_NOT_ENABLED"];

export interface StageNav { tabs: TabId[]; discoverMode: DiscoverMode; discoverReason: Reason | null; homeCard: CardKind | null; commerceAllowed: boolean; configVersion: number; cacheMaxAgeSec: number }
export interface StageNavState extends StageNav { stale: boolean; safeDefault: boolean }

export const SAFE_NAV: StageNavState = { tabs: [...CORE_TABS], discoverMode: "NONE", discoverReason: "CONFIG_UNTRUSTED", homeCard: null, commerceAllowed: false, configVersion: 0, cacheMaxAgeSec: 300, stale: false, safeDefault: true };

const ORDER = (t: TabId) => TAB_IDS.indexOf(t);
/** Accepts only a well-formed answer: unique, ordered tab ids within the limit that include every core tab; known enums; commerce only with an open Discover. Anything else is rejected whole. */
export function parseNav(raw: unknown): StageNav | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.tabs) || r.tabs.length > MAX_TABS || r.tabs.some((t) => !(TAB_IDS as readonly string[]).includes(String(t)))) return null;
  const tabs = r.tabs as TabId[];
  if (new Set(tabs).size !== tabs.length || tabs.some((t, i) => i > 0 && ORDER(tabs[i - 1]) >= ORDER(t)) || CORE_TABS.some((t) => !tabs.includes(t))) return null;
  if (typeof r.discoverMode !== "string" || !MODES.includes(r.discoverMode)) return null;
  if (r.discoverReason != null && !REASONS.includes(String(r.discoverReason))) return null;
  if (r.homeCard != null && !CARDS.includes(String(r.homeCard))) return null;
  if (typeof r.commerceAllowed !== "boolean" || (r.commerceAllowed && r.discoverMode !== "OPEN")) return null;
  if (tabs.includes("discover") && r.discoverMode !== "OPEN") return null;
  const max = typeof r.cacheMaxAgeSec === "number" && r.cacheMaxAgeSec > 0 ? Math.min(r.cacheMaxAgeSec, 3600) : 300;
  return { tabs, discoverMode: r.discoverMode as DiscoverMode, discoverReason: (r.discoverReason ?? null) as Reason | null, homeCard: (r.homeCard ?? null) as CardKind | null, commerceAllowed: r.commerceAllowed, configVersion: typeof r.configVersion === "number" ? r.configVersion : 0, cacheMaxAgeSec: max };
}

export const STALE_LIMIT_MS = 24 * 3600_000;
export interface CachedNav { nav: StageNav; fetchedAt: number }
/**
 * Fresh: as served. Past its max age but within a day: the tabs stay (no flicker) while new commerce stops until confirmed. Older, missing or corrupt: the safe default.
 * Expired configuration therefore never keeps selling and never strips core access.
 */
export function navFromCache(c: CachedNav | null, now: number): StageNavState {
  if (!c) return SAFE_NAV;
  const age = now - c.fetchedAt;
  if (age < 0 || age > STALE_LIMIT_MS) return SAFE_NAV;
  if (age <= c.nav.cacheMaxAgeSec * 1000) return { ...c.nav, stale: false, safeDefault: false };
  return { ...c.nav, commerceAllowed: false, stale: true, safeDefault: false };
}
export const cacheKey = (market: string, city: string) => `kx-stage-nav:${market}:${city}`;
export async function loadCached(get: (k: string) => Promise<string | null>, key: string): Promise<CachedNav | null> {
  try {
    const o = JSON.parse((await get(key)) ?? "null") as { nav?: unknown; fetchedAt?: unknown } | null;
    const nav = parseNav(o?.nav);
    return nav && typeof o?.fetchedAt === "number" ? { nav, fetchedAt: o.fetchedAt } : null;
  } catch { return null; }
}
export const saveCached = (set: (k: string, v: string) => Promise<void>, key: string, nav: StageNav, now: number) => set(key, JSON.stringify({ nav, fetchedAt: now }));

/** The person's chosen area. Market defaults to the one live market; the city is empty until chosen, which asks only for market-level settings. */
export interface Place { market: string; city: string }
export const DEFAULT_PLACE: Place = { market: "EG", city: "" };
export const PLACE_KEY = "kx-stage-place";
export const parsePlace = (s: string | null): Place => { try { const o = JSON.parse(s ?? "null") as Partial<Place> | null; return o && /^[A-Z]{2}$/.test(String(o.market)) && /^[a-z0-9_-]{0,64}$/.test(String(o.city ?? "")) ? { market: String(o.market), city: String(o.city ?? "") } : DEFAULT_PLACE; } catch { return DEFAULT_PLACE; } };

/** Selection continuity when the tab set changes (mirrors the server rule): a tab that still exists keeps its place; a vanished Discover lands on Home with the reason, except while a payment or draft is in flight. */
export function reconcile(prev: { tab: TabId; inFlight: boolean }, tabs: readonly TabId[]): { tab: TabId; notice: boolean; deferred: boolean } {
  if (tabs.includes(prev.tab)) return { tab: prev.tab, notice: false, deferred: false };
  return prev.inFlight ? { tab: prev.tab, notice: true, deferred: true } : { tab: "home", notice: true, deferred: false };
}
