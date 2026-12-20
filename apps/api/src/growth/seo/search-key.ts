import { foldLatin, identityKey, unifyHyphens } from '@kiorly/platform/common/latin-fold';
import { normalizeArabic } from './arabic';

/**
 * Locale-aware SEARCH normalisation for the four languages (KIORLY_I18N_FR_ES, W2-MP-ROUTES). One key for what users type interchangeably:
 *  - Arabic spellings: tashkeel, tatweel, every alef, ya and alef maqsura, ta marbuta, hamza carriers, Persian ya and kaf, Arabic-Indic and Persian numerals (`normalizeArabic`);
 *  - French and Spanish: accents, the Spanish n with tilde, cedilla, ligatures (oe, ae, ss), every apostrophe (joined: "l'hopital" = "lhopital"), hyphens and dashes (as a space:
 *    "Saint-Joseph" = "saint joseph").
 * This key is for SEARCH and slug resolution ONLY. It is lossy on purpose. Whether two records are the same person or entity is decided by exact identity matching
 * (`identityKey` below, national id, phone, internal id): a patient keeps ONE record whatever the language of the screen or the spelling the search typed, and there are
 * no per-language identifiers.
 */
export function searchKey(input: string | null | undefined): string {
  if (!input) return '';
  return normalizeArabic(unifyHyphens(foldLatin(input)));
}

/** Does `haystack` contain every token of `query` after the search fold? */
export function searchMatchesLocale(haystack: string | null | undefined, query: string | null | undefined): boolean {
  const q = searchKey(query).split(' ').filter(Boolean);
  if (!q.length) return false;
  const h = searchKey(haystack);
  return q.every((t) => h.includes(t));
}

export { identityKey };
