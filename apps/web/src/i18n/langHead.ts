import type { LocaleSupport } from "@kiorly/contracts/i18n";
import { LANGS, splitLangPath, type RouteLang } from "./langRoute";
import { getLangSupport } from "./support";
import { shareMetaFor } from "./shareMeta";

const OG_LOCALE: Record<RouteLang, string> = { ar: "ar_AR", en: "en_US", fr: "fr_FR", es: "es_ES" };

function meta(doc: Document, attr: "property" | "name", key: string, content: string, multi = false): void {
  const sel = `meta[${attr}="${key}"]${multi ? `[data-kx-alt="${content}"]` : ""}`;
  let el = doc.head.querySelector<HTMLMetaElement>(sel);
  if (!el) {
    el = doc.createElement("meta");
    el.setAttribute(attr, key);
    if (multi) el.setAttribute("data-kx-alt", content);
    doc.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

/** Site origin for absolute share URLs: the build-time origin already baked into index.html (__KX_SITE_URL__ -> VITE_SITE_URL), else the current origin. */
export function siteOrigin(doc: Document): string {
  try {
    const c = doc.head.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content;
    if (c) return new URL(c).origin;
  } catch {
    /* fall through */
  }
  return doc.location?.origin ?? "";
}

/** html lang/dir, canonical, og/twitter share tags and hreflang for the CURRENT language and page. The SPA shell is noindex; these keep shares and tools honest. */
export function applyLangHead(lang: RouteLang, loc: { pathname: string }, doc: Document = document, support: LocaleSupport = getLangSupport()): void {
  const origin = siteOrigin(doc);
  const rest = splitLangPath(loc.pathname).rest;
  const url = (l: RouteLang) => `${origin}/${l}${rest === "/" ? "" : rest}`;
  doc.documentElement.lang = lang;
  doc.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  let canon = doc.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canon) {
    canon = doc.createElement("link");
    canon.rel = "canonical";
    doc.head.appendChild(canon);
  }
  canon.href = url(lang);
  meta(doc, "property", "og:url", url(lang));
  meta(doc, "property", "og:locale", OG_LOCALE[lang]);
  // Landing home: keep Open Graph / Twitter / description in the active language (WhatsApp + in-app scrapers).
  if (rest === "/") {
    const share = shareMetaFor(lang);
    meta(doc, "name", "description", share.description);
    meta(doc, "name", "keywords", share.keywords);
    meta(doc, "property", "og:title", share.ogTitle);
    meta(doc, "property", "og:description", share.ogDescription);
    meta(doc, "property", "og:image:alt", share.imageAlt);
    meta(doc, "name", "twitter:title", share.ogTitle);
    meta(doc, "name", "twitter:description", share.ogDescription);
  }
  // every language that is on (ar and en always; fr and es only while their flags are ON): og:locale:alternate and hreflang, so a tool never points at a page that is not offered
  const on = LANGS.filter((l) => l === "ar" || l === "en" || support[l]?.selectable === true);
  doc.head.querySelectorAll('meta[property="og:locale:alternate"]').forEach((n) => n.remove());
  for (const l of on) if (l !== lang) meta(doc, "property", "og:locale:alternate", OG_LOCALE[l], true);
  doc.head.querySelectorAll('link[rel="alternate"][hreflang]').forEach((n) => n.remove());
  for (const [hl, l] of [...on.map((l) => [l, l] as const), ["x-default", "ar"] as const]) {
    const a = doc.createElement("link");
    a.rel = "alternate";
    a.hreflang = hl;
    a.href = url(l);
    doc.head.appendChild(a);
  }
}
