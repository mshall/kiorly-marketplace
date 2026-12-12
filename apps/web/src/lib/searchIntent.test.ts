import { describe, expect, it } from "vitest";
import { applyIntent, chipsFromParams, normalizeArabic, parseIntent, removeChip } from "./searchIntent";

const kinds = (q: string) => parseIntent(q).chips.map((c) => `${c.kind}:${c.value}`).sort();

describe("Arabic normalization", () => {
  it("unifies alef, ya, ta marbuta, diacritics, tatweel and digits", () => {
    expect(normalizeArabic("أَطْفَالـ")).toBe("اطفال");
    expect(normalizeArabic("جلدية")).toBe(normalizeArabic("جلديه"));
    expect(normalizeArabic("مصر الجديدة، ٥٠٠")).toBe("مصر الجديده 500");
    expect(normalizeArabic("۵۰۰")).toBe("500");
  });
});

describe("Egyptian Arabic intent (the six founder examples)", () => {
  it("دكتورة جلدية في المعادي أقل من 500 جنيه", () => {
    const p = parseIntent("دكتورة جلدية في المعادي أقل من 500 جنيه");
    expect(kinds("دكتورة جلدية في المعادي أقل من 500 جنيه")).toEqual(["area:Maadi", "gender:F", "maxFee:500", "specialty:dermatology"]);
    expect(p.params).toMatchObject({ gender: "F", specialty: "dermatology", area: "Maadi", maxFee: 500 });
    expect(p.residual).toBe("");
  });
  it("دكتور عظام في التجمع النهارده (the generic 'دكتور' never infers a gender)", () => {
    const p = parseIntent("دكتور عظام في التجمع النهارده");
    expect(p.params).toMatchObject({ specialty: "orthopaedics", area: "Fifth Settlement", availableWithinDays: 1 });
    expect(p.params.gender).toBeUndefined();
    expect(p.residual).toBe("");
  });
  it("دكتور أطفال يقبل تأميني: an insurance chip that is shown, never applied, and never claims coverage", () => {
    const p = parseIntent("دكتور أطفال يقبل تأميني");
    expect(p.params).toMatchObject({ specialty: "paediatrics" });
    const ins = p.chips.find((c) => c.kind === "insurance")!;
    expect(ins).toMatchObject({ applied: false, value: "unverified" });
    expect(Object.keys(p.params)).not.toContain("insurance");
    expect(applyIntent({ sort: "earliest" }, p).ins).toBe(true);
  });
  it("معمل سحب عينات من البيت is a laboratory request, not a doctor search", () => {
    const p = parseIntent("معمل سحب عينات من البيت");
    expect(p.vertical).toBe("lab");
    expect(p.chips.map((c) => c.kind)).toEqual(expect.arrayContaining(["vertical", "home"]));
    expect(p.params.specialty).toBeUndefined();
  });
  it("مركز أشعة بكرة is an imaging request for tomorrow", () => {
    const p = parseIntent("مركز أشعة بكرة");
    expect(p.vertical).toBe("imaging");
    expect(p.params.availableWithinDays).toBe(3);
  });
  it("صيدلية مفتوحة دلوقتي is a pharmacy request with an unverified opening-hours chip, not 'today'", () => {
    const p = parseIntent("صيدلية مفتوحة دلوقتي");
    expect(p.vertical).toBe("pharmacy");
    expect(p.chips.find((c) => c.kind === "openNow")).toMatchObject({ applied: false });
    expect(p.params.availableWithinDays).toBeUndefined();
  });
});

describe("spelling variants, digits, transliteration and ambiguity", () => {
  it("handles spelling variants and Arabic-Indic digits", () => {
    expect(parseIntent("دكتوره جلديه ف المعادى تحت ٣٠٠").params).toMatchObject({ gender: "F", specialty: "dermatology", area: "Maadi", maxFee: 300 });
  });
  it("handles English and transliterated input", () => {
    expect(parseIntent("female doctor dermatology maadi under 400").params).toMatchObject({ gender: "F", specialty: "dermatology", area: "Maadi", maxFee: 400 });
    expect(parseIntent("pediatrics tagamoa tomorrow").params).toMatchObject({ specialty: "paediatrics", area: "Fifth Settlement", availableWithinDays: 3 });
  });
  it("asks instead of guessing when a word names two specialties, and never infers a diagnosis", () => {
    const p = parseIntent("دكتور مخ");
    expect(p.ambiguity).toMatchObject({ key: "brain", options: ["neurology", "neurosurgery"] });
    expect(p.params.specialty).toBeUndefined();
    const d = parseIntent("عندي صداع شديد");
    expect(d.params.specialty).toBeUndefined();
    expect(d.chips).toEqual([]);
    expect(d.residual).toContain("صداع");
  });
  it("plain words stay as the free-text query", () => {
    expect(parseIntent("د. محمود سمير").residual).toBe("د محمود سمير");
  });
});

describe("chips are editable", () => {
  it("chips mirror the params, and removing one clears exactly its filter", () => {
    const p = applyIntent({ sort: "earliest" }, parseIntent("دكتورة جلدية في المعادي أقل من 500 جنيه"));
    const chips = chipsFromParams(p);
    expect(chips.map((c) => c.kind).sort()).toEqual(["area", "gender", "maxFee", "specialty"]);
    const next = removeChip(p, chips.find((c) => c.kind === "maxFee")!);
    expect(next.maxFee).toBeUndefined();
    expect(next).toMatchObject({ gender: "F", specialty: "dermatology", area: "Maadi" });
    expect(removeChip(applyIntent({}, parseIntent("صيدلية مفتوحة دلوقتي")), chipsFromParams(applyIntent({}, parseIntent("صيدلية مفتوحة دلوقتي"))).find((c) => c.kind === "vertical")!).svc).toBeUndefined();
  });
});

import { searchUrlFor } from "./searchIntent";
import { parseSearch } from "./searchParams";
describe("search URL", () => {
  it("an understood request leaves no sentence in the URL; unknown words stay as plain text; an emergency phrase is passed through untouched", () => {
    const u = new URL(searchUrlFor("دكتورة جلدية في المعادي أقل من 500 جنيه"), "http://x");
    expect(u.searchParams.get("q")).toBeNull();
    expect(decodeURIComponent(u.search)).not.toContain("جلدية");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ gender: "F", specialty: "dermatology", area: "Maadi", maxFee: "500" });
    // words the app does not understand (a doctor's name, a symptom, an emergency phrase) are held in this tab; the URL carries only an opaque token, never the words
    for (const text of ["د. محمود سمير", "ألم في الصدر"]) {
      const v = new URL(searchUrlFor(text), "http://x");
      expect(v.searchParams.get("q")).toBeNull();
      expect(decodeURIComponent(v.search)).not.toContain(text.slice(0, 4));
      expect(parseSearch(v.searchParams).q).toBe(text); // the page in the same tab still gets the words back
    }
    expect(parseSearch(new URLSearchParams("q=old")).q).toBe("old"); // an old shared link with ?q= still opens
    expect(searchUrlFor("")).toBe("/search");
  });
  it("a closed-vocabulary service flag is used for a laboratory request", () => {
    expect(new URL(searchUrlFor("معمل سحب عينات من البيت"), "http://x").searchParams.get("svc")).toBe("lab");
  });
});
