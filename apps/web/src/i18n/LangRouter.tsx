import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPath, Router, useLocation, type NavigationType, type To } from "react-router-dom";
import i18n from "@/i18n";
import { useFlags, useMe } from "@/api/hooks";
import { useAuth } from "@/auth/AuthProvider";
import { applyLangHead } from "./langHead";
import {
  explicitChoice, isLangExempt, langRedirect, prefixPath, readStoredLang, rememberAccountLang, resolveLang, resolveOptsNow, splitLangPath, storeLang, switchLangUrl, toRouteLang, type RouteLang,
} from "./langRoute";
import { getLangSupport, setLangSupport, subscribeLangSupport, supportFromEffectiveFlags } from "./support";

export const LANG_SYNC_EVENT = "kx-lang-sync";

/**
 * Runs BEFORE the first render (main.tsx). A URL language is VIEW-ONLY and is never stored: an unprefixed URL is replaced (not pushed, so Back never loops)
 * by the same URL under the resolved language (account, device, browser, else Arabic), and a /fr or /es URL while that language is OFF is replaced the same
 * way. /auth/callback is left alone (registered redirect URI).
 */
export function bootstrapLangUrl(win: Window = window): void {
  const { pathname, search, hash } = win.location;
  const to = langRedirect({ pathname, search, hash }, readStoredLang(win), resolveOptsNow(win));
  if (to) win.history.replaceState(win.history.state, "", to);
}

/** After a flow that ran on an unprefixed URL (the OIDC callback) hands over to the app: replace the URL by its prefixed twin and re-point the router. */
export function enterLangApp(path: string): void {
  window.history.replaceState(window.history.state, "", prefixPath(path, resolveLang(window.location.pathname, readStoredLang(), resolveOptsNow())));
  window.dispatchEvent(new Event(LANG_SYNC_EVENT));
}

/** Absolute URL of an in-app path in the CURRENT language (payment return URLs, copied links). */
export function appUrl(path: string): string {
  return `${window.location.origin}${prefixPath(path, resolveLang(window.location.pathname, readStoredLang(), resolveOptsNow()))}`;
}

/** The router-relative path (no language prefix) of the current location: what is safe to store as a post-login return target. */
export function appPathNow(): string {
  const { pathname, search } = window.location;
  return `${splitLangPath(pathname).rest}${search}`;
}

/**
 * A DELIBERATE language choice (switcher, Welcome, Account, the held-content notice). The only function that writes the device preference. A value that is
 * not selectable (flag OFF, unknown tag) is refused and nothing changes. The URL follows through the `languageChanged` handler of `LangBrowserRouter`.
 */
export async function chooseLanguage(value: unknown, win: Window = window): Promise<RouteLang | null> {
  const lang = explicitChoice(value);
  if (!lang) return null;
  storeLang(lang, win);
  await i18n.changeLanguage(lang);
  return lang;
}

interface Loc { pathname: string; search: string; hash: string; state: unknown; key: string }
const readLoc = (): Loc => {
  const { pathname, search, hash } = window.location;
  const hs = window.history.state as { usr?: unknown; key?: string } | null;
  return { pathname, search, hash, state: hs?.usr ?? null, key: hs?.key ?? "default" };
};
const newKey = () => Math.random().toString(36).slice(2, 10);
const hrefOf = (to: To) => (typeof to === "string" ? to : createPath(to));

/** Keeps canonical, og:url, og:locale, hreflang and html lang/dir in step with every client-side navigation. */
function HeadSync({ lang }: { lang: RouteLang }) {
  const { pathname } = useLocation(); // router-relative; the head helper only needs the page, the prefix is added per language
  useEffect(() => { applyLangHead(lang, { pathname: prefixPath(pathname, lang) }, document, getLangSupport()); }, [lang, pathname]);
  return null;
}

