import { describe, expect, it } from "vitest";
import { LICENCES, needsRelease, parseKind } from "@/lib/referenceCataloguesLogic";
import en from "@/i18n/referenceCatalogues.json";

/** Contracts 1.70.0: the console lists the imaging (Radiology Playbook) and curated dental catalogues next to medicines and lab tests. */
describe("reference catalogue kinds 1.70.0 in the console", () => {
  it("the kind in the address picks the catalogue; anything else falls back to medicines", () => {
    expect(parseKind("RAD_LOINC_PLAYBOOK")).toBe("RAD_LOINC_PLAYBOOK");
    expect(parseKind("DENTAL_PROCEDURE_CURATED")).toBe("DENTAL_PROCEDURE_CURATED");
    expect(parseKind("CDT")).toBe("DRUG_EG"); expect(parseKind(null)).toBe("DRUG_EG");
  });
  it("each kind offers only its own licence, and the Playbook needs its LOINC release like the lab table", () => {
    expect(LICENCES.RAD_LOINC_PLAYBOOK).toEqual(["LOINC_RADLEX_LICENCE"]); expect(LICENCES.DENTAL_PROCEDURE_CURATED).toEqual(["KIORLY_CURATED"]);
    expect(needsRelease("RAD_LOINC_PLAYBOOK", "LOINC_RADLEX_LICENCE")).toBe(true); expect(needsRelease("DENTAL_PROCEDURE_CURATED", "KIORLY_CURATED")).toBe(false);
    expect(needsRelease("LAB_LOINC", "LOINC_LICENCE")).toBe(true);
  });
  it("every kind-keyed text exists in English and Arabic", () => {
    for (const lang of ["en", "ar"] as const) {
      const r = (en as Record<string, { refCat: Record<string, any> }>)[lang]!.refCat; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const k of ["RAD_LOINC_PLAYBOOK", "DENTAL_PROCEDURE_CURATED"]) {
        for (const m of [r.source, r.searchPlaceholder, r.filter.form, r.filter.group, r.filter.lifecycle, r.new.intro, r.new.evidenceHint]) expect(m[k], `${lang} ${k}`).toBeTruthy();
        expect(r.empty[k].title).toBeTruthy(); expect(Object.keys(r.col[k])).toEqual(Object.keys(r.col.LAB_LOINC));
      }
    }
  });
});
