import { explicitLocaleChoice, resolveLocale, toLocaleId, type LocaleSupport } from "@kiorly/contracts/i18n";
import { getLangSupport } from "./support";

/**
 * Language in the URL (founder requirement, 29 Nov 2026; four languages from programme KIORLY_I18N_FR_ES). Every SPA route lives under
 * /ar/... /en/... /fr/... or /es/...; the LANGUAGE is always the first path segment and the country the second, so `/es/` is never Spain.
 * This file is pure (no React, no router, no DOM at import) so the rules are unit tested in isolation.
 *
 * Rules:
 *  - resolution order (contract `resolveLocale`): URL language (this view only) > saved authenticated account preference > device preference >
 *    browser / OS language > market default (ar);
 *  - a language that comes from a link is VIEW-ONLY: it is never written to the stored preference. Only a deliberate switcher choice persists
 *    (`explicitChoice`) and updates the URL;
 *  - fr and es are used only while their flags are ON (`getLangSupport`); a /fr or /es link while OFF is replaced by the same page in the resolved language;
 *  - /auth/callback is registered as the OIDC redirect URI in Passport and is never prefixed (the language is kept in storage instead);
 *  - redirects replace the history entry, so Back never loops.
 */
export const LANGS = ["ar", "en", "fr", "es"] as const;
export type RouteLang = (typeof LANGS)[number];
export const DEFAULT_LANG: RouteLang = "ar";
export const LANG_STORAGE_KEY = "kx-lang";
export const LANG_COOKIE = "kx-lang";
export const ACCOUNT_LANG_KEY = "kx-account-lang";
/** Autonyms shown in the switcher, in the registry order. No flags: a language is not a country. */
export const AUTONYMS: Readonly<Record<RouteLang, string>> = { ar: "العربية", en: "English", fr: "Français", es: "Español" };

export const isRouteLang = (v: unknown): v is RouteLang => typeof v === "string" && (LANGS as readonly string[]).includes(v);
/** "ar-EG" -> "ar", "fr-CA" -> "fr", "es-419" -> "es", anything else -> "en". */
export const toRouteLang = (v: string | null | undefined): RouteLang => { const id = toLocaleId(v); return isRouteLang(id) ? id : "en"; };
/** Languages the visitor may pick right now (flags applied), in switcher order. */
export const selectableLangs = (support: LocaleSupport = getLangSupport()): RouteLang[] => LANGS.filter((l) => support[l]?.selectable === true);

export interface Loc { pathname: string; search?: string; hash?: string }

/** `/ar/doctors/1` -> { lang: "ar", rest: "/doctors/1" }; `/ar` -> rest "/"; `/doctors/1` -> lang null. Case-insensitive prefix (`/FR/x` is `/fr/x`). The prefix is read syntactically: whether the language is ON is `resolveLang`'s question. */
export function splitLangPath(pathname: string): { lang: RouteLang | null; rest: string } {
  const m = /^\/(ar|en|fr|es)(\/.*)?$/i.exec(pathname);
  if (!m) return { lang: null, rest: pathname || "/" };
  return { lang: m[1]!.toLowerCase() as RouteLang, rest: m[2] || "/" };
}