/** Feeds the effective flags into the language support map: `platform.i18n_fr` / `platform.i18n_es` ON makes fr / es selectable. Must sit under QueryClientProvider. */
export function LangSupportSync(): null {
  const { data } = useFlags();
  const { status } = useAuth();
  const me = useMe(status === "signedIn");
  useEffect(() => {
    if (!data?.flags) return;
    setLangSupport(supportFromEffectiveFlags(data.flags as Record<string, { enabled?: boolean }>));
    window.dispatchEvent(new Event(LANG_SYNC_EVENT)); // a /fr link that arrived before the flags were known is re-checked
  }, [data]);
  // The saved account preference (ar or en: the API stores no other value yet) ranks above the device preference, so it is remembered for this tab session
  // once the profile loads, but only while no deliberate device choice exists: a person who picked French here is not sent back to English by a stored value.
  useEffect(() => {
    if (status === "signedIn" && me.data) { if (readStoredLang() === null) rememberAccountLang(me.data.locale); }
    else if (status === "signedOut") rememberAccountLang(null);
  }, [status, me.data]);
  return null;
}

/**
 * Router whose basename is the language segment, so every <Link>, navigate() and NavLink in the app keeps the prefix with no per-call change.
 * It is NOT remounted when the language changes: the location is held here, the language switch only rewrites the URL prefix (query string, hash and
 * history state kept), so the route, filters, scroll position and any unsaved draft stay exactly as they were and no request is replayed.
 */
export function LangBrowserRouter({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState<Loc>(readLoc);
  const [navType, setNavType] = useState<NavigationType>("POP" as NavigationType);
  const [, bump] = useState(0);

  useEffect(() => {
    const sync = () => {
      const { pathname, search, hash } = window.location;
      // a /fr or /es URL whose language is OFF is replaced by the resolved language (same page); everything else is shown as asked
      const to = langRedirect({ pathname, search, hash }, readStoredLang(), resolveOptsNow());
      if (to) window.history.replaceState(window.history.state, "", to);
      const urlLang = splitLangPath(window.location.pathname).lang;
      if (urlLang && getLangSupport()[urlLang]?.selectable === true && toRouteLang(i18n.language) !== urlLang) void i18n.changeLanguage(urlLang); // view-only: nothing is stored
      setLoc(readLoc());
    };
    const onLang = (l: string) => {
      const lang = toRouteLang(l);
      const { pathname, search, hash } = window.location;
      const urlLang = splitLangPath(pathname).lang;
      if (urlLang && urlLang !== lang) window.history.pushState(window.history.state, "", switchLangUrl({ pathname, search, hash }, lang));
      setLoc(readLoc());
      bump((n) => n + 1);
    };
    const onPop = () => { setNavType("POP" as NavigationType); sync(); };
    window.addEventListener("popstate", onPop);
    window.addEventListener(LANG_SYNC_EVENT, sync);
    const off = subscribeLangSupport(sync);
    i18n.on("languageChanged", onLang);
    sync();
    return () => { window.removeEventListener("popstate", onPop); window.removeEventListener(LANG_SYNC_EVENT, sync); off(); i18n.off("languageChanged", onLang); };
  }, []);

  const navigator = useMemo(() => ({
    createHref: hrefOf,
    go: (n: number) => window.history.go(n),
    push: (to: To, state?: unknown) => { window.history.pushState({ usr: state ?? null, key: newKey(), idx: (window.history.state?.idx ?? 0) + 1 }, "", hrefOf(to)); setNavType("PUSH" as NavigationType); setLoc(readLoc()); },
    replace: (to: To, state?: unknown) => { window.history.replaceState({ usr: state ?? null, key: newKey(), idx: window.history.state?.idx ?? 0 }, "", hrefOf(to)); setNavType("REPLACE" as NavigationType); setLoc(readLoc()); },
  }), []);

  const exempt = isLangExempt(loc.pathname);
  const urlLang = splitLangPath(loc.pathname).lang;
  const lang: RouteLang = urlLang && getLangSupport()[urlLang]?.selectable === true ? urlLang : resolveLang(loc.pathname, readStoredLang(), resolveOptsNow());
  return (
    <Router basename={exempt ? "/" : `/${lang}`} location={loc} navigationType={navType} navigator={navigator}>
      <HeadSync lang={lang} />
      {children}
    </Router>
  );
}
