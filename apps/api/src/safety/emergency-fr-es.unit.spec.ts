import { detectEmergency, EMERGENCY_GUIDANCE } from '@kiorly/platform/safety/safety-public';
import { EMERGENCY_CATEGORIES, EMERGENCY_LEXICON_STATUS, EMERGENCY_TERMS_ES, EMERGENCY_TERMS_FR } from '@kiorly/platform/safety/emergency';
import { normalizeText } from '@kiorly/platform/safety/text';
import { classify, route } from '../care-hub/care-hub.core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * KIORLY_I18N_FR_ES W2-MP-SAFETY: French and Spanish emergency keyword lists (ADR-025 safety control, never a flag).
 * STATUS NEEDS_HUMAN, tier T3: these tests prove the software behaviour only (FIXTURE_TESTED). They are not clinical approval.
 */
describe('emergency detection in French', () => {
  it.each([
    ["J'ai une douleur thoracique depuis une heure", 'CHEST_PAIN'], ['douleur dans la poitrine, très forte', 'CHEST_PAIN'], ["je crois que c'est une crise cardiaque", 'CHEST_PAIN'], ['mon père a un infarctus', 'CHEST_PAIN'],
    ['Je ne peux pas respirer', 'BREATHING'], ["mon enfant ne respire plus", 'BREATHING'], ["j'étouffe", 'BREATHING'], ['difficulté à respirer depuis ce matin', 'BREATHING'], ["il y a un manque d'air", 'BREATHING'],
    ['elle a fait un AVC', 'STROKE'], ['accident vasculaire cérébral', 'STROKE'], ['son visage qui tombe et la parole confuse', 'STROKE'],
    ['il a perdu connaissance', 'CONSCIOUSNESS'], ['elle est inconsciente', 'CONSCIOUSNESS'], ['il ne répond pas', 'CONSCIOUSNESS'],
    ['hémorragie après la chute', 'BLEEDING'], ['saignement abondant', 'BLEEDING'], ["le saignement ne s'arrête pas de saigner", 'BLEEDING'],
    ["crise d'épilepsie", 'SEIZURE'], ['convulsions chez mon bébé', 'SEIZURE'],
    ['overdose de médicaments', 'POISONING'], ['intoxication', 'POISONING'], ["il a avalé du poison", 'POISONING'],
    ['je veux mourir', 'SELF_HARM'], ["j'ai des idées suicidaires", 'SELF_HARM'], ["envie d'en finir", 'SELF_HARM'],
    ['choc anaphylactique', 'ANAPHYLAXIS'], ['sa gorge qui gonfle après la piqûre', 'ANAPHYLAXIS'], ['réaction allergique grave', 'ANAPHYLAXIS'],
  ])('%s -> emergency %s', (text, category) => {
    const r = detectEmergency(text);
    expect(r.emergency).toBe(true);
    expect(r.categories).toContain(category);
    expect(JSON.stringify(r)).not.toContain(text); // categories only, never the typed text
  });

  it('matches with or without accents, with straight or curly apostrophes, in upper case, with hyphens and with ligatures', () => {
    for (const t of ['douleur thoracique', 'DOULEUR THORACIQUE', 'douleur thoracique!!', 'Douleur  Thoracique ?']) expect(detectEmergency(t).categories).toContain('CHEST_PAIN');
    for (const t of ["j'étouffe", 'j’étouffe', 'jetouffe', "J'ETOUFFE", 'jʼétouffe', "j'etouffe"]) expect(detectEmergency(t).categories).toContain('BREATHING');
    for (const t of ["manque d'air", 'manque d’air', 'manque dair']) expect(detectEmergency(t).categories).toContain('BREATHING');
    for (const t of ['hémorragie', 'hemorragie', 'HÉMORRAGIE']) expect(detectEmergency(t).categories).toContain('BLEEDING');
    for (const t of ['œdème de Quincke', 'oedeme de quincke', 'angio-œdème', 'angio oedeme']) expect(detectEmergency(t).categories).toContain('ANAPHYLAXIS');
    for (const t of ['évanoui', 'evanoui', 'ÉVANOUI']) expect(detectEmergency(t).categories).toContain('CONSCIOUSNESS');
    for (const t of ['arrêt cardiaque', 'arret cardiaque']) expect(detectEmergency(t).categories).toContain('CHEST_PAIN');
  });

  it.each(['je cherche un dermatologue au Caire', 'prendre rendez-vous avec un cardiologue', 'mal de dos', 'quels sont vos horaires', 'un médecin généraliste près de chez moi', 'mal au cœur après le voyage en bateau'])('%s -> not an emergency', (t) => {
    expect(detectEmergency(t).emergency).toBe(false);
  });
});

