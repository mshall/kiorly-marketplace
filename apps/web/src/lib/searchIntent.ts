/**
 * Search intent (Depth Master 05): turns a typed Egyptian-Arabic / English request into visible, editable chips and structured search params.
 * Pure and local: the typed words never leave the browser from here; only the resulting structured filters (and any unmatched residual words) are used as the search.
 * It never infers a diagnosis, never infers a gender from the generic "دكتور", and never assumes insurance coverage (the insurance chip is explicitly unverified).
 */
import type { SearchParams } from "@/api/types";
import { isEmergencyQuery } from "@/lib/emergency";
import { toQuery } from "@/lib/searchParams";

/**
 * French and Spanish emergency phrases (KIORLY_I18N_FR_ES, W2-MP-SAFETY). ADDITIVE to `isEmergencyQuery` (Arabic and English, lib/emergency.ts): `isEmergencyAnyLanguage` is true when
 * either says so, so detection can only widen. A safety control, never behind a flag (ADR-025). Mirrors the server lists in apps/api/src/safety/emergency.ts (same phrases, same fold).
 * STATUS: NEEDS_HUMAN, tier T3: the CMO and a native clinical reviewer approve the lists before French or Spanish is offered to patients. Matching is local; the text never leaves the browser.
 */
export const EMERGENCY_PHRASES_FR_ES: readonly string[] = [
  // French
  "douleur thoracique", "douleur dans la poitrine", "douleur à la poitrine", "douleur poitrine", "mal à la poitrine", "mal dans la poitrine", "oppression thoracique", "serrement dans la poitrine", "crise cardiaque", "infarctus", "arrêt cardiaque", "douleur au cœur",
  "ne peux pas respirer", "ne peut pas respirer", "peux plus respirer", "ne respire plus", "ne respire pas", "difficulté à respirer", "difficultés respiratoires", "détresse respiratoire", "souffle court", "manque d'air", "mal à respirer", "j'étouffe", "étouffement", "arrêt respiratoire",
  "avc", "accident vasculaire cérébral", "visage qui tombe", "paralysie soudaine", "bouche de travers", "parole confuse", "perte de connaissance", "perdu connaissance", "évanoui", "évanouissement", "inconscient", "ne répond pas", "syncope",
  "hémorragie", "saignement abondant", "saignement important", "saignement sévère", "saigne beaucoup", "ne s'arrête pas de saigner", "convulsion", "crise convulsive", "crise épileptique", "overdose", "surdose", "intoxication", "empoisonnement", "avalé du poison",
  "suicid", "me tuer", "veux mourir", "envie de mourir", "envie d'en finir", "veux en finir", "en finir avec la vie", "mettre fin à mes jours", "me faire du mal", "automutilation", "crise d'épilepsie", "œdème de quincke", "angio-œdème", "poitrine qui serre", "douleur écrasante", "peut plus respirer", "saignement grave", "saignement massif", "saigne abondamment", "perd beaucoup de sang", "intoxiqué", "empoisonné", "inconsciente", "évanouie", "visage paralysé", "paralysie du visage", "troubles de la parole", "difficulté à parler", "perte de la parole", "anaphylaxie", "choc anaphylactique", "réaction allergique grave", "gorge qui gonfle", "gonflement de la gorge", "gonflement de la langue",
  // Spanish
  "dolor de pecho", "dolor en el pecho", "dolor fuerte en el pecho", "dolor intenso en el pecho", "dolor torácico", "dolor opresivo", "opresión en el pecho", "presión en el pecho", "me duele el pecho", "infarto", "ataque al corazón", "ataque cardíaco", "paro cardíaco",
  "no puedo respirar", "no puede respirar", "no respira", "dificultad para respirar", "dificultad respiratoria", "falta de aire", "me falta el aire", "me cuesta respirar", "me ahogo", "ahogo", "asfixia", "paro respiratorio",
  "derrame cerebral", "accidente cerebrovascular", "ictus", "cara caída", "boca torcida", "habla arrastrada", "parálisis repentina", "perdió el conocimiento", "pérdida de conocimiento", "sin conocimiento", "desmayo", "se desmayó", "no responde", "no reacciona",
  "hemorragia", "sangrado abundante", "sangrado severo", "sangrado fuerte", "sangra mucho", "no para de sangrar", "convulsión", "ataque epiléptico", "crisis epiléptica", "sobredosis", "envenenamiento", "intoxicación", "tragó veneno",
  "quitarme la vida", "quiero morir", "quiero morirme", "ganas de morir", "no quiero vivir", "matarme", "me quiero matar", "autolesión", "terminar con mi vida", "ataque de epilepsia", "crisis convulsiva", "sangrado intenso", "sangrado profuso", "no deja de sangrar", "pierde mucha sangre", "se me cierra la garganta", "lengua hinchada", "hinchazón de la lengua", "shock anafiláctico", "reacción alérgica severa", "embolia cerebral", "cara torcida", "dificultad para hablar", "no puedo hablar", "parálisis facial", "pérdida repentina del habla", "síncope", "desmayado", "desmayada", "me desmayé", "desvanecimiento", "intoxicado", "envenenado", "tragó veneno", "ingirió veneno", "sin aliento", "me cuesta respirar", "respiro mal", "dificultad respiratoria", "se está ahogando", "dejó de respirar", "ataque epiléptico", "acabar con mi vida", "hacerme daño", "anafilaxia", "choque anafiláctico", "reacción alérgica grave", "hinchazón de garganta", "garganta hinchada", "angioedema",
  // parity with the server lists (apps/api/src/safety/emergency.ts), kept in step by a server unit test
  "essoufflement", "respire mal", "s'étouffe", "sans connaissance", "ne réagit pas", "saignement qui ne s'arrête pas", "ingéré du poison", "réaction allergique sévère", "langue qui gonfle", "dolor agudo en el pecho", "duele mucho el pecho", "dolor en el corazón", "cuesta respirar", "perdí el conocimiento", "pérdida del conocimiento", "sangrando mucho", "sangrado que no para", "tomó veneno",
];
/** The same fold the server uses: lower case, accents, the Spanish n with tilde, ligatures and every apostrophe removed, hyphens as spaces, single spaces. Only ever widens a match (both sides are folded). */
const foldLatin = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/ß/g, "ss").replace(/['‘’ʼ`´]/g, "").replace(/[‐-―−-]/g, " ").replace(/\s+/g, " ").trim();
const FOLDED_EMERGENCY = EMERGENCY_PHRASES_FR_ES.map(foldLatin);
export const isEmergencyQueryFrEs = (q: string): boolean => { const t = ` ${foldLatin(q).replace(/[.,!?;:]/g, " ").replace(/\s+/g, " ")} `; return FOLDED_EMERGENCY.some((p) => t.includes(p)); };
/** Arabic, English, French and Spanish: true when any list matches. The emergency test the search entry point uses. */
export const isEmergencyAnyLanguage = (q: string): boolean => isEmergencyQuery(q) || isEmergencyQueryFrEs(q);

export type IntentKind = "specialty" | "gender" | "area" | "maxFee" | "when" | "home" | "insurance" | "openNow" | "vertical";
export type Vertical = "lab" | "imaging" | "pharmacy";
/** A word that names more than one specialty. Carried in the URL as a closed key, never as free text. */
export type AskKey = "brain" | "spine";
export const ASK_OPTIONS: Record<AskKey, string[]> = { brain: ["neurology", "neurosurgery"], spine: ["orthopaedics", "neurosurgery"] };
export interface IntentChip { id: string; kind: IntentKind; value: string | number; /** false = shown for the user's information only: not applied as a filter and never presented as verified. */ applied: boolean }
export interface ParsedIntent {
  chips: IntentChip[];
  /** Structured filters to merge into the search params. */
  params: Partial<SearchParams>;
  vertical?: Vertical;
  /** Words that matched nothing: they stay as the free-text query. */
  residual: string;
  /** More than one reading is possible: the UI asks instead of guessing. */
  ambiguity?: { kind: "specialty"; key: AskKey; options: string[] };
}

/** Arabic normalisation shared by every matcher: diacritics and tatweel out, alef/ya/ta-marbuta unified, Arabic-Indic and Persian digits to Western, lower case, single spaces. */
export function normalizeArabic(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[؟?!،,.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const n = normalizeArabic;
/** Match a whole word (optionally with the attached article ال / prefix و ب ل) so "جلد" does not match inside an unrelated word. */
const word = (alts: string[]) => new RegExp(`(?:^| )(?:ال|وال|بال|لل|و|ب|ل)?(?:${alts.map(n).join("|")})(?= |$)`, "u");

// ── specialty synonyms (Egyptian + MSA + English + common transliteration) ──
const SPECIALTIES: [code: string, alts: string[]][] = [
  ["dermatology", ["جلديه", "جلد", "بشره", "derma", "dermatology", "skin"]],
  ["orthopaedics", ["عظام", "عضم", "ortho", "orthopedic", "orthopaedic", "bones"]],
  ["paediatrics", ["اطفال", "طفل", "عيال", "اطفالي", "pediatric", "paediatric", "pediatrics", "kids"]],
  ["obgyn", ["نساء وتوليد", "نسا وولاده", "نسا", "نساء", "ولاده", "obgyn", "gynecology", "gynaecology"]],
  ["dentistry", ["اسنان", "سنان", "dentist", "dental", "dentistry"]],
  ["ophthalmology", ["عيون", "رمد", "ophthalmology", "eye"]],
  ["cardiology", ["قلب", "cardiology", "heart"]],
  ["ent", ["انف واذن وحنجره", "انف واذن", "انف", "اذن", "حنجره", "ent"]],
  ["urology", ["مسالك بوليه", "مسالك", "urology"]],
  ["psychiatry", ["نفسي", "نفسيه", "psychiatry", "psychiatrist"]],
  ["internal_medicine", ["باطنه", "باطنة", "internal medicine", "internal"]],
  ["neurology", ["مخ واعصاب", "اعصاب", "neurology"]],
  ["diabetes_endocrinology", ["سكر", "غدد صماء", "غدد", "diabetes", "endocrinology"]],
  ["gastroenterology", ["جهاز هضمي", "هضمي", "معده", "gastro", "gastroenterology"]],
  ["pulmonology", ["صدر", "chest", "pulmonology"]],
  ["nutrition", ["تغذيه", "nutrition", "dietitian"]],
  ["physiotherapy", ["علاج طبيعي", "تاهيل", "physio", "physiotherapy"]],
];
const SPECIALTY_RX = SPECIALTIES.map(([code, alts]) => [code, word(alts)] as const);
/** Words that name more than one specialty: ask, do not guess. */
const AMBIGUOUS: [RegExp, AskKey][] = [[word(["مخ"]), "brain"], [word(["عمود فقري", "ظهر", "فقرات"]), "spine"]];

// ── areas the catalogue knows (English value is what the search API matches) ──
const AREAS: [value: string, alts: string[]][] = [
  ["Maadi", ["المعادي", "معادي", "maadi", "el maadi"]],
  ["Nasr City", ["مدينه نصر", "مدينة نصر", "nasr city", "nasr"]],
  ["Mohandessin", ["المهندسين", "مهندسين", "mohandessin", "mohandseen", "mohandiseen"]],
  ["Fifth Settlement", ["التجمع الخامس", "التجمع", "تجمع", "fifth settlement", "5th settlement", "tagamoa", "tagamo3", "new cairo"]],
  ["Heliopolis", ["مصر الجديده", "هليوبوليس", "heliopolis", "masr el gedida"]],
  ["Dokki", ["الدقي", "دقي", "dokki", "dokki"]],
];
const AREA_RX = AREAS.map(([v, alts]) => [v, new RegExp(`(?:^| )(?:في |ب|ف )?(?:${alts.map(n).map((a) => a.replace(/^ال/, "(?:ال)?")).join("|")})(?= |$)`, "u")] as const);

const PRICE_RX = /(?:^| )(?:اقل من|اقل|تحت|لحد|حتي|لغايه|اقصي|under|below|max|less than|<)\s*(\d{2,5})(?:\s*(?:جنيه|جنيها|ج|egp|le|pound|pounds))?(?= |$)/u;
const TODAY = word(["النهارده", "انهارده", "النهاردا", "اليوم", "today", "دلوقتي"]);
const TOMORROW = word(["بكره", "بكرا", "غدا", "تاني يوم", "tomorrow"]);
const THIS_WEEK = word(["الاسبوع ده", "هذا الاسبوع", "الاسبوع", "this week"]);
const FEMALE = word(["دكتوره", "طبيبه", "دكتورات", "doctora", "female doctor", "lady doctor"]);
const HOME = word(["من البيت", "في البيت", "عند البيت", "منزلي", "منزليه", "زياره منزليه", "home", "at home"]);
const INSURANCE = /(?:^| )(?:يقبل |بتقبل |يقبلو |بياخد |يأخذ )?(?:تامينيي?|تامينى|بالتامين|التامين|تامين|insurance|my insurance)(?= |$)/u;
const OPEN_NOW = /(?:^| )(?:مفتوح(?:ه)?|فاتح(?:ه)?|open)(?: دلوقتي| الان| الآن| now)?(?= |$)|(?:^| )(?:دلوقتي|الان|now)(?= |$)/u;

const VERTICALS: [Vertical, RegExp][] = [
  ["pharmacy", word(["صيدليه", "صيدلي", "pharmacy", "chemist"])],
  ["lab", word(["معمل", "معامل", "تحاليل", "تحليل", "lab", "labs", "laboratory", "سحب عينات", "سحب عينه", "سحب دم"])],
  ["imaging", word(["اشعه", "اشعات", "رنين", "سونار", "مقطعيه", "اشعه سينيه", "x-ray", "xray", "mri", "ct", "ultrasound", "radiology"])],
];
const DOCTOR_WORD = word(["دكتور", "دكتوره", "طبيب", "طبيبه", "doctor", "dr"]);

const STOP = new Set(["في", "ف", "من", "عن", "علي", "على", "لي", "ليا", "عايز", "عايزه", "عاوز", "عاوزه", "محتاج", "محتاجه", "ابحث", "دور", "دورلي", "هات", "اي", "اللي", "يقبل", "بتقبل", "مركز", "مكان", "دكتور", "دكتوره", "طبيب", "طبيبه", "doctor", "dr", "a", "an", "the", "in", "for", "to", "with", "who", "accepts", "near", "i", "need", "want", "find", "ال"]);

const take = (s: string, rx: RegExp): { hit: RegExpExecArray | null; rest: string } => {
  const hit = rx.exec(s);
  return hit ? { hit, rest: (s.slice(0, hit.index) + " " + s.slice(hit.index + hit[0].length)).replace(/\s+/g, " ").trim() } : { hit: null, rest: s };
};

/** Parse a free-text request. The input is never stored or sent from here. */
export function parseIntent(input: string): ParsedIntent {
  let s = n(input);
  const chips: IntentChip[] = [];
  const params: Partial<SearchParams> = {};
  let vertical: Vertical | undefined;
  let ambiguity: ParsedIntent["ambiguity"];
  const add = (c: IntentChip) => { if (!chips.some((x) => x.id === c.id)) chips.push(c); };

  // verticals first: "معمل" / "صيدلية" / "مركز أشعة" are not doctor searches
  const hasDoctorWord = DOCTOR_WORD.test(s);
  for (const [v, rx] of VERTICALS) {
    if (v === "imaging" && hasDoctorWord) continue;
    const r = take(s, rx);
    if (r.hit) { vertical = vertical ?? v; s = r.rest; add({ id: `vertical:${v}`, kind: "vertical", value: v, applied: false }); }
  }

  let r: ReturnType<typeof take>;
  if (vertical) { r = take(s, OPEN_NOW); if (r.hit) { s = r.rest; add({ id: "openNow", kind: "openNow", value: "now", applied: false }); } } // "مفتوحة دلوقتي" is opening hours, not a date

  r = take(s, PRICE_RX);
  if (r.hit) { params.maxFee = Number(r.hit[1]); add({ id: "maxFee", kind: "maxFee", value: Number(r.hit[1]), applied: true }); s = r.rest; }

  for (const [rx, days, id] of [[TOMORROW, 3, "tomorrow"], [TODAY, 1, "today"], [THIS_WEEK, 7, "week"]] as const) {
    if (params.availableWithinDays) break;
    r = take(s, rx);
    if (r.hit) { s = r.rest; add({ id: `when:${id}`, kind: "when", value: id, applied: true }); params.availableWithinDays = days; }
  }

  r = take(s, FEMALE);
  if (r.hit) { s = r.rest; params.gender = "F"; add({ id: "gender", kind: "gender", value: "F", applied: true }); }

  r = take(s, INSURANCE);
  if (r.hit) { s = r.rest; add({ id: "insurance", kind: "insurance", value: "unverified", applied: false }); } // never assumed: coverage is checked per provider and plan at booking

  r = take(s, HOME);
  if (r.hit) { s = r.rest; params.serviceLocation = "HOME"; add({ id: "home", kind: "home", value: "HOME", applied: true }); }

  for (const [value, rx] of AREA_RX) {
    r = take(s, rx);
    if (r.hit) { s = r.rest; params.area = value; add({ id: "area", kind: "area", value, applied: true }); break; }
  }

  for (const [rx, key] of AMBIGUOUS) {
    r = take(s, rx);
    if (r.hit) { s = r.rest; ambiguity = { kind: "specialty", key, options: ASK_OPTIONS[key] }; break; }
  }
  if (!ambiguity) {
    for (const [code, rx] of SPECIALTY_RX) {
      r = take(s, rx);
      if (r.hit) { s = r.rest; params.specialty = code; add({ id: "specialty", kind: "specialty", value: code, applied: true }); break; }
    }
  }

  const residual = s.split(" ").filter((w) => w && !STOP.has(w) && !/^(ال|و|ب|ل)$/.test(w)).join(" ");
  return { chips, params, vertical, residual, ambiguity };
}

/** Merge a parsed intent over the current params (structured chips replace the sentence; the residual words stay as the free-text query). */
export function applyIntent(base: SearchParams, p: ParsedIntent): SearchParams {
  const has = (id: string) => p.chips.some((c) => c.id === id);
  return {
    ...base, ...p.params, q: p.residual || undefined, page: 1,
    svc: p.vertical, ins: has("insurance") || undefined, open: has("openNow") || undefined, ask: p.ambiguity?.key,
  };
}

/** Chips that describe the CURRENT params, so a reload or a shared link shows the same chips. */
export function chipsFromParams(p: SearchParams): IntentChip[] {
  const out: IntentChip[] = [];
  if (p.specialty) out.push({ id: "specialty", kind: "specialty", value: p.specialty, applied: true });
  if (p.gender) out.push({ id: "gender", kind: "gender", value: p.gender, applied: true });
  if (p.area) out.push({ id: "area", kind: "area", value: p.area, applied: true });
  if (p.maxFee) out.push({ id: "maxFee", kind: "maxFee", value: p.maxFee, applied: true });
  if (p.availableWithinDays) out.push({ id: `when:${p.availableWithinDays === 1 ? "today" : p.availableWithinDays === 3 ? "tomorrow" : "week"}`, kind: "when", value: p.availableWithinDays === 1 ? "today" : p.availableWithinDays === 3 ? "tomorrow" : "week", applied: true });
  if (p.serviceLocation === "HOME") out.push({ id: "home", kind: "home", value: "HOME", applied: true });
  if (p.ins) out.push({ id: "insurance", kind: "insurance", value: "unverified", applied: false });
  if (p.open) out.push({ id: "openNow", kind: "openNow", value: "now", applied: false });
  if (p.svc) out.push({ id: `vertical:${p.svc}`, kind: "vertical", value: p.svc, applied: false });
  return out;
}

/** Removing a chip clears exactly the filter it stands for. */
export function removeChip(p: SearchParams, chip: IntentChip): SearchParams {
  const next: SearchParams = { ...p, page: 1 };
  switch (chip.kind) {
    case "specialty": delete next.specialty; break;
    case "gender": delete next.gender; break;
    case "area": delete next.area; break;
    case "maxFee": delete next.maxFee; break;
    case "when": delete next.availableWithinDays; break;
    case "home": delete next.serviceLocation; delete next.district; break;
    case "insurance": delete next.ins; break;
    case "openNow": delete next.open; break;
    case "vertical": delete next.svc; delete next.open; break;
  }
  return next;
}

/** The /search URL for a typed request: an understood request becomes structured filters (the sentence itself is not put in the URL); anything not understood stays as the plain text query. */
export function searchUrlFor(text: string, base: SearchParams = { sort: "earliest" }): string {
  const intent = isEmergencyAnyLanguage(text) ? null : parseIntent(text); // an emergency phrase always reaches the guidance untouched
  const p = intent && (intent.chips.length || intent.ambiguity) ? applyIntent(base, intent) : { ...base, q: text.trim() || undefined };
  const qs = toQuery(p).toString();
  return qs ? `/search?${qs}` : "/search";
}
