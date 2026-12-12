import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { INFO_PAGES } from "../info/pages";
import { INFO_SPA_ROUTES } from "../public/routes";

const SRC = resolve(__dirname, "..");
const json = (p: string) => JSON.parse(readFileSync(resolve(SRC, p), "utf8")) as Record<string, unknown>;
const strings = (o: unknown, path = ""): [string, string][] => (typeof o === "string" ? [[path, o]] : o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => strings(v, `${path}.${k}`)) : []);
const arFiles = [...readdirSync(resolve(SRC, "i18n")).filter((f) => f.endsWith(".ar.json")).map((f) => `i18n/${f}`), "i18n/locales/ar.json", "info/content.ar.json", "../../mobile/src/i18n/locales/ar.json"];

describe("depth master slice B: wording table and glossary (Arabic)", () => {
  it("none of the founder's rejected phrases is left in any public Arabic file", () => {
    const rejected = ["هذه الأرقام مخترعة", "بلا مطاردة", "يجب أن يشعر حجز الرعاية بالهدوء", "حتى 1 من الأطباء", "حتى 2 من المساعدين", "كيورلي غير متاحة في أي سوق بعد", "قيد الإعداد", "لكل عيادة / شهريا"];
    const hits = arFiles.flatMap((f) => strings(json(f)).filter(([, v]) => rejected.some((r) => v.includes(r))).map(([p, v]) => `${f}${p}: ${v.slice(0, 50)}`));
    expect(hits).toEqual([]);
  });
  it("the approved replacements are in place", () => {
    const lp = JSON.stringify(json("i18n/lp.ar.json"));
    expect(lp).toContain("احجز موعدك بسهولة واعرف التفاصيل مسبقًا");
    expect(lp).toContain("احجز في خطوات بسيطة");
    expect(lp).toContain("بيانات توضيحية لعرض التجربة");
    expect(JSON.stringify(json("i18n/locales/ar.json"))).toContain("كن أول من يعرف عند إطلاق كيورلي في منطقتك");
  });
  it("glossary: the sign-in account is حساب كيورلي and the health passport is جوازك الصحي, never باسبورت or جواز الصحة", () => {
    const bad = arFiles.flatMap((f) => strings(json(f)).filter(([, v]) => /باسبورت|جواز الصحة|جواز السفر الصحي/.test(v)).map(([p]) => `${f}${p}`));
    expect(bad).toEqual([]);
    expect(JSON.stringify(json("i18n/passport.ar.json"))).toContain("جوازك الصحي");
    expect(JSON.stringify(json("i18n/locales/ar.json"))).toContain("المتابعة بحساب كيورلي");
    expect((json("i18n/locales/ar.json").nav as Record<string, string>).records).toBe("سجلك الطبي");
  });
  it("no editorial wording in public English either", () => {
    for (const f of ["i18n/lp.en.json", "info/content.en.json", "i18n/referral.en.json"]) {
      expect(strings(json(f)).filter(([, v]) => /invented to show|being finalised|published at launch, after legal review/i.test(v)), f).toEqual([]);
    }
  });
});

describe("depth master slice B: trust pages (T15)", () => {
  const trust = INFO_PAGES.filter((p) => p.trust);
  it("privacy, terms, support, complaints, refunds, data access and status exist as routes with content in both languages", () => {
    expect(trust.map((p) => p.slug)).toEqual(["privacy", "terms", "support", "complaints", "refunds", "data-access", "status", "trust"]);
    for (const l of ["ar", "en"]) {
      const pages = (json(`info/content.${l}.json`).pages ?? {}) as Record<string, { title: string; lead: string; points: unknown[]; note: string }>;
      for (const p of trust) { expect(pages[p.slug], `${l}/${p.slug}`).toBeTruthy(); expect(pages[p.slug]!.points.length).toBeGreaterThanOrEqual(3); expect(INFO_SPA_ROUTES as readonly string[]).toContain(`/${p.slug}`); }
    }
  });
  it("says what is not published and fakes no legal approval, number, certification or endorsement", () => {
    for (const l of ["ar", "en"]) {
      const pages = (json(`info/content.${l}.json`).pages ?? {}) as Record<string, { lead: string; points: { t: string; b: string }[]; note: string }>;
      for (const p of trust) {
        const text = [pages[p.slug]!.lead, pages[p.slug]!.note, ...pages[p.slug]!.points.flatMap((x) => [x.t, x.b])].join(" ");
        expect(text, `${l}/${p.slug}`).not.toMatch(/ISO|SOC ?2|HIPAA|GDPR|certified|معتمد من|مرخص من|\d+\s?%|[0-9٠-٩]+\s?(hours|ساعة|دقيقة|minutes|أيام|days)/i);
      }
      for (const s of ["privacy", "terms", "refunds"]) expect(pages[s]!.note).toMatch(l === "ar" ? /لم (يُ|تُ)نشر بعد/ : /not published yet/);
    }
  });
  it("the footer no longer carries the editorial legal sentence and links every trust page", () => {
    const layout = readFileSync(resolve(SRC, "components/AppLayout.tsx"), "utf8");
    expect(layout).not.toContain("lp.footer.terms");
    for (const p of trust) expect(layout).toContain(`"${p.slug}"`);
    for (const l of ["ar", "en"]) { const pages = ((json(`i18n/lp.${l}.json`).footer as Record<string, unknown>).pages ?? {}) as Record<string, string>; for (const p of trust) expect(pages[p.slug], `${l}/${p.slug}`).toBeTruthy(); }
  });
});

describe("depth master slice B: first render shows the essential content (no fade from zero opacity)", () => {
  const css = readFileSync(resolve(SRC, "styles/index.css"), "utf8");
  it("entrance keyframes and the scroll reveal only move content, never hide it", () => {
    for (const k of ["kx-rise", "kx-page-in", "kx-sheet-up"]) { const m = new RegExp(`@keyframes ${k} \\{([^\\n]*)\\}\\s*\\n`).exec(css); expect(m, k).toBeTruthy(); expect(m![1], k).not.toMatch(/opacity/); }
    const reveal = /\.kx-reveal \{([^}]*)\}/.exec(css)![1]!;
    expect(reveal).not.toMatch(/opacity/);
  });
  it("the vendored card kit's fade-in entrance is replaced by a lift", () => {
    expect(css).toMatch(/\.kc-enter \.kc-list > \* \{ animation-name: kx-lift !important; \}/);
    expect(css).toMatch(/\.kc-enter \.kc-chip \{ animation: none !important; \}/);
  });
});
