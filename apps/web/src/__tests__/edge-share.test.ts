import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FAMILIES, buildShareFiles, familyFile } from "../../scripts/share-families.mjs";
import { HOME_COPY } from "../../scripts/share-head.mjs";
import { infoShell, indexable, pageSlugs } from "../../scripts/info-shells.mjs";
import { edgeFor, loadEdgeHandler } from "../../edge/load-handler.mjs";
import { SHARE_META } from "@/i18n/shareMeta";

// Link-preview crawlers run no JavaScript: the language of a shared link must be in the HTML the edge serves, chosen from the URL alone.
const ORIGIN = "https://site.example";
const html = readFileSync("index.html", "utf8").replace(/__KX_SITE_URL__/g, ORIGIN);
const handler = loadEdgeHandler();
const files = buildShareFiles(html, ORIGIN);
const edge = (url: string) => edgeFor(handler, url);
const ARABIC = /[\u0600-\u06FF]/;
const tag = (h: string, re: RegExp) => re.exec(h)?.[1];

describe("edge function: language from the URL", () => {
  const cases: [string, string][] = [
    ["/ar", "/prerender/ar/home.html"],
    ["/en/", "/prerender/en/home.html"],
    ["/en/help", "/prerender/en/help.html"],
    ["/ar/privacy", "/prerender/ar/privacy.html"],
    ["/en/signin", "/prerender/en/signin.html"],
    ["/ar/welcome", "/prerender/ar/welcome.html"],
    ["/en/visit-status/abc123", "/prerender/en/share-visit.html"],
    ["/ar/review/tok", "/prerender/ar/share-review.html"],
    ["/ar/rate/doctor/9", "/prerender/ar/share-review.html"],
    ["/en/survey/tok", "/prerender/en/share-survey.html"],
    ["/en/wallet/shared/tok", "/prerender/en/share-shared.html"],
    ["/en/invite/CODE", "/prerender/en/share-invite.html"],
    ["/ar/eg/invite/CODE", "/prerender/ar/share-invite.html"],
    ["/ar/activate/tok", "/prerender/ar/share-activate.html"],
    ["/en/doctors/42", "/prerender/en/share-profile.html"],
    ["/ar/providers/lab/ref1", "/prerender/ar/share-profile.html"],
    ["/en/medical-travel/p/some-partner", "/prerender/en/share-partner.html"],
    ["/en/search", "/prerender/en/share-search.html"],
    ["/en/appointments/7", "/prerender/en/home.html"],
    ["/ar/anything/else", "/prerender/ar/home.html"],
    ["/doctors/42", "/index.html"],
    ["/visit-status/abc", "/index.html"],
    ["/", "/index.html"],
  ];
  it.each(cases)("%s -> %s", (url, uri) => { expect(edge(url).uri).toBe(uri); });
  it("leaves the API and files alone", () => {
    expect(edge("/api/v1/health").uri).toBe("/api/v1/health");
    expect(edge("/assets/app.js").uri).toBe("/assets/app.js");
    expect(edge("/en/og-image.png").uri).toBe("/en/og-image.png");
  });
  it("redirects ?lang=ar|en on an unprefixed link to the path-prefix convention, keeping the other parameters", () => {
    const r = edge("/visit-status/abc?lang=en&utm_source=wa");
    expect(r.statusCode).toBe(302);
    expect(r.headers!.location!.value).toBe("/en/visit-status/abc?utm_source=wa");
    expect(edge("/?lang=ar").headers!.location!.value).toBe("/ar");
    expect(edge("/doctors/9?lang=en").headers!.location!.value).toBe("/en/doctors/9");
  });
  it("ignores an unknown ?lang value (default stays as today) and lets a path prefix win over ?lang", () => {
    expect(edge("/doctors/9?lang=fr").uri).toBe("/index.html");
    expect(edge("/ar/help?lang=en").uri).toBe("/prerender/ar/help.html");
  });
  it("every file the function can point at is built", () => {
    const slugs = pageSlugs() as string[];
    const built = new Set([...Object.keys(files), ...slugs.flatMap((s) => ["ar", "en"].map((l) => `prerender/${l}/${s}.html`))]);
    for (const [url] of cases) { const u = edge(url).uri!; if (u.startsWith("/prerender/")) expect(built.has(u.slice(1)), u).toBe(true); }
  });
  it("the family regexes in the function equal share-families.mjs (one list, two runtimes)", () => {
    const src = readFileSync("edge/spa-rewrite.js", "utf8");
    const edgeFamilies = [...src.matchAll(/\["([a-z]+)", (\/.*\/)\]/g)].map((m) => [m[1], new RegExp(m[2]!.slice(1, -1)).source]);
    expect(edgeFamilies).toEqual(FAMILIES.map((f: { key: string; rest: string }) => [f.key, new RegExp(f.rest).source]));
  });
});

