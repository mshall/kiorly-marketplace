import { foldLatin, unifyHyphens } from '@kiorly/platform/common/latin-fold';

/**
 * French and Spanish names that visitors and links use for a canonical URL segment (KIORLY_I18N_FR_ES, W2-MP-ROUTES). Slugs are language-neutral (`cardiology`, `cairo`, the same
 * under /ar, /en, /fr and /es), so these tables are INBOUND ONLY: `/fr/eg/doctors/Cardiologie/Le-Caire` answers ONE 301 to `/fr/eg/doctors/cardiology/cairo`. They are lookup keys, never
 * displayed text and never new URLs, so they need no native review; a wrong alias can only cause a redirect to a real page of the same name. Keys are written naturally and folded at load.
 */
export const SPECIALTY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  dermatology: ['dermatologie', 'dermatología', 'dermatologia'],
  paediatrics: ['pédiatrie', 'pediatrie', 'pediatría', 'pediatria'],
  obgyn: ['gynécologie', 'gynecologie', 'obstétrique', 'ginecología', 'ginecologia', 'obstetricia'],
  orthopaedics: ['orthopédie', 'orthopedie', 'traumatologie', 'ortopedia', 'traumatología'],
  ent: ['orl', 'otorhinolaryngologie', 'otorrinolaringología', 'otorrinolaringologia', 'otorrino'],
  internal_medicine: ['médecine interne', 'medecine interne', 'medicina interna'],
  cardiology: ['cardiologie', 'cardiología', 'cardiologia'],
  psychiatry: ['psychiatrie', 'psiquiatría', 'psiquiatria'],
  ophthalmology: ['ophtalmologie', 'oftalmología', 'oftalmologia'],
  urology: ['urologie', 'urología', 'urologia'],
  dentistry: ['dentisterie', 'dentiste', 'dentaire', 'odontología', 'odontologia', 'dentista', 'dental'],
  allergy_immunology: ['allergologie', 'immunologie', 'alergología', 'alergologia', 'inmunología'],
  anesthesiology: ['anesthésie', 'anesthesie', 'anesthésiologie', 'anestesia', 'anestesiología'],
  audiology: ['audiologie', 'audiología', 'audiologia', 'orthophonie', 'logopedia'],
  cardiothoracic_surgery: ['chirurgie cardiothoracique', 'cirugía cardiotorácica', 'cirugia cardiotoracica'],
  diabetes_endocrinology: ['diabétologie', 'endocrinologie', 'endocrinología', 'endocrinologia', 'diabetología'],
  emergency_medicine: ['médecine d urgence', 'urgences', 'medicina de urgencias', 'urgencias'],
  family_medicine: ['médecine familiale', 'médecine générale', 'medecine generale', 'medicina familiar', 'medicina general'],
  gastroenterology: ['gastro-entérologie', 'gastroentérologie', 'gastroenterologie', 'gastroenterología', 'gastroenterologia'],
  general_surgery: ['chirurgie générale', 'chirurgie generale', 'cirugía general', 'cirugia general'],
  geriatrics: ['gériatrie', 'geriatrie', 'geriatría', 'geriatria'],
  haematology: ['hématologie', 'hematologie', 'hematología', 'hematologia'],
  infectious_diseases: ['maladies infectieuses', 'infectiologie', 'enfermedades infecciosas', 'infectología'],
  nephrology: ['néphrologie', 'nephrologie', 'nefrología', 'nefrologia'],
  neurology: ['neurologie', 'neurología', 'neurologia'],
  neurosurgery: ['neurochirurgie', 'neurocirugía', 'neurocirugia'],
  nutrition: ['diététique', 'dietetique', 'nutrición', 'nutricion', 'dietética'],
  oncology: ['oncologie', 'oncología', 'oncologia'],
  pain_management: ['algologie', 'traitement de la douleur', 'manejo del dolor', 'unidad del dolor'],
  physiotherapy: ['kinésithérapie', 'kinesitherapie', 'physiothérapie', 'fisioterapia'],
  plastic_surgery: ['chirurgie plastique', 'chirurgie esthétique', 'cirugía plástica', 'cirugia plastica', 'cirugía estética'],
  pulmonology: ['pneumologie', 'neumología', 'neumologia'],
  radiology: ['radiologie', 'radiología', 'radiologia', 'imagerie'],
  rheumatology: ['rhumatologie', 'reumatología', 'reumatologia'],
  sports_medicine: ['médecine du sport', 'medecine du sport', 'medicina deportiva', 'medicina del deporte'],
  vascular_surgery: ['chirurgie vasculaire', 'cirugía vascular', 'cirugia vascular'],
};

export const PLACE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  cairo: ['le caire', 'caire', 'el cairo', 'el caire'],
  giza: ['gizeh', 'guiza', 'guizeh', 'gizé'],
  alexandria: ['alexandrie', 'alejandría', 'alejandria'],
  'sharm-el-sheikh': ['charm el-cheikh', 'charm el cheikh', 'sharm el sheij'],
  'south-sinai': ['sinaï du sud', 'sinai du sud', 'sinaí del sur', 'sinai del sur'],
  luxor: ['louxor'],
  aswan: ['assouan', 'asuán', 'asuan'],
  'port-said': ['port-saïd', 'puerto said', 'puerto saíd'],
  'nasr-city': ['ville de nasr', 'madinat nasr', 'ciudad nasr'],
  'new-cairo': ['nouveau caire', 'le nouveau caire', 'nuevo cairo', 'el nuevo cairo'],
  'sheikh-zayed': ['cheikh zayed', 'sheij zayed', 'jeque zayed'],
  '6th-of-october': ['6 octobre', '6 de octubre', 'six octobre', 'ville du 6 octobre'],
  downtown: ['centre-ville', 'centre ville', 'centro de la ciudad'],
  'fifth-settlement': ['cinquième colonie', 'cinquieme colonie', 'quinta colonia'],
};

/** Key used for alias lookup: accent, apostrophe and ligature fold, hyphens and underscores as spaces, single spaces. */
export const aliasKey = (s: string): string => unifyHyphens(foldLatin(s)).replace(/[_\s]+/g, ' ').trim();

const build = (t: Readonly<Record<string, readonly string[]>>): Map<string, string> => {
  const m = new Map<string, string>();
  for (const [seg, list] of Object.entries(t)) for (const a of list) m.set(aliasKey(a), seg.replace(/_/g, '-'));
  return m;
};
export const SPECIALTY_BY_ALIAS = build(SPECIALTY_ALIASES);
export const PLACE_BY_ALIAS = build(PLACE_ALIASES);
