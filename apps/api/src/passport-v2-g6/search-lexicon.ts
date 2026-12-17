/**
 * PASSPORT V2 section 20 (g6): reviewed lexicon for search readiness. Plain data, no model, no network.
 * Terms are written naturally (any spelling); the core normalizes both sides with the platform text folder, so spelling variants collapse.
 * Every entry carries `reviewState`: the Arabic colloquial, French and Spanish wording is REVIEW_PENDING until a qualified reviewer signs it off.
 */
export type ConceptKind = 'specialty' | 'service' | 'facilityKind' | 'intent' | 'accessibility';
export interface Concept {
  id: string; kind: ConceptKind;
  labels: { ar: string; en: string; fr: string; es: string };
  terms: { ar: string[]; en: string[]; fr: string[]; es: string[] };
  /** Terms that are also something else (a given name, a common word). The reading list is shown to the user and both readings are searched. */
  ambiguous?: Array<{ term: string; alsoReads: string }>;
  related?: string[];
  reviewState: 'REVIEWED_FIXTURE' | 'REVIEW_PENDING';
}
export const LEXICON_VERSION = 'search-lexicon/2026-12-1';

/** Words that mean "a doctor": they steer toward individual practitioners and never decide a match alone. */
export const ROLE_TERMS = ['doctor', 'dr', 'physician', 'specialist', 'consultant', 'طبيب', 'دكتور', 'دكتوره', 'دكتورة', 'د', 'اخصائي', 'اخصائيه', 'استشاري', 'استشاريه', 'medecin', 'docteur', 'docteure', 'specialiste', 'medico', 'medica', 'doctora', 'dra', 'especialista'];
/** Words that mean "a place": they steer toward facilities. */
export const PLACE_TERMS = ['clinic', 'center', 'centre', 'cabinet', 'centro', 'clinica', 'عياده', 'عيادات', 'مركز', 'مستشفي', 'مستشفى', 'hospital', 'hopital'];
export const STOP_WORDS = ['in', 'at', 'near', 'nearby', 'for', 'the', 'a', 'an', 'and', 'of', 'to', 'with', 'my', 'me', 'i', 'need', 'want', 'looking', 'find', 'في', 'ب', 'من', 'الي', 'علي', 'عن', 'و', 'عايز', 'عاوز', 'محتاج', 'ابغي', 'دور', 'قريب', 'جنب', 'ده', 'دي', 'de', 'du', 'des', 'la', 'le', 'les', 'un', 'une', 'et', 'a', 'au', 'aux', 'pour', 'pres', 'proche', 'cherche', 'el', 'los', 'las', 'un', 'una', 'y', 'en', 'cerca', 'por', 'para', 'busco', 'necesito', 'con'];

