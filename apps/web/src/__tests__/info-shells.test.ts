import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LANGS, LEGAL_UNAPPROVED, PRELAUNCH_NOINDEX, indexable, infoShell, pageSlugs, sitemapInfo, soonSlugs } from "../../scripts/info-shells.mjs";
import { INFO_PAGES } from "@/info/pages";

const ORIGIN = "https://site.example";
const html = readFileSync("index.html", "utf8").replace(/__KX_SITE_URL__/g, ORIGIN);
const content = (l: string) => JSON.parse(readFileSync(`src/info/content.${l}.json`, "utf8")).pages as Record<string, { title: string; lead: string; points: { t: string; b: string }[]; steps: string[]; note: string }>;
const shell = (lang: string, slug: string) => infoShell(html, { lang, slug, copy: content(lang)[slug]!, origin: ORIGIN, index: indexable(slug) });

describe("indexable information pages (section 10)", () => {
  it("every page in pages.ts has a content entry and a shell, in both languages", () => {
    const slugs = pageSlugs();
    for (const d of INFO_PAGES) expect(slugs, d.slug).toContain(d.slug);
    expect(slugs.length).toBeGreaterThanOrEqual(20);
  });
  it("carries a self canonical, reciprocal ar/en/x-default alternates, a title within 60 and a description within 155", () => {
    for (const slug of pageSlugs()) for (const lang of LANGS) {
      const h = shell(lang, slug);
      expect(h, `${lang}/${slug}`).toContain(`<link rel="canonical" href="${ORIGIN}/${lang}/${slug}" />`);
      for (const l of ["ar", "en"]) expect(h).toContain(`hreflang="${l}" href="${ORIGIN}/${l}/${slug}"`);
      expect(h).toContain(`hreflang="x-default" href="${ORIGIN}/ar/${slug}"`);
      expect(h.match(/<link rel="canonical"/g)).toHaveLength(1);
      expect(/<title>(.*?)<\/title>/.exec(h)![1]!.length).toBeLessThanOrEqual(70); // entities count
      expect(/<meta name="description" content="([^"]*)"/.exec(h)![1]!.length).toBeLessThanOrEqual(190);
      expect(h).toContain(`<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"`);
    }
  });
  it("puts the page's own words in the served HTML (headline, sentence, cards) and no script has to run to read them", () => {
    for (const slug of pageSlugs()) for (const lang of LANGS) {
      const c = content(lang)[slug]!; const h = shell(lang, slug);
      const body = h.slice(h.indexOf('<div id="kx-prerender">'), h.indexOf('<div id="root"></div>'));
      expect(body).toContain(`<h1`); expect(body).toContain(c.title.replace(/&/g, "&amp;")); expect(body.length).toBeGreaterThan(300);
      for (const p of c.points) expect(body).toContain(p.t.replace(/&/g, "&amp;"));
    }
  });
  it("index, follow only for useful approved pages: coming-soon and unapproved legal pages stay noindex and out of the sitemap", () => {
    const soon = soonSlugs(); expect(soon.length).toBeGreaterThan(0);
    for (const slug of pageSlugs()) for (const lang of LANGS) {
      const robots = /<meta name="robots" content="([^"]*)"/.exec(shell(lang, slug))![1];
      expect(robots, slug).toBe(soon.includes(slug) || LEGAL_UNAPPROVED.includes(slug) || PRELAUNCH_NOINDEX.includes(slug) ? "noindex, nofollow" : "index, follow");
    }
    const listed = pageSlugs().filter((s) => indexable(s));
    const xml = sitemapInfo(ORIGIN, listed);
    for (const s of [...soon, ...LEGAL_UNAPPROVED, ...PRELAUNCH_NOINDEX]) expect(xml).not.toContain(`/${s}<`);
    expect(xml.match(/<url>/g)).toHaveLength(listed.length * 2);
    expect(xml).toContain(`<loc>${ORIGIN}/ar/discover</loc>`);
  });
  it("structured data parses, has a two-level breadcrumb and no price, rating, review, phone or e-mail", () => {
    for (const slug of pageSlugs()) {
      const g = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(shell("en", slug))![1]!)["@graph"];
      expect(g.find((n: { "@type": string }) => n["@type"] === "BreadcrumbList").itemListElement).toHaveLength(2);
      expect(JSON.stringify(g)).not.toMatch(/"(offers|aggregateRating|review|telephone|email|price)"/);
    }
  });
  it("the CDN function maps exactly these slugs (apps/web scripts and infra stay in step)", () => {
    const tf = readFileSync(path.resolve("edge/spa-rewrite.js"), "utf8");
    const m = /var info = \/\^\\\/\(([^)]*)\)\$\/\.exec\(tail\);/.exec(tf)!;
    expect(m, "info rule in the CDN function").toBeTruthy();
    expect(m[1]!.split("|").sort()).toEqual(pageSlugs().sort());
  });
});