describe('emergency detection in Spanish', () => {
  it.each([
    ['Tengo un dolor de pecho muy fuerte', 'CHEST_PAIN'], ['dolor en el pecho desde hace una hora', 'CHEST_PAIN'], ['creo que es un infarto', 'CHEST_PAIN'], ['ataque al corazón', 'CHEST_PAIN'], ['me duele el pecho', 'CHEST_PAIN'],
    ['No puedo respirar', 'BREATHING'], ['mi hijo no respira', 'BREATHING'], ['me falta el aire', 'BREATHING'], ['dificultad para respirar', 'BREATHING'], ['me ahogo', 'BREATHING'],
    ['derrame cerebral', 'STROKE'], ['mi madre tuvo un ictus', 'STROKE'], ['boca torcida y habla arrastrada', 'STROKE'], ['accidente cerebrovascular', 'STROKE'],
    ['se desmayó', 'CONSCIOUSNESS'], ['perdió el conocimiento', 'CONSCIOUSNESS'], ['está inconsciente', 'CONSCIOUSNESS'], ['no reacciona', 'CONSCIOUSNESS'],
    ['hemorragia', 'BLEEDING'], ['sangrado abundante', 'BLEEDING'], ['no para de sangrar', 'BLEEDING'],
    ['ataque epiléptico', 'SEIZURE'], ['convulsiones', 'SEIZURE'], ['crisis epiléptica', 'SEIZURE'],
    ['sobredosis', 'POISONING'], ['envenenamiento', 'POISONING'], ['intoxicación', 'POISONING'],
    ['quiero morir', 'SELF_HARM'], ['quiero quitarme la vida', 'SELF_HARM'], ['pensamientos suicidas', 'SELF_HARM'], ['me quiero matar', 'SELF_HARM'],
    ['anafilaxia', 'ANAPHYLAXIS'], ['reacción alérgica grave', 'ANAPHYLAXIS'], ['hinchazón de garganta', 'ANAPHYLAXIS'], ['se me cierra la garganta', 'ANAPHYLAXIS'],
  ])('%s -> emergency %s', (text, category) => {
    const r = detectEmergency(text);
    expect(r.emergency).toBe(true);
    expect(r.categories).toContain(category);
    expect(JSON.stringify(r)).not.toContain(text);
  });

  it('matches with or without accents and the n with tilde, in upper case, and with curly or straight punctuation', () => {
    for (const t of ['dolor torácico', 'dolor toracico', 'DOLOR TORÁCICO']) expect(detectEmergency(t).categories).toContain('CHEST_PAIN');
    for (const t of ['hacerme daño', 'hacerme dano', 'HACERME DAÑO']) expect(detectEmergency(t).categories).toContain('SELF_HARM');
    for (const t of ['no puedo respirar', 'No puedo respirar!!', '¿No puedo respirar?', 'no  puedo   respirar']) expect(detectEmergency(t).categories).toContain('BREATHING');
    for (const t of ['reacción alérgica grave', 'reaccion alergica grave']) expect(detectEmergency(t).categories).toContain('ANAPHYLAXIS');
    for (const t of ['se desmayó', 'se desmayo', 'ME DESMAYÉ', 'me desmaye']) expect(detectEmergency(t).categories).toContain('CONSCIOUSNESS');
    for (const t of ['pérdida de conocimiento', 'perdida de conocimiento']) expect(detectEmergency(t).categories).toContain('CONSCIOUSNESS');
    expect(detectEmergency('el niño no respira').categories).toContain('BREATHING'); // n with tilde elsewhere in the sentence
    expect(detectEmergency('el nino no respira').categories).toContain('BREATHING');
  });

  it.each(['busco un dermatólogo en El Cairo', 'quiero pedir una cita con un cardiólogo', 'dolor de espalda', 'horario de la clínica', 'mi niño tiene que ir al dentista', 'necesito una receta'])('%s -> not an emergency', (t) => {
    expect(detectEmergency(t).emergency).toBe(false);
  });
});

