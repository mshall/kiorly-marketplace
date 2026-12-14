// Indexable static shells for the public patient information pages (Depth Master section 10).
//
// The SPA shell (dist/index.html) is `noindex` and empty until ~250 KB of script runs, so the 30 information pages (/ar/discover, /en/help, ...)
// were invisible to search engines even though their words are static JSON. This script runs after boot-snapshot and writes one file per page and
// language to dist/prerender/<lang>/<slug>.html: the same document with an indexable head (robots, canonical, ar/en/x-default alternates, title,
// description, Open Graph, WebPage + BreadcrumbList JSON-LD) and the page's own headline, sentence, cards, steps and note as server-written markup
// inside #kx-prerender, which main.tsx already swaps out for the live app. The CDN maps the exact paths (cdn-edge spa_rewrite) and `vite preview`
// does the same (vite.config.ts). It also writes dist/sitemap-info.xml (listed by robots.txt).
//
// NOT indexed (robots noindex, no sitemap entry): pages marked `soon` in pages.ts (nothing to use yet) and the legal pages whose text is not yet
// approved (privacy, terms, refunds, complaints, data-access). Nothing here is a claim: every word comes from content.{ar,en}.json.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(path.join(web, p), "utf8"));
export const LEGAL_UNAPPROVED = ["privacy", "terms", "refunds", "complaints", "data-access"];
export const LANGS = ["ar", "en"];
const BRAND = { ar: "كيورلي", en: "Kiorly" };
const HOME = { ar: "الرئيسية", en: "Home" };

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const clamp = (s, n) => { const v = s.replace(/\s+/g, " ").trim(); return v.length <= n ? v : `${v.slice(0, n - 1).replace(/[\s,;:.\-–—،]+$/, "")}…`; };
export const titleOf = (page, lang) => { const suffix = ` | ${BRAND[lang]}`; return page.length + suffix.length <= 60 ? `${page}${suffix}` : clamp(page, 60); };

/** Slugs of pages marked `soon: true` in src/info/pages.ts (that file imports icons, so it is read as text). */
export function soonSlugs() {
  const src = readFileSync(path.join(web, "src/info/pages.ts"), "utf8");
  return [...src.matchAll(/\{\s*slug:\s*"([a-z-]+)"[^}]*?\bsoon:\s*true/g)].map((m) => m[1]);
}
export const pageSlugs = () => Object.keys(json("src/info/content.en.json").pages);
export const indexable = (slug, soon = soonSlugs()) => !soon.includes(slug) && !LEGAL_UNAPPROVED.includes(slug);

