import type { LabeledQuery, PlaceUnit, PublicProjection } from './search-core';

/**
 * Reviewed synthetic fixtures for search readiness (g6). No real provider, patient or price. Names are invented.
 * Fixture time is fixed so results never depend on the clock. Arabic colloquial, French and Spanish wording: REVIEW_PENDING (qualified reviewer needed).
 */
export const FIXTURE_VERSION = 'search-fixtures/2026-12-1';
export const FIXTURE_NOW = new Date('2026-12-18T09:00:00Z');
const hours = (h: number) => new Date(FIXTURE_NOW.getTime() + h * 3_600_000).toISOString();
const ago = (h: number) => hours(-h);

export const PLACES: PlaceUnit[] = [
  { key: 'eg', level: 'COUNTRY', parentKey: null, names: { ar: 'مصر', en: 'Egypt', fr: 'Égypte', es: 'Egipto' } },
  { key: 'cairo', level: 'CITY', parentKey: 'eg', names: { ar: 'القاهرة', en: 'Cairo', fr: 'Le Caire', es: 'El Cairo' } },
  { key: 'giza', level: 'CITY', parentKey: 'eg', names: { ar: 'الجيزة', en: 'Giza', fr: 'Gizeh', es: 'Guiza' } },
  { key: 'maadi', level: 'DISTRICT', parentKey: 'cairo', names: { ar: 'المعادي', en: 'Maadi', fr: 'Maadi', es: 'Maadi' } },
  { key: 'nasr-city', level: 'DISTRICT', parentKey: 'cairo', names: { ar: 'مدينة نصر', en: 'Nasr City', fr: 'Nasr City', es: 'Nasr City' } },
  { key: 'heliopolis', level: 'DISTRICT', parentKey: 'cairo', names: { ar: 'مصر الجديدة', en: 'Heliopolis', fr: 'Héliopolis', es: 'Heliópolis' } },
  { key: 'zamalek', level: 'DISTRICT', parentKey: 'cairo', names: { ar: 'الزمالك', en: 'Zamalek', fr: 'Zamalek', es: 'Zamalek' } },
  { key: 'dokki', level: 'DISTRICT', parentKey: 'giza', names: { ar: 'الدقي', en: 'Dokki', fr: 'Dokki', es: 'Dokki' } },
];

const p = (id: string, names: PublicProjection['names'], over: Partial<PublicProjection>): PublicProjection => ({
  kind: 'PROVIDER', id, market: 'EG', names, specialties: [], unitPath: ['maadi', 'cairo', 'eg'], credentialState: 'VERIFIED', listingState: 'PUBLISHED', earliestAvailableAt: hours(30), availabilityAsOf: ago(2), ...over,
});
const f = (id: string, names: PublicProjection['names'], over: Partial<PublicProjection>): PublicProjection => p(id, names, { kind: 'FACILITY', ...over });
const MAADI = ['maadi', 'cairo', 'eg'], NASR = ['nasr-city', 'cairo', 'eg'], HELIO = ['heliopolis', 'cairo', 'eg'], ZAM = ['zamalek', 'cairo', 'eg'], DOKKI = ['dokki', 'giza', 'eg'];