describe('detection can only widen (ADR-025): the Arabic and English behaviour is unchanged', () => {
  it.each([
    ['I have severe chest pain', 'CHEST_PAIN'], ["can't breathe", 'BREATHING'], ['can’t breathe', 'BREATHING'], ["can't breathe!", 'BREATHING'], ['my father had a stroke', 'STROKE'], ['she is unconscious', 'CONSCIOUSNESS'],
    ['severe bleeding after fall', 'BLEEDING'], ['seizure', 'SEIZURE'], ['overdose of pills', 'POISONING'], ['I want to die', 'SELF_HARM'], ['anaphylaxis', 'ANAPHYLAXIS'],
    ['ألم في الصدر', 'CHEST_PAIN'], ['مش قادر اتنفس', 'BREATHING'], ['سكتة دماغية', 'STROKE'], ['فقدان الوعي', 'CONSCIOUSNESS'], ['نزيف شديد', 'BLEEDING'], ['تشنجات', 'SEIZURE'], ['تسمم', 'POISONING'], ['عايز اموت', 'SELF_HARM'], ['حساسية شديدة', 'ANAPHYLAXIS'],
  ])('%s still -> %s', (text, category) => expect(detectEmergency(text).categories).toContain(category));

  it('every phrase of the original lists is still found after the normalisation widening (a monotone fold)', () => {
    // the original Arabic and English phrases, copied verbatim from the pre-widening source; each must still detect itself
    const original = ['chest pain', 'heart attack', 'crushing chest', 'الم في الصدر', 'نوبه قلبيه', 'cant breathe', "can't breathe", 'cannot breathe', 'shortness of breath', 'choking', 'stopped breathing', 'مش قادر اتنفس', 'اختناق', 'stroke', 'face drooping',
      'slurred speech', 'سكته دماغيه', 'unconscious', 'passed out', 'not responding', 'فقدان الوعي', 'اغماء', 'severe bleeding', 'نزيف حاد', 'seizure', 'convulsion', 'تشنجات', 'overdose', 'poisoning', 'تسمم', 'suicide', 'kill myself', 'want to die', 'انتحار',
      'anaphylaxis', 'throat swelling', 'تورم الحلق'];
    for (const p of original) expect(detectEmergency(p).emergency).toBe(true);
  });

  it('the normalisation keeps the Arabic folds and adds the Latin ones', () => {
    expect(normalizeText('أَلَم في الصَّدر')).toBe('الم في الصدر');
    expect(normalizeText('Hôpital Saint-Joseph, l’Œuvre')).toBe('hopital saint joseph, loeuvre');
    expect(normalizeText('Niño  ÁÉÍÓÚ ñ')).toBe('nino aeiou n');
    expect(normalizeText('مؤسسة ئ')).toBe('موسسه ي'); // hamza carriers fold to their base letter
    expect(normalizeText('٠١٢ ۰۱۲')).toBe('012 012');
  });

  it('a French or Spanish emergency is also an emergency for the care hub: it can never be routed as an ordinary request', () => {
    expect(route('douleur thoracique').emergency).toBe(true);
    expect(route('no puedo respirar')).toEqual({ intent: 'EMERGENCY', route: null, emergency: true });
    expect(classify('BOOKING_PROBLEM', "j'étouffe depuis ce matin")).toMatchObject({ lane: 'CLINICAL_SAFETY', severity: 'CRITICAL', emergency: true });
    expect(classify('OTHER', 'me quiero matar')).toMatchObject({ lane: 'CLINICAL_SAFETY', severity: 'CRITICAL', emergency: true });
  });
});