function markup(copy) {
  const cards = (copy.points ?? []).map((c) => `<li class="kx-lp-glass space-y-2 p-5"><h2 class="text-lg font-semibold tracking-tight">${esc(c.t)}</h2><p class="text-sm leading-relaxed text-muted-foreground">${esc(c.b)}</p></li>`).join("");
  const steps = (copy.steps ?? []).length ? `<ol class="mx-auto mt-10 max-w-5xl list-decimal space-y-2 ps-6 text-base">${copy.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : "";
  const note = copy.note ? `<p class="mx-auto mt-8 max-w-5xl text-sm text-muted-foreground">${esc(copy.note)}</p>` : "";
  return `<div id="kx-prerender"><main class="kx-page container py-8"><header class="kx-lp mx-auto max-w-5xl space-y-5"><div class="h-14"></div><h1 class="kx-lp-display max-w-3xl text-balance text-3xl sm:text-5xl">${esc(copy.title)}</h1><p class="max-w-3xl text-lg leading-relaxed text-muted-foreground sm:text-xl">${esc(copy.lead)}</p></header>${cards ? `<ul class="kx-lp mx-auto mt-14 grid max-w-5xl gap-4 sm:grid-cols-2 lg:grid-cols-3">${cards}</ul>` : ""}${steps}${note}</main></div>`;
}

/** Pure: the indexable shell for one page. `html` is dist/index.html (after the boot snapshot). */
export function infoShell(html, { lang, slug, copy, origin, index }) {
  const url = (l) => `${origin}/${l}/${slug}`;
  const title = titleOf(copy.title, lang);
  const description = clamp(copy.lead, 155);
  const ld = JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", name: copy.title, description, url: url(lang), inLanguage: lang, isPartOf: { "@type": "WebSite", name: "Kiorly", url: `${origin}/${lang}` } },
      { "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: HOME[lang], item: `${origin}/${lang}` }, { "@type": "ListItem", position: 2, name: copy.title, item: url(lang) }] },
    ],
  }).replace(/</g, "\\u003c");
  const head = [
    `<link rel="canonical" href="${url(lang)}" />`,
    ...[...LANGS, "x-default"].map((l) => `<link rel="alternate" hreflang="${l}" href="${url(l === "x-default" ? "ar" : l)}" />`),
    `<meta property="og:locale" content="${lang === "ar" ? "ar_AR" : "en_US"}" />`,
    `<script type="application/ld+json">${ld}</script>`,
  ].join("\n    ");
  let out = html;
  out = out.replace(/<html\b[^>]*>/, `<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}" class="kx-from-prerender">`);
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  out = out.replace(/<meta name="robots"[^>]*>/, `<meta name="robots" content="${index ? "index, follow" : "noindex, nofollow"}" />`);
  out = out.replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(description)}" />`);
  for (const [attr, key, val] of [["property", "og:title", title], ["property", "og:description", description], ["property", "og:url", url(lang)], ["name", "twitter:title", title], ["name", "twitter:description", description]]) {
    out = out.replace(new RegExp(`<meta ${attr}="${key}"[^>]*>`), `<meta ${attr}="${key}" content="${esc(val)}" />`);
  }
  out = out.replace(/<link rel="canonical"[^>]*>/g, "").replace(/<link rel="alternate" hreflang[^>]*>/g, "").replace("</head>", () => `    ${head}\n  </head>`);
  if (!out.includes('<div id="root"></div>')) throw new Error("no empty #root");
  return out.replace('<div id="root"></div>', () => `${markup(copy)}<div id="root"></div>`);
}

export function sitemapInfo(origin, slugs) {
  const alt = (slug) => [...LANGS, "x-default"].map((l) => `<xhtml:link rel="alternate" hreflang="${l}" href="${origin}/${l === "x-default" ? "ar" : l}/${slug}"/>`).join("");
  const urls = slugs.flatMap((s) => LANGS.map((l) => `<url><loc>${origin}/${l}/${s}</loc>${alt(s)}</url>`)).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = path.join(web, "dist");
  const indexPath = path.join(dist, "index.html");
  if (!existsSync(indexPath)) { console.warn("[info-shells] skipped: dist/index.html missing"); process.exit(0); }
  const html = readFileSync(indexPath, "utf8");
  const origin = (/<meta property="og:url" content="(https?:\/\/[^"/]+)/.exec(html)?.[1] ?? "").replace(/\/+$/, "");
  if (!origin) { console.warn("[info-shells] skipped: the build has no site origin (set VITE_SITE_URL)"); process.exit(0); }
  const soon = soonSlugs();
  const listed = [];
  for (const slug of pageSlugs()) {
    const index = indexable(slug, soon);
    if (index) listed.push(slug);
    for (const lang of LANGS) {
      const copy = json(`src/info/content.${lang}.json`).pages[slug];
      mkdirSync(path.join(dist, "prerender", lang), { recursive: true });
      writeFileSync(path.join(dist, "prerender", lang, `${slug}.html`), infoShell(html, { lang, slug, copy, origin, index }));
    }
  }
  writeFileSync(path.join(dist, "sitemap-info.xml"), sitemapInfo(origin, listed));
  console.log(`[info-shells] ${pageSlugs().length} pages x 2 languages, ${listed.length} listed in sitemap-info.xml`);
}
