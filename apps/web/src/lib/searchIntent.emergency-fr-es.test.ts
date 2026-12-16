import { describe, expect, it } from "vitest";
import { isEmergencyQuery } from "@/lib/emergency";
import { EMERGENCY_PHRASES_FR_ES, isEmergencyAnyLanguage, isEmergencyQueryFrEs, searchUrlFor } from "@/lib/searchIntent";

/**
 * KIORLY_I18N_FR_ES W2-MP-SAFETY (web side): the French and Spanish emergency phrases of the search entry point. Additive to the Arabic and English test;
 * NEEDS_HUMAN, tier T3 (CMO and a native clinical reviewer). FIXTURE_TESTED only.
 */
describe("emergency phrases in French and Spanish (search entry point)", () => {
  it.each([
    "J'ai une douleur thoracique", "douleur dans la poitrine", "crise cardiaque", "je ne peux pas respirer", "j'étouffe", "mon enfant ne respire plus", "elle a fait un AVC", "il a perdu connaissance",
    "hémorragie", "saignement abondant", "crise d'épilepsie", "overdose", "je veux mourir", "choc anaphylactique", "réaction allergique grave",
    "Tengo dolor de pecho", "dolor en el pecho", "creo que es un infarto", "No puedo respirar", "me falta el aire", "derrame cerebral", "mi madre tuvo un ictus", "se desmayó", "perdió el conocimiento",
    "sangrado abundante", "ataque epiléptico", "sobredosis", "quiero quitarme la vida", "me quiero matar", "reacción alérgica grave", "hinchazón de garganta",
  ])("%s is an emergency", (q) => { expect(isEmergencyQueryFrEs(q)).toBe(true); expect(isEmergencyAnyLanguage(q)).toBe(true); });

  it("accents, the n with tilde, curly or missing apostrophes, case and punctuation do not matter", () => {
    for (const q of ["j'étouffe", "j’étouffe", "jetouffe", "J'ETOUFFE!", "J’ÉTOUFFE"]) expect(isEmergencyQueryFrEs(q)).toBe(true);
    for (const q of ["dolor torácico", "dolor toracico", "DOLOR TORÁCICO", "¿dolor toracico?"]) expect(isEmergencyQueryFrEs(q)).toBe(true);
    for (const q of ["hacerme daño", "hacerme dano"]) expect(isEmergencyQueryFrEs(q)).toBe(true);
    for (const q of ["gonflement de la gorge", "Gonflement  de la gorge", "GONFLEMENT DE LA GORGE."]) expect(isEmergencyQueryFrEs(q)).toBe(true);
  });

  it("does not flag ordinary searches", () => {
    for (const q of ["dermatologue au Caire", "cardiologue disponible demain", "médecin généraliste", "pédiatre", "dermatólogo en El Cairo", "cardiólogo hoy", "dentista cerca de mí", "clínica de ojos"]) {
      expect(isEmergencyQueryFrEs(q)).toBe(false);
      expect(isEmergencyAnyLanguage(q)).toBe(false);
    }
  });

  it("only widens: whatever the Arabic and English test says, the combined test says too", () => {
    for (const q of ["chest pain", "can't breathe", "stroke", "ألم في الصدر", "تسمم", "dentist in Maadi", "طبيب جلدية", ""]) expect(isEmergencyAnyLanguage(q)).toBe(isEmergencyQuery(q) || isEmergencyQueryFrEs(q));
    for (const q of ["chest pain", "can't breathe", "ألم في الصدر"]) expect(isEmergencyAnyLanguage(q)).toBe(true);
  });

  it("an emergency phrase in French or Spanish reaches the search page untouched, never turned into filters", () => {
    for (const q of ["douleur thoracique", "no puedo respirar"]) {
      const url = searchUrlFor(q);
      expect(url).toMatch(/^\/search\?qk=/); // the plain text query (kept by the existing privacy key), exactly as for an English emergency
      expect(url).not.toMatch(/specialty|gender|area|maxFee|svc=/);
      expect(url).toBe(searchUrlFor(q)); // deterministic
    }
    expect(searchUrlFor("chest pain")).toMatch(/^\/search\?qk=/); // same shape as the existing Arabic/English path
  });

  it("the phrase list has no entry that would match an ordinary specialty search", () => {
    for (const p of EMERGENCY_PHRASES_FR_ES) expect(p.trim().length).toBeGreaterThanOrEqual(3);
    for (const word of ["cardiologie", "cardiología", "dermatologie", "dermatología", "pédiatrie", "pediatría", "dentiste", "dentista", "ophtalmologie", "oftalmología"]) expect(isEmergencyQueryFrEs(word)).toBe(false);
  });
});
