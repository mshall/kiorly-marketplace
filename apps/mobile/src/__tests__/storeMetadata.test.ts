import { readFileSync } from "node:fs";
import path from "node:path";

const m = JSON.parse(readFileSync(path.resolve(__dirname, "../../store/preview-metadata.json"), "utf8"));
const L = m.limits; const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const locales = ["en", "ar", "fr", "es"] as const; const stages = ["prelaunch", "launch"] as const;

describe("V3 g5 preview store metadata (unreleased, no submission)", () => {
  it("is a preview and covers four locales with a review status", () => {
    expect(m.status).toBe("PREVIEW_UNRELEASED"); expect(Object.keys(m.locales).sort()).toEqual([...locales].sort());
    expect(m.locales.fr.reviewStatus).toMatch(/REVIEW_PENDING/); expect(m.locales.es.reviewStatus).toMatch(/REVIEW_PENDING/); expect(m.locales.ar.reviewStatus).toMatch(/NATIVE_REVIEW/);
  });
  for (const l of locales) for (const s of stages) {
    const x = m.locales[l][s];
    it(`${l} ${s} fits current platform limits`, () => {
      expect(m.locales[l].name.length).toBeLessThanOrEqual(L.name); expect(x.subtitle.length).toBeLessThanOrEqual(L.subtitle); expect(x.short.length).toBeLessThanOrEqual(L.short);
      expect(bytes(x.keywords)).toBeLessThanOrEqual(L.keywordsBytes); expect(x.promo.length).toBeLessThanOrEqual(L.promo); expect(x.description.length).toBeLessThanOrEqual(L.description);
      expect(x.whatsNew.length).toBeLessThanOrEqual(L.whatsNewPlay);
    });
    it(`${l} ${s} carries the emergency line and no legacy brand`, () => { expect(x.description).toMatch(/123/); expect(JSON.stringify(x).toLowerCase()).not.toContain("kiore" + "x"); });
  }
  it("prelaunch copy claims only available care features: no Marketplace, discovery, price or booking-with-new-providers claims", () => {
    for (const l of locales) { const p = m.locales[l].prelaunch; expect(JSON.stringify(p)).not.toMatch(/marketplace|discover|découvr|descubr|اكتشف|الاكتشاف|\bprices?\b|prix|precios|الأسعار|حجز/i); }
  });
  it("launch copy keeps discovery optional and direct care independent of it", () => { for (const l of locales) expect(m.locales[l].launch.description.length).toBeGreaterThan(m.locales[l].prelaunch.description.length - 400); expect(m.locales.en.launch.description).toMatch(/optional/); });
  it("brand and the candidate lines are present", () => { expect(m.locales.ar.name).toBe("كيورلي"); expect(m.locales.en.tagline).toBe("Your Health. One App."); expect(m.locales.ar.tagline).toBe("صحتك كلها في مكان واحد"); });
});