/** `/ar/doctors/1?a=1` -> `/doctors/1?a=1`; `/ar` -> `/`; an unprefixed path is returned unchanged. Works on path + query + hash strings. */
export function stripLangPrefix(path: string): string {
  const m = /^\/(?:ar|en|fr|es)(?=\/|\?|#|$)(.*)$/i.exec(path);
  if (!m) return path;
  const rest = m[1] ?? "";
  return rest.startsWith("/") ? rest : `/${rest}`;
}

/** Paths that are never language-prefixed: the OIDC callback (a registered redirect URI), the API and anything with a file extension (assets, build-id.json). */
export function isLangExempt(pathname: string): boolean {
  if (/^\/auth\/callback\/?$/.test(pathname)) return true; // unprefixed only: that is the registered redirect URI
  if (/^\/api(\/|$)/.test(pathname)) return true;
  return /\.[a-z0-9]{1,8}$/i.test(pathname.split("/").pop() ?? "");
}

/** `/doctors/1?a=1#b` + ar -> `/ar/doctors/1?a=1#b`; `/` -> `/ar`. Already-prefixed input is re-prefixed (never double-prefixed). Query string and hash pass through. */
export function prefixPath(path: string, lang: RouteLang): string {
  const cut = path.search(/[?#]/);
  const pathname = cut === -1 ? path : path.slice(0, cut);
  const tail = cut === -1 ? "" : path.slice(cut);
  const { rest } = splitLangPath(pathname.startsWith("/") ? pathname : `/${pathname}`);
  return `${rest === "/" ? `/${lang}` : `/${lang}${rest}`}${tail}`;
}

/** The same page in another language, keeping the query string and hash. */
export function switchLangUrl(loc: Loc, lang: RouteLang): string {
  return `${prefixPath(loc.pathname, lang)}${loc.search ?? ""}${loc.hash ?? ""}`;
}

export interface ResolveOpts {
  /** Saved preference of the signed-in account. Pass it only for an authenticated session. */
  account?: string | null;
  /** navigator.languages (the browser / OS list, in preference order). */
  system?: readonly string[] | null;
  support?: LocaleSupport;
}

/** The language the visitor sees for THIS view. Never a reason to write a preference: see `explicitChoice`. */
export function resolveLang(pathname: string, stored: string | null | undefined, opts: ResolveOpts = {}): RouteLang {
  const { lang } = splitLangPath(pathname);
  const r = resolveLocale({ url: lang, account: opts.account ?? null, device: stored ?? null, system: opts.system ?? null, market: DEFAULT_LANG }, undefined, opts.support ?? getLangSupport());
  return isRouteLang(r.locale) ? r.locale : DEFAULT_LANG;
}

/** The ONLY path that may produce a value to store: the visitor picked a language in the switcher, Welcome or Account. */
export function explicitChoice(value: unknown, support: LocaleSupport = getLangSupport()): RouteLang | null {
  const c = explicitLocaleChoice(value, undefined, support);
  return c.ok && isRouteLang(c.locale) ? c.locale : null;
}

/**
 * Where a URL must go (client-side `replace`), or null when it is already right / exempt. An unprefixed URL -> `/{resolved}/...`. A /fr or /es URL while
 * that language is OFF -> the same page under the resolved language. A prefixed URL whose language is ON is shown as asked. Legacy `/:locale/:cc/...`
 * URLs are already prefixed and untouched.
 */
export function langRedirect(loc: Loc, stored: string | null | undefined, opts: ResolveOpts = {}): string | null {
  if (isLangExempt(loc.pathname)) return null;
  const prefixed = splitLangPath(loc.pathname).lang;
  const support = opts.support ?? getLangSupport();
  if (prefixed && support[prefixed]?.selectable === true) return null;
  return switchLangUrl(loc, resolveLang(loc.pathname, stored, opts));
}

// ---- storage (every access wrapped: private mode, blocked cookies and SSR must never throw) ----
export function readStoredLang(win: Pick<Window, "localStorage" | "document"> | undefined = typeof window === "undefined" ? undefined : window): RouteLang | null {
  if (!win) return null;
  try { const v = win.localStorage.getItem(LANG_STORAGE_KEY); if (isRouteLang(v)) return v; } catch { /* storage blocked */ }
  try { const m = new RegExp(`(?:^|;\\s*)${LANG_COOKIE}=(ar|en|fr|es)(?:;|$)`).exec(win.document.cookie); if (m) return m[1] as RouteLang; } catch { /* cookies blocked */ }
  return null;
}

/** Writes the device preference. Call ONLY from a deliberate choice (switcher, Welcome, Account). A language that came from a link never reaches here. */
export function storeLang(lang: RouteLang, win: Pick<Window, "localStorage" | "document" | "location"> | undefined = typeof window === "undefined" ? undefined : window): void {
  if (!win) return;
  try { win.localStorage.setItem(LANG_STORAGE_KEY, lang); } catch { /* storage blocked */ }
  try { win.document.cookie = `${LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax${win.location.protocol === "https:" ? "; Secure" : ""}`; } catch { /* cookies blocked */ }
}

/** The saved account preference of the signed-in user, remembered for this tab session once the profile has loaded (null when signed out). */
export function readAccountLang(win: Pick<Window, "sessionStorage"> | undefined = typeof window === "undefined" ? undefined : window): RouteLang | null {
  try { const v = win?.sessionStorage.getItem(ACCOUNT_LANG_KEY); return isRouteLang(v) ? v : null; } catch { return null; }
}
export function rememberAccountLang(lang: string | null | undefined, win: Pick<Window, "sessionStorage"> | undefined = typeof window === "undefined" ? undefined : window): void {
  try { if (isRouteLang(lang)) win?.sessionStorage.setItem(ACCOUNT_LANG_KEY, lang); else win?.sessionStorage.removeItem(ACCOUNT_LANG_KEY); } catch { /* storage blocked */ }
}

/**
 * The browser / OS language list, guarded for SSR and old browsers. Only French and Spanish are taken from it: an Egyptian visitor whose browser is set to
 * English keeps the Arabic market default exactly as before (the browser language was never consulted for ar or en), while a French or Spanish browser
 * can reach its own language once that language flag is ON (and is ignored while it is OFF, because support filters it).
 */
export function systemLanguages(win: Pick<Window, "navigator"> | undefined = typeof window === "undefined" ? undefined : window): readonly string[] {
  const n = win?.navigator;
  const all = n?.languages?.length ? n.languages : n?.language ? [n.language] : [];
  return all.filter((l) => /^(fr|es)(-|$)/i.test(l));
}

/** Options every resolver call in the app passes: the account preference and the browser list. */
export function resolveOptsNow(win: Window | undefined = typeof window === "undefined" ? undefined : window): ResolveOpts {
  return { account: readAccountLang(win), system: systemLanguages(win) };
}

/** The language for the very first render (i18n init): URL language, else account, else stored, else browser, else Arabic. */
export function initialLang(win: Window | undefined = typeof window === "undefined" ? undefined : window): RouteLang {
  return resolveLang(win?.location.pathname ?? "/", readStoredLang(win), resolveOptsNow(win));
}

/** True when this visit asks for fr or es (a /fr or /es link, or a stored fr or es choice), so the flags must be known before the first paint. */
export function visitWantsFrEs(win: Window | undefined = typeof window === "undefined" ? undefined : window): boolean {
  const u = splitLangPath(win?.location.pathname ?? "/").lang;
  const s = readStoredLang(win);
  const a = readAccountLang(win);
  return u === "fr" || u === "es" || s === "fr" || s === "es" || a === "fr" || a === "es";
}
