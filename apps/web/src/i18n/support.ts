import { DEFAULT_SUPPORT, I18N_LANGUAGE_FLAGS, localeSupportFromFlags, type LocaleSupport } from "@kiorly/contracts/i18n";

/**
 * Which languages are selectable right now. French and Spanish are OFF until `platform.i18n_fr` / `platform.i18n_es` are effective ON for the
 * environment (founder-approved enablement); Arabic and English are always on. The support map is module state, read synchronously by the URL
 * resolver, and updated from the effective-flags response. A missing or unreachable flag keeps the language OFF (the opposite of useFeature: a
 * language nobody approved must never appear by accident).
 */
let support: LocaleSupport = DEFAULT_SUPPORT;
const listeners = new Set<() => void>();
const CACHE_KEY = "kx-lang-support";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export const getLangSupport = (): LocaleSupport => support;
export const subscribeLangSupport = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

const sameSupport = (a: LocaleSupport, b: LocaleSupport) => ["fr", "es"].every((l) => a[l]?.selectable === b[l]?.selectable);

export function setLangSupport(next: LocaleSupport, win: Pick<Window, "localStorage"> | undefined = typeof window === "undefined" ? undefined : window): void {
  const changed = !sameSupport(support, next);
  support = next;
  try { win?.localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), fr: !!next.fr?.selectable, es: !!next.es?.selectable })); } catch { /* storage blocked */ }
  if (changed) listeners.forEach((f) => f());
}

/** Support map from the `flags` object of GET /api/v1/flags/effective. Only an explicit `enabled: true` turns a language on. */
export function supportFromEffectiveFlags(flags: Record<string, { enabled?: boolean } | undefined> | null | undefined): LocaleSupport {
  return localeSupportFromFlags((key) => flags?.[key]?.enabled === true);
}

/** Last known support, written by the previous visit (a few hours at most). Lets a /fr link render in French at first paint when the language is ON. */
export function readCachedSupport(win: Pick<Window, "localStorage"> | undefined = typeof window === "undefined" ? undefined : window): LocaleSupport | null {
  try {
    const raw = win?.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as { at?: number; fr?: boolean; es?: boolean };
    if (typeof j.at !== "number" || Date.now() - j.at > CACHE_TTL_MS) return null;
    return localeSupportFromFlags((k) => (k === I18N_LANGUAGE_FLAGS.fr ? !!j.fr : k === I18N_LANGUAGE_FLAGS.es ? !!j.es : false));
  } catch { return null; }
}

/**
 * Called once before the first render, and only when the visit actually asks for fr or es (a /fr or /es link, or a stored fr or es choice): the
 * support is taken from the cache, else from one short flags request. Visitors in ar or en pay nothing. A failure leaves fr and es OFF, which is the
 * safe answer: the URL then falls back to the resolved language.
 */
export async function primeLangSupport(wantsFrEs: boolean, fetcher: typeof fetch = typeof fetch === "undefined" ? (undefined as never) : fetch.bind(globalThis), win: Window | undefined = typeof window === "undefined" ? undefined : window): Promise<void> {
  if (!wantsFrEs) return;
  const cached = readCachedSupport(win);
  if (cached) { support = cached; return; }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 1500);
    const res = await fetcher("/api/v1/flags/effective", { signal: ctl.signal, credentials: "same-origin", headers: { accept: "application/json" } });
    clearTimeout(timer);
    if (!res.ok) return;
    const body = (await res.json()) as { flags?: Record<string, { enabled?: boolean }> };
    setLangSupport(supportFromEffectiveFlags(body.flags), win);
  } catch { /* unreachable: fr and es stay OFF */ }
}

/** Test seam. */
export function resetLangSupport(): void { support = DEFAULT_SUPPORT; listeners.clear(); }