export const CONCEPTS: Concept[] = [
  {
    id: 'specialty:dentistry', kind: 'specialty', labels: { ar: 'طب الأسنان', en: 'Dentistry', fr: 'Dentisterie', es: 'Odontología' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['اسنان', 'سنان', 'طبيب اسنان', 'دكتور اسنان', 'دكتور سنان', 'دكتور الاسنان', 'طبيب الاسنان', 'دكتوره اسنان', 'عيادة اسنان', 'عياده اسنان', 'عيادة الاسنان', 'ضرس', 'دكتور ضروس', 'ضروس', 'حشو', 'تقويم', 'زراعه اسنان', 'زراعة الاسنان', 'تنظيف اسنان', 'طب الاسنان', 'جراح اسنان', 'سناني', 'اسنانجي'],
      en: ['dentist', 'dentists', 'dental', 'dental clinic', 'dental care', 'dentistry', 'teeth', 'tooth', 'toothache', 'dds', 'orthodontist', 'orthodontics', 'oral surgeon'],
      fr: ['dentiste', 'dentistes', 'dentaire', 'cabinet dentaire', 'soins dentaires', 'dents', 'dent', 'orthodontiste', 'chirurgien dentiste'],
      es: ['dentista', 'dentistas', 'dental', 'clinica dental', 'odontologo', 'odontologia', 'dientes', 'diente', 'ortodoncista', 'ortodoncia'],
    },
    ambiguous: [{ term: 'سنان', alsoReads: 'given name (Sinan)' }],
    related: ['specialty:ent'],
  },
  {
    id: 'specialty:dermatology', kind: 'specialty', labels: { ar: 'الجلدية', en: 'Dermatology', fr: 'Dermatologie', es: 'Dermatología' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['جلديه', 'جلدية', 'دكتور جلدية', 'طبيب جلدية', 'اخصائي جلديه', 'جلد', 'امراض جلديه', 'تجميل بشره', 'حب الشباب', 'جلديه وتناسليه'],
      en: ['dermatologist', 'dermatology', 'derm', 'skin doctor', 'skin', 'acne', 'skin clinic'],
      fr: ['dermatologue', 'dermatologie', 'peau', 'acne'],
      es: ['dermatologo', 'dermatologia', 'piel', 'acne'],
    },
  },
  {
    id: 'specialty:paediatrics', kind: 'specialty', labels: { ar: 'الأطفال', en: 'Paediatrics', fr: 'Pédiatrie', es: 'Pediatría' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['اطفال', 'دكتور اطفال', 'طبيب اطفال', 'دكتوره اطفال', 'اخصائي اطفال', 'طب الاطفال', 'عيل', 'دكتور عيال', 'حديثي الولاده'],
      en: ['paediatrician', 'pediatrician', 'paediatrics', 'pediatrics', 'child doctor', 'kids doctor', 'children'],
      fr: ['pediatre', 'pediatrie', 'enfants', 'enfant'],
      es: ['pediatra', 'pediatria', 'ninos', 'nino'],
    },
  },
  {
    id: 'specialty:cardiology', kind: 'specialty', labels: { ar: 'القلب', en: 'Cardiology', fr: 'Cardiologie', es: 'Cardiología' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['قلب', 'دكتور قلب', 'طبيب قلب', 'امراض القلب', 'اخصائي قلب', 'قلبيه', 'قلبية'],
      en: ['cardiologist', 'cardiology', 'heart doctor', 'heart', 'cardio'],
      fr: ['cardiologue', 'cardiologie', 'coeur'],
      es: ['cardiologo', 'cardiologia', 'corazon'],
    },
  },
  {
    id: 'specialty:orthopaedics', kind: 'specialty', labels: { ar: 'العظام', en: 'Orthopaedics', fr: 'Orthopédie', es: 'Ortopedia' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['عظام', 'دكتور عظام', 'طبيب عظام', 'جراحة العظام', 'مفاصل', 'كسور'],
      en: ['orthopaedic', 'orthopedic', 'orthopaedics', 'orthopedics', 'orthopedist', 'bone doctor', 'bones', 'ortho'],
      fr: ['orthopediste', 'orthopedie', 'os'],
      es: ['ortopedista', 'ortopedia', 'traumatologo', 'huesos'],
    },
  },
  {
    id: 'specialty:obgyn', kind: 'specialty', labels: { ar: 'النساء والتوليد', en: 'Obstetrics and gynaecology', fr: 'Gynécologie-obstétrique', es: 'Ginecología y obstetricia' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['نساء وتوليد', 'نسا وتوليد', 'دكتور نسا', 'دكتوره نسا', 'نساء', 'نسا', 'توليد', 'حمل ومتابعه', 'متابعه حمل'],
      en: ['gynaecologist', 'gynecologist', 'gynaecology', 'gynecology', 'obgyn', 'ob gyn', 'obstetrician', 'obstetrics', 'womens health', 'pregnancy care'],
      fr: ['gynecologue', 'gynecologie', 'obstetricien', 'sage femme'],
      es: ['ginecologo', 'ginecologia', 'obstetra', 'embarazo'],
    },
  },
  {
    id: 'specialty:ent', kind: 'specialty', labels: { ar: 'الأنف والأذن والحنجرة', en: 'Ear, nose and throat', fr: 'ORL', es: 'Otorrinolaringología' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['انف واذن وحنجره', 'انف واذن', 'اذن وحنجره', 'دكتور انف واذن', 'لوزتين', 'جيوب انفيه'],
      en: ['ent', 'ear nose throat', 'ear nose and throat', 'otolaryngologist', 'otolaryngology'],
      fr: ['orl', 'oto rhino', 'oto rhino laryngologiste'],
      es: ['otorrinolaringologo', 'otorrino', 'orl'],
    },
  },
  {
    id: 'specialty:ophthalmology', kind: 'specialty', labels: { ar: 'العيون', en: 'Ophthalmology', fr: 'Ophtalmologie', es: 'Oftalmología' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['عيون', 'عين', 'دكتور عيون', 'طبيب عيون', 'رمد', 'نظر', 'ليزك'],
      en: ['ophthalmologist', 'ophthalmology', 'eye doctor', 'eyes', 'eye clinic', 'optometrist'],
      fr: ['ophtalmologue', 'ophtalmologie', 'yeux'],
      es: ['oftalmologo', 'oftalmologia', 'ojos'],
    },
    ambiguous: [{ term: 'عين', alsoReads: 'given name or place name (Ain)' }],
  },
  {
    id: 'specialty:physiotherapy', kind: 'specialty', labels: { ar: 'العلاج الطبيعي', en: 'Physiotherapy', fr: 'Kinésithérapie', es: 'Fisioterapia' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['علاج طبيعي', 'علاج طبيعى', 'اخصائي علاج طبيعي', 'فيزيو', 'تاهيل'],
      en: ['physiotherapist', 'physiotherapy', 'physio', 'physical therapy', 'physical therapist'],
      fr: ['kinesitherapeute', 'kinesitherapie', 'kine', 'physiotherapeute'],
      es: ['fisioterapeuta', 'fisioterapia', 'kinesiologo'],
    },
  },
  {
    id: 'specialty:internal_medicine', kind: 'specialty', labels: { ar: 'الباطنة', en: 'Internal medicine', fr: 'Médecine interne', es: 'Medicina interna' }, reviewState: 'REVIEW_PENDING',
    terms: {
      ar: ['باطنه', 'باطنة', 'دكتور باطنه', 'امراض باطنه', 'باطني', 'سكر وغدد', 'غدد صماء'],
      en: ['internist', 'internal medicine', 'general physician', 'general practitioner', 'gp'],
      fr: ['medecine interne', 'interniste', 'generaliste', 'medecin generaliste'],
      es: ['medicina interna', 'internista', 'medico general', 'medicina general'],
    },
  },
  // ── facility kinds and services
  {
    id: 'facility:laboratory', kind: 'facilityKind', labels: { ar: 'معمل تحاليل', en: 'Laboratory', fr: 'Laboratoire', es: 'Laboratorio' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['معمل', 'معمل تحاليل', 'تحاليل', 'مختبر', 'تحليل'], en: ['lab', 'laboratory', 'blood test', 'blood tests', 'lab tests', 'medical lab'], fr: ['laboratoire', 'analyses', 'analyse de sang', 'prise de sang'], es: ['laboratorio', 'analisis', 'analisis de sangre', 'analisis clinicos'] },
  },
  {
    id: 'facility:radiology', kind: 'facilityKind', labels: { ar: 'مركز أشعة', en: 'Radiology centre', fr: 'Centre de radiologie', es: 'Centro de radiología' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['اشعه', 'مركز اشعه', 'مركز اشعة', 'اشعة', 'رنين', 'اشعه مقطعيه', 'سونار'], en: ['radiology', 'imaging', 'xray', 'x ray', 'imaging centre', 'scan centre'], fr: ['radiologie', 'imagerie', 'radio', 'centre de radiologie'], es: ['radiologia', 'imagenes', 'rayos x', 'centro de radiologia'] },
  },
  {
    id: 'service:cbc', kind: 'service', labels: { ar: 'صورة دم كاملة (CBC)', en: 'Complete blood count (CBC)', fr: 'Numération formule sanguine (NFS)', es: 'Hemograma completo' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['صوره دم كامله', 'صورة دم', 'صورة دم كاملة', 'تحليل صورة دم', 'سي بي سي', 'تحليل cbc'], en: ['cbc', 'c b c', 'complete blood count', 'full blood count', 'fbc', 'blood count', 'hemogram'], fr: ['nfs', 'numeration formule sanguine', 'hemogramme', 'formule sanguine'], es: ['hemograma', 'hemograma completo', 'recuento sanguineo', 'biometria hematica'] },
  },
  {
    id: 'service:mri', kind: 'service', labels: { ar: 'رنين مغناطيسي', en: 'MRI', fr: 'IRM', es: 'Resonancia magnética' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['رنين مغناطيسي', 'رنين', 'ام ار اي', 'اشعه رنين'], en: ['mri', 'magnetic resonance', 'm r i'], fr: ['irm', 'imagerie par resonance magnetique'], es: ['resonancia magnetica', 'resonancia', 'rm'] },
  },
  // ── intents and accessibility
  {
    id: 'intent:home_service', kind: 'intent', labels: { ar: 'زيارة منزلية', en: 'Home service', fr: 'À domicile', es: 'A domicilio' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['زياره منزليه', 'زيارة منزلية', 'في البيت', 'بيتي', 'منزلي', 'تمريض منزلي', 'خدمه منزليه', 'كشف منزلي', 'كشف في البيت'], en: ['home visit', 'home service', 'at home', 'home care', 'house call', 'home nursing'], fr: ['a domicile', 'visite a domicile', 'soins a domicile'], es: ['a domicilio', 'visita a domicilio', 'atencion a domicilio'] },
  },
  {
    id: 'intent:earliest', kind: 'intent', labels: { ar: 'أقرب موعد', en: 'Earliest available', fr: 'Premier créneau', es: 'Primera cita' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['اقرب موعد', 'النهارده', 'انهارده', 'اليوم', 'فوري', 'دلوقتي'], en: ['earliest', 'soonest', 'today', 'asap', 'now', 'urgent appointment'], fr: ['aujourd hui', 'au plus tot', 'premier creneau', 'des que possible'], es: ['hoy', 'lo antes posible', 'primera cita'] },
  },
  {
    id: 'accessibility:wheelchair', kind: 'accessibility', labels: { ar: 'مدخل لكرسي متحرك', en: 'Wheelchair access', fr: 'Accès fauteuil roulant', es: 'Acceso para silla de ruedas' }, reviewState: 'REVIEW_PENDING',
    terms: { ar: ['كرسي متحرك', 'كراسي متحركه', 'مدخل لذوي الاعاقه', 'ذوي الهمم'], en: ['wheelchair', 'wheelchair access', 'accessible', 'step free'], fr: ['fauteuil roulant', 'accessible pmr', 'pmr'], es: ['silla de ruedas', 'acceso para silla de ruedas', 'accesible'] },
  },
];

export const SPONSOR_LABEL = { ar: 'إعلان ممول', en: 'Sponsored', fr: 'Sponsorisé', es: 'Patrocinado' } as const;
export const SPONSOR_LABEL_REVIEW = 'REVIEW_PENDING';