export const PROJECTIONS: PublicProjection[] = [
  p('p-dent-1', { ar: 'د. منى فؤاد', en: 'Dr Mona Fouad', fr: 'Dr Mona Fouad', es: 'Dra. Mona Fouad' }, { specialties: ['specialty:dentistry'], unitPath: MAADI, insurers: ['axa', 'bupa'], accessibility: ['accessibility:wheelchair'], earliestAvailableAt: hours(5) }),
  p('p-dent-2', { ar: 'د. سنان يوسف', en: 'Dr Sinan Youssef', fr: 'Dr Sinan Youssef', es: 'Dr. Sinan Youssef' }, { specialties: ['specialty:dentistry'], unitPath: NASR }),
  p('p-dent-3', { ar: 'د. كريم عادل', en: 'Dr Karim Adel', fr: 'Dr Karim Adel', es: 'Dr. Karim Adel' }, { specialties: ['specialty:dentistry'], unitPath: HELIO, insurers: ['axa'], aliases: ['Smile Orthodontics'] }),
  p('p-dent-unpub', { ar: 'د. طارق زكي', en: 'Dr Tarek Zaki' }, { specialties: ['specialty:dentistry'], listingState: 'UNPUBLISHED' }),
  p('p-card-sinan', { ar: 'د. سنان العلي', en: 'Dr Sinan El-Ali', fr: 'Dr Sinan El-Ali', es: 'Dr. Sinan El-Ali' }, { specialties: ['specialty:cardiology'], unitPath: ZAM }),
  p('p-card-1', { ar: 'د. هاني مصطفى', en: 'Dr Hany Mostafa', fr: 'Dr Hany Mostafa', es: 'Dr. Hany Mostafa' }, { specialties: ['specialty:cardiology'], unitPath: NASR }),
  p('p-derm-1', { ar: 'د. ليلى حسن', en: 'Dr Laila Hassan', fr: 'Dr Laila Hassan', es: 'Dra. Laila Hassan' }, { specialties: ['specialty:dermatology'], unitPath: MAADI, homeService: true }),
  p('p-derm-2', { ar: 'د. عمر نبيل', en: 'Dr Omar Nabil', fr: 'Dr Omar Nabil', es: 'Dr. Omar Nabil' }, { specialties: ['specialty:dermatology'], unitPath: DOKKI }),
  p('p-peds-1', { ar: 'د. سلمى رضا', en: 'Dr Salma Reda', fr: 'Dr Salma Reda', es: 'Dra. Salma Reda' }, { specialties: ['specialty:paediatrics'], unitPath: MAADI }),
  p('p-peds-withdrawn', { ar: 'د. يوسف أمين', en: 'Dr Youssef Amin' }, { specialties: ['specialty:paediatrics'], unitPath: HELIO, credentialState: 'WITHDRAWN' }),
  p('p-ortho-1', { ar: 'د. تامر سعد', en: 'Dr Tamer Saad', fr: 'Dr Tamer Saad', es: 'Dr. Tamer Saad' }, { specialties: ['specialty:orthopaedics'], unitPath: MAADI }),
  p('p-obgyn-1', { ar: 'د. رانيا جمال', en: 'Dr Rania Gamal', fr: 'Dr Rania Gamal', es: 'Dra. Rania Gamal' }, { specialties: ['specialty:obgyn'], unitPath: ZAM }),
  p('p-ent-1', { ar: 'د. وليد فتحي', en: 'Dr Waleed Fathy', fr: 'Dr Waleed Fathy', es: 'Dr. Waleed Fathy' }, { specialties: ['specialty:ent'], unitPath: HELIO }),
  p('p-oph-1', { ar: 'د. هدى سمير', en: 'Dr Hoda Samir', fr: 'Dr Hoda Samir', es: 'Dra. Hoda Samir' }, { specialties: ['specialty:ophthalmology'], unitPath: MAADI }),
  p('p-physio-1', { ar: 'أ. مروة طارق', en: 'Marwa Tarek', fr: 'Marwa Tarek', es: 'Marwa Tarek' }, { specialties: ['specialty:physiotherapy'], unitPath: NASR, homeService: true }),
  p('p-gp-1', { ar: 'د. عادل وهبة', en: 'Dr Adel Wahba', fr: 'Dr Adel Wahba', es: 'Dr. Adel Wahba' }, { specialties: ['specialty:internal_medicine'], unitPath: MAADI }),
  f('f-dental-1', { ar: 'عيادة ابتسامة لطب الأسنان', en: 'Smile Dental Clinic', fr: 'Cabinet Dentaire Sourire', es: 'Clínica Dental Sonrisa' }, { specialties: ['specialty:dentistry'], unitPath: MAADI, insurers: ['axa'], accessibility: ['accessibility:wheelchair'] }),
  f('f-dental-2', { ar: 'مركز النيل لطب الأسنان', en: 'Nile Dental Center', fr: 'Centre Dentaire du Nil', es: 'Centro Dental del Nilo' }, { specialties: ['specialty:dentistry'], unitPath: HELIO, sponsorship: { id: 'sp-fixture-1' } }),
  f('f-lab-1', { ar: 'معمل القاهرة للتحاليل', en: 'Cairo Lab', fr: 'Laboratoire du Caire', es: 'Laboratorio El Cairo' }, { facilityKinds: ['facility:laboratory'], unitPath: MAADI, homeService: true, services: [{ conceptId: 'service:cbc', priceMinor: 15000, currency: 'EGP', priceAsOf: ago(6), comparableGroup: 'cbc-standard' }] }),
  f('f-lab-2', { ar: 'معمل ألفا', en: 'Alpha Lab', fr: 'Laboratoire Alpha', es: 'Laboratorio Alfa' }, { facilityKinds: ['facility:laboratory'], unitPath: NASR, services: [{ conceptId: 'service:cbc', priceMinor: 12000, currency: 'EGP', priceAsOf: ago(240), comparableGroup: 'cbc-standard' }] }),
  f('f-lab-3', { ar: 'معمل دلتا', en: 'Delta Lab', fr: 'Laboratoire Delta', es: 'Laboratorio Delta' }, { facilityKinds: ['facility:laboratory'], unitPath: HELIO, services: [{ conceptId: 'service:cbc', priceMinor: 9000, currency: 'EGP', priceAsOf: ago(3), comparableGroup: null }] }),
  f('f-lab-4', { ar: 'معمل أوميغا', en: 'Omega Lab', fr: 'Laboratoire Oméga', es: 'Laboratorio Omega' }, { facilityKinds: ['facility:laboratory'], unitPath: ZAM, services: [{ conceptId: 'service:cbc' }], availabilityAsOf: null, earliestAvailableAt: null }),
  f('f-rad-1', { ar: 'مركز الأهرام للأشعة', en: 'Pyramids Imaging Center', fr: 'Centre dimagerie des Pyramides', es: 'Centro de Imagen Pirámides' }, { facilityKinds: ['facility:radiology'], unitPath: DOKKI, services: [{ conceptId: 'service:mri', priceMinor: 250000, currency: 'EGP', priceAsOf: ago(10), comparableGroup: 'mri-brain' }] }),
];