describe('care hub routing words in French and Spanish (additive; a clinical question keeps priority)', () => {
  it.each([
    ['je veux un remboursement', 'PAYMENTS'], ['quiero un reembolso', 'PAYMENTS'], ['ma facture', 'PAYMENTS'], ['mi factura', 'PAYMENTS'],
    ['mon assurance', 'INSURANCE'], ['mi seguro', 'INSURANCE'], ['mes résultats', 'RESULTS'], ['mis resultados', 'RESULTS'], ['mon ordonnance', 'PRESCRIPTIONS'], ['mi receta', 'PRESCRIPTIONS'],
    ['annuler mon rendez-vous', 'APPOINTMENTS'], ['quiero cancelar mi cita', 'APPOINTMENTS'], ['ma famille', 'FAMILY'], ['mi familia', 'FAMILY'], ['trouver un docteur', 'FIND_CARE'], ['buscar un médico', 'FIND_CARE'],
    ['dois-je arrêter mon médicament', 'CLINICAL_QUESTION'], ['debo dejar mi medicina', 'CLINICAL_QUESTION'], ["j'ai de la fièvre", 'CLINICAL_QUESTION'], ['tengo fiebre', 'CLINICAL_QUESTION'],
  ])('%s -> %s', (text, intent) => expect(route(text).intent).toBe(intent));
  it('unknown text still routes nowhere', () => { expect(route('bonjour').intent).toBe('UNKNOWN'); expect(route('hola').intent).toBe('UNKNOWN'); });
});

describe('lexicon status and guidance wording', () => {
  it('every language is recorded as NEEDS_HUMAN, tier T3; nothing is approved by code', () => {
    for (const l of ['ar', 'en', 'fr', 'es'] as const) expect(EMERGENCY_LEXICON_STATUS[l]).toMatchObject({ status: 'NEEDS_HUMAN', tier: 'T3' });
    expect(EMERGENCY_LEXICON_STATUS.fr.approver).toMatch(/CMO/);
    expect(EMERGENCY_LEXICON_STATUS.es.approver).toMatch(/native clinical reviewer/);
  });
  it('the French and Spanish lists use only the known category codes, have no duplicates after normalisation and no entry shorter than 3 characters', () => {
    for (const lex of [EMERGENCY_TERMS_FR, EMERGENCY_TERMS_ES]) {
      for (const [cat, list] of Object.entries(lex)) {
        expect(EMERGENCY_CATEGORIES).toContain(cat);
        const norm = list.map(normalizeText);
        expect(new Set(norm).size).toBe(norm.length);
        for (const t of norm) expect(t.length).toBeGreaterThanOrEqual(3);
      }
      expect(Object.keys(lex).sort()).toEqual([...EMERGENCY_CATEGORIES].sort()); // every category is covered in every language
    }
  });
  it('the guidance carries the same number 123 in every language, flagged for human approval', () => {
    expect(EMERGENCY_GUIDANCE.number).toBe('123');
    expect(EMERGENCY_GUIDANCE.bookingBlocked).toBe(true);
    for (const m of [EMERGENCY_GUIDANCE.messageEn, EMERGENCY_GUIDANCE.messageAr, EMERGENCY_GUIDANCE.messageFr, EMERGENCY_GUIDANCE.messageEs]) { expect(m).toContain('NEEDS_HUMAN_APPROVAL'); expect(m).toContain('123'); }
  });
  it('is robust to hostile input', () => {
    expect(detectEmergency(null).emergency).toBe(false);
    expect(detectEmergency(undefined).emergency).toBe(false);
    expect(detectEmergency('').emergency).toBe(false);
    expect(detectEmergency('\u0000'.repeat(50) + 'x'.repeat(100_000)).emergency).toBe(false);
    expect(detectEmergency('__proto__ constructor').emergency).toBe(false);
  });
});

describe('the web search entry point carries the same French and Spanish phrases as the server', () => {
  it('every server term is covered by a web phrase (the web list may be broader, never narrower)', () => {
    const src = readFileSync(resolve(__dirname, '../../../web/src/lib/searchIntent.ts'), 'utf8');
    const block = /EMERGENCY_PHRASES_FR_ES: readonly string\[\] = \[([\s\S]*?)\n\];/.exec(src)![1]!;
    const web = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => normalizeText(m[1]!));
    expect(web.length).toBeGreaterThan(100);
    const missing: string[] = [];
    for (const lex of [EMERGENCY_TERMS_FR, EMERGENCY_TERMS_ES]) for (const list of Object.values(lex)) for (const t of list) { const n = normalizeText(t); if (!web.some((p) => n.includes(p))) missing.push(t); }
    expect(missing).toEqual([]);
  });
});
