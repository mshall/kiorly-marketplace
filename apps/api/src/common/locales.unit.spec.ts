import { foldLatin, identityKey, unifyHyphens } from '@kiorly/platform/common/latin-fold';
import { API_LOCALES, coerceLocale, invalidLocaleParams, isApiLocale, legacyLocale, localizedMessage } from '@kiorly/platform/common/locales';
import { searchKey, searchMatchesLocale } from '../growth/seo/seo-public';
import { proposeSlug } from '../growth/seo/slug-names';
import { slugify } from '../growth/slugs/slug';
import { slugifyPlace } from '../public-site/geo';
import { stripLatinHonorifics, transliterateArabic } from '../growth/seo/arabic';
import { SEGMENT_ATTRIBUTES, inSegment, validateSegmentRule } from '../growth/lifecycle/lifecycle-segments';
import { validateEligibility } from '../growth/campaigns/campaign-eligibility';

/** KIORLY_I18N_FR_ES W2-MP-ROUTES / W2-MP-SAFETY: the API language allowlist, search normalisation, slugs and validators. Deterministic fixtures only. */
describe('API language allowlist (contract @kiorly/contracts/i18n)', () => {
  it('is exactly ar, en, fr, es', () => {
    expect([...API_LOCALES]).toEqual(['ar', 'en', 'fr', 'es']);
    for (const l of API_LOCALES) expect(isApiLocale(l)).toBe(true);
    for (const bad of ['de', 'AR', 'fr-FR', '', ' ', '__proto__', 'constructor', '../x', null, undefined, 7, {}, ['fr']]) expect(isApiLocale(bad)).toBe(false);
  });
  it('coerceLocale is a tolerant reader: regions normalise, anything else gets the fallback and nothing throws', () => {
    expect(coerceLocale('fr-CA')).toBe('fr');
    expect(coerceLocale('es-419')).toBe('es');
    expect(coerceLocale('ar-EG')).toBe('ar');
    expect(coerceLocale('en-GB')).toBe('en');
    expect(coerceLocale('de')).toBe('ar');
    expect(coerceLocale('de', 'en')).toBe('en');
    expect(coerceLocale('x'.repeat(5000), 'en')).toBe('en');
    expect(coerceLocale('__proto__', 'en')).toBe('en');
    expect(coerceLocale(undefined)).toBe('ar');
    expect(coerceLocale(42 as unknown as string, 'en')).toBe('en');
  });
  it('legacyLocale gives what an ar/en-only consumer can render: fr and es become en, never ar by accident', () => {
    expect(legacyLocale('ar')).toBe('ar');
    expect(legacyLocale('en')).toBe('en');
    expect(legacyLocale('fr')).toBe('en');
    expect(legacyLocale('es-MX')).toBe('en');
    expect(legacyLocale('de')).toBe('ar');
    expect(legacyLocale(null)).toBe('ar');
    expect(legacyLocale('')).toBe('ar');
  });
  it('stable semantic error code with typed interpolation values, displayed in the reader language with an English fallback', () => {
    const p = invalidLocaleParams();
    expect(p).toEqual({ field: 'locale', allowed: ['ar', 'en', 'fr', 'es'] });
    expect(localizedMessage('INVALID_LOCALE', p, 'en')).toBe('Unsupported language. Allowed values: ar, en, fr, es');
    expect(localizedMessage('INVALID_LOCALE', p, 'fr')).toContain('Langue non prise en charge');
    expect(localizedMessage('INVALID_LOCALE', p, 'es-MX')).toContain('Idioma no admitido');
    expect(localizedMessage('INVALID_LOCALE', p, 'ar')).toContain('اللغة غير مدعومة');
    expect(localizedMessage('INVALID_LOCALE', p, 'de')).toBe(localizedMessage('INVALID_LOCALE', p, 'en')); // unsupported reader language: English
    expect(localizedMessage('NO_SUCH_CODE', p, 'fr')).toBeNull();
  });
});

describe('Latin fold (search) versus identity key (exact)', () => {
  it('folds accents, the Spanish n with tilde, cedilla, ligatures, stroked letters and every apostrophe', () => {
    expect(foldLatin('Hôpital')).toBe('hopital');
    expect(foldLatin('NIÑO')).toBe('nino');
    expect(foldLatin('Garçon Œuvre Æsop Straße Øl Łódź')).toBe('garcon oeuvre aesop strasse ol lodz');
    expect(foldLatin("l'hôpital")).toBe('lhopital');
    expect(foldLatin('l’hôpital')).toBe('lhopital');
    expect(foldLatin('lʼhôpital')).toBe('lhopital');
    expect(foldLatin("O'Brien")).toBe('obrien');
    expect(foldLatin(null)).toBe('');
    expect(unifyHyphens('saint-joseph saint–joseph')).toBe('saint joseph saint joseph');
  });
  it('identity matching is EXACT: José and Jose stay two different keys, case and spacing only are ignored', () => {
    expect(identityKey('  José   Muñoz ')).toBe('josé muñoz');
    expect(identityKey('Jose Munoz')).toBe('jose munoz');
    expect(identityKey('José Muñoz')).not.toBe(identityKey('Jose Munoz'));
    expect(identityKey('é')).toBe(identityKey('é')); // composed and decomposed forms are the same text
    expect(foldLatin('José Muñoz')).toBe(foldLatin('Jose Munoz')); // the search fold DOES collapse them
  });
});