describe("share shells: every language shell carries complete, single, language-correct preview tags", () => {
  it("home copy equals src/i18n/shareMeta.ts", () => {
    for (const l of ["ar", "en"] as const) {
      expect(HOME_COPY[l].title).toBe(SHARE_META[l].title);
      expect(HOME_COPY[l].description).toBe(SHARE_META[l].description);
      expect(HOME_COPY[l].ogTitle).toBe(SHARE_META[l].ogTitle);
      expect(HOME_COPY[l].ogDescription).toBe(SHARE_META[l].ogDescription);
    }
  });
  it("produces a home, sign-in, welcome and one shell per family, in both languages", () => {
    expect(Object.keys(files).length).toBe(2 * (1 + FAMILIES.length));
    for (const l of ["ar", "en"]) for (const f of FAMILIES) expect(files[familyFile(l, f.key)]).toBeTruthy();
  });
  const all: [string, string][] = [...Object.entries(files), ...(pageSlugs() as string[]).flatMap((s) => ["ar", "en"].map((l) => [`prerender/${l}/${s}.html`, infoShell(html, { lang: l, slug: s, copy: JSON.parse(readFileSync(`src/info/content.${l}.json`, "utf8")).pages[s], origin: ORIGIN, index: indexable(s) })] as [string, string]))];
  it.each(all)("%s", (file, h) => {
    const lang = file.split("/")[1]!;
    const alt = lang === "ar" ? "en_US" : "ar_AR";
    expect(h).toContain(`<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"`);
    const title = tag(h, /<title>([^<]+)<\/title>/)!;
    const desc = tag(h, /<meta name="description" content="([^"]*)"/)!;
    expect(title.length).toBeGreaterThan(5); expect(title.length).toBeLessThanOrEqual(80);
    expect(desc.length).toBeGreaterThan(10); expect(desc.length).toBeLessThanOrEqual(file.endsWith("/home.html") ? 215 : 190); // the language home keeps its approved, longer sentence (shareMeta.ts)
    for (const [re, name] of [[/<meta property="og:title" content="([^"]*)"/, "og:title"], [/<meta property="og:description" content="([^"]*)"/, "og:desc"], [/<meta name="twitter:title" content="([^"]*)"/, "tw:title"], [/<meta name="twitter:description" content="([^"]*)"/, "tw:desc"]] as const) expect(tag(h, re), name).toBeTruthy();
    // language correctness: Arabic shells have Arabic words, English shells have none in the preview text
    const text = [title, desc, tag(h, /og:title" content="([^"]*)"/)!, tag(h, /og:description" content="([^"]*)"/)!, tag(h, /og:image:alt" content="([^"]*)"/)!].join(" ");
    if (lang === "ar") expect(ARABIC.test(text)).toBe(true); else expect(ARABIC.test(text), text).toBe(false);
    // single, matching locale tags, no duplicates
    expect(h.match(/<meta property="og:locale" /g)).toHaveLength(1);
    expect(h).toContain(`<meta property="og:locale" content="${lang === "ar" ? "ar_AR" : "en_US"}" />`);
    expect(h).toContain(`<meta property="og:locale:alternate" content="${alt}"`);
    expect(h.match(/<link rel="canonical"/g)).toHaveLength(1);
    for (const l of ["ar", "en", "x-default"]) expect(h).toMatch(new RegExp(`<link rel="alternate" hreflang="${l}" href="${ORIGIN.replace(/\./g, "\\.")}/`));
    for (const k of ["og:title", "og:description", "og:url", "og:image", "og:type"]) expect(h.match(new RegExp(`<meta property="${k}" `, "g")), k).toHaveLength(1);
    expect(h).toContain(`<meta name="twitter:card" content="summary_large_image" />`);
    expect(h).toContain(`<meta property="og:image" content="${ORIGIN}/og-image.png" />`);
    expect(h).not.toContain("__KX_SITE_URL__");
    if (lang === "en") expect(/<meta name="keywords" content="([^"]*)"/.exec(h)?.[1] ?? "").not.toMatch(ARABIC);
  });
  it("token and profile links never put a token in the preview: canonical is the language home, noindex", () => {
    for (const l of ["ar", "en"]) for (const f of FAMILIES) {
      const h = files[familyFile(l, f.key)]!;
      expect(h).toContain(`<link rel="canonical" href="${ORIGIN}/${l}" />`);
      expect(h).toContain(`<meta property="og:url" content="${ORIGIN}/${l}" />`);
      expect(h).toContain('<meta name="robots" content="noindex, nofollow" />');
    }
  });
  it("no medical, AI or superlative claim in any family copy", () => {
    const bad = /\b(cure|diagnos|treat|best|#1|AI\b|artificial|guarantee)|علاج|تشخيص|أفضل|ذكاء|نضمن/i;
    for (const f of FAMILIES) for (const l of ["ar", "en"] as const) expect(f[l].join(" "), f.key).not.toMatch(bad);
  });
});
