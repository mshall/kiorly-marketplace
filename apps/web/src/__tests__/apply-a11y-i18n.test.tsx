import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import axe from "axe-core";
import i18n from "@/i18n";
import { renderApp } from "@/test/utils";
import { ApplicationWorkspace } from "@/features/provider-application/ApplyPage";
import type { Draft } from "@/features/provider-application/api";
import applyAr from "@/i18n/apply.ar.json";
import applyEn from "@/i18n/apply.en.json";
import applyFr from "@/i18n/apply.fr.json";
import applyEs from "@/i18n/apply.es.json";

// W345: applicant portal readiness in the four platform languages: no raw keys, direction, accessibility (axe, WCAG 2.2 AA tags), keyboard reachability.
// jsdom has no layout, so the rules that need it (colour contrast, target size) stay in the browser run; everything structural runs here.
// OB-14 applicant portal (mocked API): setup, pack questions with autosave and field errors, scanned uploads, review gating, correction loop, assisted mode.
const Q = (key: string, section: "ORGANISATION" | "CREDENTIALS", o: Partial<Draft["plan"]["questions"][number]> = {}) => ({ key, section, type: "text" as const, required: true, label: key, forDocuments: [], ...o });
const base = (o: Partial<Draft> = {}): Draft => ({
  draftId: "pad_1", version: 3, role: "OWNER", setup: { market: "EG", providerType: "PROFESSIONAL", organizationType: "INDEPENDENT_PROFESSIONAL", verticals: ["NURSE"], mode: "B" }, answers: {},
  plan: { questions: [Q("practice_name_ar", "ORGANISATION"), Q("governorate", "ORGANISATION", { type: "select", options: ["CAIRO", "GIZA"] }), Q("professional_licence_expiry", "CREDENTIALS", { type: "date", future: true })], documents: ["national_id", "professional_licence"], policyVersion: "EG@1.1.0" },
  application: { applicationId: "pap_1", status: "DRAFT", verificationMode: "FIXTURE", createdAt: "2026-12-04T10:00:00Z", updatedAt: "2026-12-04T10:00:00Z", expiresAt: "2027-03-04T10:00:00Z" },
  editable: true,
  documents: [{ key: "national_id", kind: "NATIONAL_ID", required: true, evidenceOnly: false, state: "MISSING", canUpload: true, file: null }, { key: "professional_licence", kind: "PROFESSIONAL_LICENCE", required: true, evidenceOnly: false, state: "MISSING", canUpload: true, file: null }],
  credentials: [{ key: "nursing_syndicate", state: "WAITING", dependsOn: ["professional_licence"] }],
  progress: { steps: ["ACCOUNT", "SETUP", "ORGANISATION", "CREDENTIALS", "DOCUMENTS", "REVIEW"].map((k, i) => ({ key: k as never, done: i < 2 })), remaining: ["ORGANISATION", "CREDENTIALS", "DOCUMENTS", "REVIEW"], percent: 30, next: "ORGANISATION" },
  needsFromYou: [], correctionReason: null, rejection: null, timeline: [{ at: "2026-12-04T10:00:00Z", status: "DRAFT" }], assistants: [], maxDocumentBytes: 5 * 1024 * 1024, ...o,
});

const LANGS = ["ar", "en", "fr", "es"] as const;
const flat = (o: unknown, p = ""): Record<string, string> => Object.entries(o as Record<string, unknown>).reduce((a, [k, v]) => ({ ...a, ...(v && typeof v === "object" ? flat(v, `${p}${k}.`) : { [`${p}${k}`]: String(v) }) }), {});
const slots = (s: string) => (s.match(/\{\{\s*\w+\s*\}\}/g) ?? []).map((x) => x.replace(/\s/g, "")).sort().join(",");

describe("applicant portal: four languages, accessibility, keyboard (W345)", () => {
  it("every language has exactly the English keys, none empty, with the same interpolation slots (no silent untranslated fallback)", () => {
    const en = flat(applyEn);
    for (const [lang, bundle] of [["ar", applyAr], ["fr", applyFr], ["es", applyEs]] as const) {
      const b = flat(bundle);
      // Other languages have more CLDR plural forms than English (zero, two, few, many): extra plural suffixes are allowed there, nothing else
      const extra = (k: string) => /_(zero|two|few|many)$/.test(k);
      expect(Object.keys(b).filter((k) => !extra(k)).sort(), lang).toEqual(Object.keys(en).sort());
      for (const [k, v] of Object.entries(b)) { expect(v.trim(), `${lang}:${k} is empty`).not.toBe(""); if (!extra(k) && !/_(one|zero|two)$/.test(k)) expect(slots(v), `${lang}:${k} slots`).toBe(slots(en[k]!)); }
    }
    // a translation that is the English text word for word is a missing translation (short labels and proper names excepted)
    for (const lang of ["ar", "fr", "es"] as const) {
      const b = flat(lang === "ar" ? applyAr : lang === "fr" ? applyFr : applyEs);
      const same = Object.keys(en).filter((k) => en[k]!.length > 24 && b[k] === en[k]);
      expect(same, `${lang} keys still in English`).toEqual([]);
    }
  });

  for (const lang of LANGS) {
    it(`${lang}: no raw key on screen, correct direction, no axe violations (WCAG 2.0/2.1/2.2 A and AA), every control has a name and is reachable by keyboard`, async () => {
      renderApp(<ApplicationWorkspace d={base()} />, { lang: lang as never });
      await waitFor(() => expect(i18n.language).toBe(lang));
      await screen.findByTestId("apply-progress");
      expect(document.body.textContent ?? "", "a missing key shows its path").not.toMatch(/\bapply\.[a-z][A-Za-z_]*\.[A-Za-z_.]+/);
      expect(document.documentElement.dir).toBe(lang === "ar" ? "rtl" : "ltr");
      expect(document.documentElement.lang).toBe(lang);
      const r = await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, region: { enabled: false } } });
      expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
      const controls = Array.from(document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role=radio], [role=button]")).filter((e) => !e.hasAttribute("disabled") && e.getAttribute("aria-hidden") !== "true");
      expect(controls.length).toBeGreaterThan(3);
      for (const e of controls) {
        expect(e.tabIndex, `${e.outerHTML.slice(0, 80)} is not keyboard reachable`).toBeGreaterThanOrEqual(0);
        expect(e.tabIndex, "positive tabindex breaks the natural order").toBe(e.tabIndex > 0 ? 0 : e.tabIndex);
        expect((e.getAttribute("aria-label") || (e as HTMLInputElement).labels?.[0]?.textContent || e.getAttribute("aria-labelledby") || e.textContent || "").trim(), `${e.outerHTML.slice(0, 80)} has no accessible name`).not.toBe("");
      }
    });
  }
});

describe("applicant draft locale", () => {
  it("maps the UI language to one of the four languages the server accepts (Arabic by default)", async () => {
    const { applicantLocale } = await import("@/features/provider-application/api");
    expect(["ar", "ar-EG", "en", "en-GB", "fr", "fr-FR", "es", "es-ES", "de", ""].map(applicantLocale)).toEqual(["ar", "ar", "en", "en", "fr", "fr", "es", "es", "ar", "ar"]);
  });
});