describe('locale-aware search key', () => {
  it('one key for the spellings users type interchangeably, in all four languages', () => {
    const same = (...xs: string[]) => { const k = new Set(xs.map(searchKey)); expect([...k]).toHaveLength(1); };
    same('Hôpital Saint-Joseph', 'hopital saint joseph', 'HOPITAL SAINT–JOSEPH', "hopital saint-joseph");
    same("L'Hôpital", 'l’hôpital', 'lhopital', 'L’HOPITAL');
    same('Niño Jesús', 'nino jesus', 'NIÑO JESÚS');
    same('Cœur', 'coeur', 'COEUR');
    same('أحمد', 'احمد', 'أَحْمَد', 'إحمد');
    same('مستشفى', 'مستشفي');
    same('الدقي', 'الدقى');
    same('مدرسة', 'مدرسه');
    same('٣٠', '30');
    expect(searchKey('')).toBe('');
    expect(searchKey(null)).toBe('');
  });
  it('matches every token of the query in a mixed haystack', () => {
    expect(searchMatchesLocale('Clínica Niño Jesús, Madrid', 'nino jesus')).toBe(true);
    expect(searchMatchesLocale('Hôpital Saint-Joseph', "l'hopital joseph")).toBe(false); // "lhopital" is not a token of the name
    expect(searchMatchesLocale('Hôpital Saint-Joseph', 'hopital joseph')).toBe(true);
    expect(searchMatchesLocale('د. أحمد حسن', 'احمد حسن')).toBe(true);
    expect(searchMatchesLocale('Dr Sara Hassan', 'médecin')).toBe(false);
    expect(searchMatchesLocale('x', '')).toBe(false);
  });
});

describe('slugs for French and Spanish names (readable ASCII, never a broken token)', () => {
  it('the slug rules keep every letter that has a Latin base', () => {
    expect(slugify('Cœur et Vie')).toBe('coeur-et-vie');
    expect(slugify("Clinique de l'Étoile")).toBe('clinique-de-letoile');
    expect(slugify('Clínica Niño Jesús')).toBe('clinica-nino-jesus');
    expect(slugify('Straße Øresund Łódź')).toBe('strasse-oresund-lodz');
    expect(slugify('Dr. Hôpital')).toBe('dr-hopital');
  });
  it('proposeSlug drops French and Spanish honorifics and accent-folds the name; Arabic transliteration is unchanged', () => {
    expect(proposeSlug({ nameEn: 'Docteur Marie Curie' }, 'DOCTOR', 'id1').slug).toBe('marie-curie');
    expect(proposeSlug({ nameEn: 'Dra. Ana Pérez' }, 'DOCTOR', 'id2').slug).toBe('ana-perez');
    expect(proposeSlug({ nameEn: 'Dr Sara Hassan' }, 'DOCTOR', 'id3').slug).toBe('sara-hassan');
    expect(proposeSlug({ nameEn: 'Clínica Niño Jesús' }, 'CLINIC', 'id4').slug).toBe('clinica-nino-jesus');
    expect(proposeSlug({ nameEn: null, nameAr: 'د. سارة حسن' }, 'DOCTOR', 'id5')).toEqual({ slug: 'sara-hassan', source: 'NAME_AR' });
    expect(proposeSlug({ nameEn: 'Ahmed M Hassan' }, 'DOCTOR', 'id6').slug).toBe('ahmed-m-hassan'); // an initial is not a title
    expect(stripLatinHonorifics('Enfermera Lucía Gómez')).toBe('Lucía Gómez');
    expect(stripLatinHonorifics('Professeur Jean Dupont')).toBe('Jean Dupont');
    expect(transliterateArabic('Dra Ana Pérez')).toBe('Ana Pérez');
  });
  it('place slugs keep their existing URLs: an apostrophe is still a word break, a ligature is no longer lost', () => {
    expect(slugifyPlace("Ma'adi")).toBe('ma-adi');
    expect(slugifyPlace('Nasr City')).toBe('nasr-city');
    expect(slugifyPlace('Ismaïlia')).toBe('ismailia');
    expect(slugifyPlace('Cœur-de-Ville')).toBe('coeur-de-ville');
    expect(slugifyPlace('القاهرة')).toBe('cairo');
  });
});

describe('growth validators accept the four languages additively', () => {
  it('lifecycle segments accept ar, en, fr, es and still reject anything else and every clinical attribute', () => {
    expect(validateSegmentRule({ language: ['fr', 'es'] })).toEqual({ valid: true, value: { language: ['fr', 'es'] } });
    expect(validateSegmentRule({ language: ['ar', 'en'] })).toEqual({ valid: true, value: { language: ['ar', 'en'] } });
    expect(validateSegmentRule({ language: ['ar', 'en', 'fr', 'es'] }).valid).toBe(true);
    expect(validateSegmentRule({ language: ['de'] }).valid).toBe(false);
    expect(validateSegmentRule({ language: ['fr-FR'] }).valid).toBe(false); // the allowlist is ids, not tags
    expect(validateSegmentRule({ language: [] }).valid).toBe(false);
    expect(validateSegmentRule({ specialty: ['x'] }).valid).toBe(false);
    expect(SEGMENT_ATTRIBUTES).toContain('language');
    const rule = { language: ['fr'] };
    const facts = { stage: 'NEW', platform: 'web', language: 'fr', registeredDaysAgo: 3, lastBookingDaysAgo: null, hasDependants: false, referralStatus: 'NONE' };
    expect(inSegment(rule, facts)).toBe(true);
    expect(inSegment(rule, { ...facts, language: 'ar' })).toBe(false);
  });
  it('campaign eligibility accepts the four languages', () => {
    const r = validateEligibility({ languages: ['fr', 'es', 'ar'] });
    expect(r).toEqual({ valid: true, value: { languages: ['fr', 'es', 'ar'] } });
    expect(JSON.stringify(validateEligibility({ languages: ['xx'] }))).toMatch(/languages/);
  });
});
