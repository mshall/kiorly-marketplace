/** Feature strings: add `src/i18n/modules/<area>.ts` exporting `{ en, ar }` (and `<area>.fr-es.ts` exporting `{ fr, es }`) and list it here, so parallel work never edits locales/*.json. */
import * as patient from "./patient";
import * as patientFrEs from "./patient.fr-es";
import * as language from "./language";
import * as stage from "./stage";
import * as stageFrEs from "./stage.fr-es";

export interface ModuleStrings { en: Record<string, unknown>; ar: Record<string, unknown>; fr?: Record<string, unknown>; es?: Record<string, unknown> }
export const moduleStrings: ModuleStrings[] = [{ en: patient.en, ar: patient.ar, fr: patientFrEs.fr, es: patientFrEs.es }, language, { en: stage.en, ar: stage.ar, fr: stageFrEs.fr, es: stageFrEs.es }];