const DENT = ['p-dent-1', 'p-dent-2', 'p-dent-3', 'f-dental-1', 'f-dental-2'];
const LABS = ['f-lab-1', 'f-lab-2', 'f-lab-3', 'f-lab-4'];
const CARD = ['p-card-1', 'p-card-sinan'];
const q = (id: string, text: string, locale: LabeledQuery['locale'], relevant: string[], extra: Partial<LabeledQuery> = {}): LabeledQuery => ({ id, q: text, locale, relevant, ...extra });

export const LABELED: LabeledQuery[] = [
  // the four required fixtures, in each spelling and language
  q('ar-01', 'دكتور سنان', 'ar', [...DENT, 'p-card-sinan'], { note: 'colloquial teeth, and also a given name: both readings returned, dentists first' }),
  q('ar-02', 'طبيب أسنان', 'ar', DENT),
  q('ar-03', 'طبيب اسنان', 'ar', DENT, { note: 'no hamza' }),
  q('ar-04', 'دكتور الأسنان', 'ar', DENT),
  q('ar-05', 'دكتوره اسنان', 'ar', DENT),
  q('ar-06', 'عيادة اسنان', 'ar', ['f-dental-1', 'f-dental-2'], { note: 'a place word steers to facilities' }),
  q('ar-07', 'طبيب اسنان المعادي', 'ar', ['p-dent-1', 'f-dental-1']),
  q('ar-08', 'دكتور اسنان مدينة نصر', 'ar', ['p-dent-2']),
  q('ar-09', 'سنان', 'ar', [...DENT, 'p-card-sinan'], { note: 'ambiguous single word' }),
  q('ar-10', 'دكتور جلدية', 'ar', ['p-derm-1', 'p-derm-2']),
  q('ar-11', 'دكتور اطفال', 'ar', ['p-peds-1']),
  q('ar-12', 'دكتور قلب', 'ar', CARD),
  q('ar-13', 'دكتور عظام', 'ar', ['p-ortho-1']),
  q('ar-14', 'نسا وتوليد الزمالك', 'ar', ['p-obgyn-1']),
  q('ar-15', 'انف واذن', 'ar', ['p-ent-1']),
  q('ar-16', 'دكتور عيون', 'ar', ['p-oph-1']),
  q('ar-17', 'دكتور باطنة', 'ar', ['p-gp-1']),
  q('ar-18', 'علاج طبيعي', 'ar', ['p-physio-1']),
  q('ar-19', 'صورة دم كاملة', 'ar', LABS),
  q('ar-20', 'تحليل cbc', 'ar', LABS),
  q('ar-21', 'معمل تحاليل المعادي', 'ar', ['f-lab-1']),
  q('ar-22', 'كشف في البيت جلدية', 'ar', ['p-derm-1']),
  q('ar-23', 'رنين مغناطيسي', 'ar', ['f-rad-1']),
  q('ar-24', 'دكتور بيطري', 'ar', [], { expectEmpty: true, note: 'not a service on the platform' }),
  q('en-01', 'Dentist', 'en', DENT),
  q('en-02', 'Dental clinic', 'en', ['f-dental-1', 'f-dental-2']),
  q('en-03', 'dentist in Maadi', 'en', ['p-dent-1', 'f-dental-1']),
  q('en-04', 'dentst', 'en', DENT, { note: 'typo' }),
  q('en-05', 'dermatolgist', 'en', ['p-derm-1', 'p-derm-2'], { note: 'typo' }),
  q('en-06', 'cardiologst', 'en', CARD, { note: 'typo' }),
  q('en-07', 'pediatrician', 'en', ['p-peds-1']),
  q('en-08', 'dr sinan', 'en', ['p-dent-2', 'p-card-sinan'], { note: 'a name query' }),
  q('en-09', 'ENT', 'en', ['p-ent-1'], { note: 'abbreviation' }),
  q('en-10', 'ob/gyn Zamalek', 'en', ['p-obgyn-1'], { note: 'abbreviation with punctuation' }),
  q('en-11', 'CBC', 'en', LABS),
  q('en-12', 'C.B.C.', 'en', LABS),
  q('en-13', 'Full Blood Count', 'en', LABS),
  q('en-14', 'Complete Blood Count', 'en', LABS),
  q('en-15', 'home visit dermatologist', 'en', ['p-derm-1']),
  q('en-16', 'eye doctor', 'en', ['p-oph-1']),
  q('en-17', 'physio', 'en', ['p-physio-1']),
  q('en-18', 'MRI', 'en', ['f-rad-1']),
  q('en-19', 'wheelchair accessible dentist', 'en', ['p-dent-1', 'f-dental-1']),
  q('en-20', 'skin doctor Dokki', 'en', ['p-derm-2']),
  q('en-21', 'xyzqwerty', 'en', [], { expectEmpty: true }),
  q('fr-01', 'dentiste', 'fr', DENT),
  q('fr-02', 'cabinet dentaire', 'fr', ['f-dental-1', 'f-dental-2']),
  q('fr-03', 'dentiste Héliopolis', 'fr', ['p-dent-3', 'f-dental-2']),
  q('fr-04', 'pédiatre', 'fr', ['p-peds-1']),
  q('fr-05', 'analyse de sang', 'fr', LABS),
  q('fr-06', 'numération formule sanguine', 'fr', LABS),
  q('fr-07', 'kinésithérapeute', 'fr', ['p-physio-1']),
  q('fr-08', 'dermatologue à domicile', 'fr', ['p-derm-1']),
  q('fr-09', 'gynécologue Zamalek', 'fr', ['p-obgyn-1']),
  q('fr-10', 'IRM', 'fr', ['f-rad-1']),
  q('es-01', 'dentista', 'es', DENT),
  q('es-02', 'clínica dental', 'es', ['f-dental-1', 'f-dental-2']),
  q('es-03', 'dentista Maadi', 'es', ['p-dent-1', 'f-dental-1']),
  q('es-04', 'dentsta', 'es', DENT, { note: 'typo' }),
  q('es-05', 'pediatra', 'es', ['p-peds-1']),
  q('es-06', 'hemograma', 'es', LABS),
  q('es-07', 'análisis de sangre', 'es', LABS),
  q('es-08', 'fisioterapeuta', 'es', ['p-physio-1']),
  q('es-09', 'dermatólogo a domicilio', 'es', ['p-derm-1']),
  q('es-10', 'resonancia magnética', 'es', ['f-rad-1']),
  q('es-11', 'oftalmólogo', 'es', ['p-oph-1']),
  q('es-12', 'cardiólogo', 'es', CARD),
];
