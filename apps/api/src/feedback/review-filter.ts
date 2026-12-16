/**
 * Patient feedback engine: the comment filter (contracts 1.64.0, kiorly.patient_feedback). Lexicon-based, deterministic, no AI.
 *
 * 1. Personal data (phone numbers in Latin or Arabic-Indic digits, emails, Egyptian national IDs, links, "my name is ...") is STRIPPED: replaced by "•••" and the comment is
 *    still published.
 * 2. Offensive language (profanity, slurs, sexual insults, threats) and health details (a condition that would link a person to a diagnosis) HOLD the comment for ops
 *    (PENDING_MODERATION). The outcome names categories only, never the matched words.
 *
 * Obfuscation is normalised the same way for the lexicon and the text: Unicode compatibility forms (full-width letters, Arabic presentation forms), case, Arabic diacritics and
 * tatweel, alef/yaa/taa-marbuta variants, Arabic-Indic digits, leetspeak (sh1t, @ss), Arabizi / Franco-Arabic digits (5awal, a7ba), symbols inside a word (f.u.c.k),
 * letters spaced out (b i t c h), repeated letters (fuuuck, خوووول) and masks (f*cking). Words are matched whole (never inside another word: "class", "assistant" and
 * "Essex" are fine), with common English suffixes and Arabic clitics (و، ال، بال، يا ...) handled.
 *
 * NEEDS_HUMAN: the seed lexicon is a starting list. A native-speaker Trust & Safety owner must review and extend it (Egyptian, Gulf, Levantine, Arabizi) through the ops
 * lexicon editor; every change is configuration, not code.
 */

export type LexiconLang = 'EN' | 'AR' | 'ARABIZI';
export type LexiconCategory = 'PROFANITY' | 'SLUR' | 'SEXUAL' | 'THREAT' | 'HEALTH_DETAIL';
export const LEXICON_CATEGORIES: readonly LexiconCategory[] = ['PROFANITY', 'SLUR', 'SEXUAL', 'THREAT', 'HEALTH_DETAIL'];
export interface LexiconEntry { term: string; lang: LexiconLang; category: LexiconCategory; active?: boolean }
export type StrippedKind = 'PHONE' | 'EMAIL' | 'NATIONAL_ID' | 'URL' | 'NAME';
export interface FilterResult {
  outcome: 'PUBLISH' | 'HOLD';
  /** The comment with personal data replaced by "•••" (what may be stored and shown). */
  text: string;
  stripped: StrippedKind[];
  categories: LexiconCategory[];
}

const E = (category: LexiconCategory, ...terms: string[]): LexiconEntry[] => terms.map((term) => ({ term, lang: 'EN', category }));
const A = (category: LexiconCategory, ...terms: string[]): LexiconEntry[] => terms.map((term) => ({ term, lang: 'AR', category }));
const Z = (category: LexiconCategory, ...terms: string[]): LexiconEntry[] => terms.map((term) => ({ term, lang: 'ARABIZI', category }));

/** Seed lexicon (built-in). Ops add terms or switch one off in ReviewLexiconTerm. */
export const SEED_LEXICON: readonly LexiconEntry[] = [
  ...E('PROFANITY', 'fuck', 'motherfucker', 'shit', 'bullshit', 'bitch', 'bastard', 'asshole', 'arsehole', 'dickhead', 'cunt', 'wanker', 'twat', 'piss off', 'son of a bitch', 'jackass', 'douchebag'),
  ...E('SEXUAL', 'whore', 'slut', 'hoe', 'blowjob', 'pussy', 'cocksucker'),
  ...E('SLUR', 'retard', 'faggot', 'fag', 'nigger', 'nigga', 'tranny', 'spastic', 'dyke'),
  ...E('THREAT', 'kill you', 'i will kill', 'beat you up', 'burn your clinic', 'burn the clinic', 'you will pay for this'),
  ...E('HEALTH_DETAIL', 'hiv', 'cancer', 'tumor', 'tumour', 'chlamydia', 'syphilis', 'gonorrhea', 'herpes', 'hepatitis', 'pregnant', 'miscarriage', 'abortion', 'schizophrenia', 'bipolar', 'infertility', 'erectile', 'diagnosed with', 'my diagnosis'),
  // Arabic: MSA, Egyptian and Gulf (stored before normalisation; ة/ه, أ/ا and ى/ي are unified)
  ...A('PROFANITY', 'عرص', 'معرص', 'خول', 'شرموطة', 'متناك', 'منيوك', 'منيك', 'كسمك', 'كس امك', 'كس اختك', 'كسم', 'كس', 'زب', 'طيز', 'خرا', 'حقير', 'ابن الكلب', 'ابن كلب', 'يا كلب', 'يا حمار', 'ابن الحرام', 'ابن العاهرة', 'يلعن ابوك', 'يلعن دينك', 'يلعن', 'تفو عليك', 'ديوث', 'زق', 'قحبة', 'عاهرة', 'لبوة'),
  ...A('SLUR', 'خكري', 'خنيث', 'لوطي', 'عبد اسود'),
  ...A('SEXUAL', 'نيك', 'نياكة', 'شرموط'),
  ...A('THREAT', 'هقتلك', 'اقتلك', 'هموتك', 'راح اقتلك', 'بقتلك', 'هحرق العيادة', 'هدفعك التمن'),
  ...A('HEALTH_DETAIL', 'سرطان', 'ورم', 'الايدز', 'ايدز', 'حامل', 'اجهاض', 'اكتئاب', 'فصام', 'عقم', 'شخصني', 'تشخيصي', 'فيروس سي', 'التهاب كبدي'),
  // Arabizi / Franco-Arabic (digits read as letters: 2 hamza, 3 ain, 5 kh, 6 ta, 7 ha, 8 gh, 9 sad)
  ...Z('PROFANITY', '5awal', 'khawal', '3ars', 'm3ars', 'a7a', 'kosomak', 'kos omak', 'kosom', 'kos okhtak', 'sharmota', 'sharmoota', 'metnak', 'manyak', 'mnyok', 'ibn el kalb', 'ebn el kalb', 'ya kalb', 'ya 7mar', 'ibn el 7aram', '5ara', 'zeby', 'yel3an', 'kalb'),
  ...Z('SEXUAL', 'a7ba', '2a7ba', 'ne7', 'neek', 'nayek'),
  ...Z('SLUR', '5akri', 'khakri', 'lo6i'),
  ...Z('THREAT', 'ha2tlak', 'ha2telak', 'h2tlk', 'hamawetak'),
];

// ───────────────────────── normalisation ─────────────────────────

const AR_DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g; // harakat, Quranic marks, tatweel
const AR_INDIC = '٠١٢٣٤٥٦٧٨٩';
const FA_INDIC = '۰۱۲۳۴۵۶۷۸۹';
const toAsciiDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(AR_INDIC.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA_INDIC.indexOf(d)));
const unifyArabic = (s: string) => s.replace(AR_DIACRITICS, '').replace(/[أإآٱ]/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/[کګ]/g, 'ك').replace(/گ/g, 'ك');
const MASK = /[*#]/;
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', $: 's', '!': 'i', '|': 'l' };
const ARABIZI: Record<string, string> = { '2': '', '3': 'a', '5': 'kh', '6': 't', '7': 'h', '8': 'gh', '9': 's' };
const isArabic = (s: string) => /[؀-ۿ]/.test(s);
const isLatinish = (s: string) => /[a-z]/.test(s);

/** Per raw word: NFKC, lower case, unified Arabic, ASCII digits; keeps letters, digits and the leet/mask symbols; drops everything else (dots, underscores, quotes). */
function cleanToken(raw: string): string {
  return unifyArabic(toAsciiDigits(raw.normalize('NFKC').toLowerCase())).replace(/[^\p{L}\p{N}*#@$!|]/gu, '');
}
interface Tok { v: string; spaced?: boolean }
/** Tokens; a run of 3+ single letters ("b i t c h", "ك س م ك") becomes one spaced token. */
function tokenize(text: string): Tok[] {
  const raw = text.normalize('NFKC').split(/[\s​-‏؜]+/u).map(cleanToken).filter(Boolean);
  // symbols-only separators ("f_u_c_k" after NFKC) are already inside one token; letters split by spaces are joined here
  const out: Tok[] = [];
  for (let i = 0; i < raw.length;) {
    if (raw[i].length === 1 && /\p{L}/u.test(raw[i])) {
      let j = i; while (j < raw.length && raw[j].length === 1 && /\p{L}/u.test(raw[j])) j++;
      if (j - i >= 3) { out.push({ v: raw.slice(i, j).join(''), spaced: true }); i = j; continue; }
    }
    out.push({ v: raw[i] }); i++;
  }
  return out;
}
/** The normalised form used for matching (exported for tests and the ops lexicon editor preview). */
export function normaliseForMatch(s: string): string { return tokenize(s).map((t) => t.v.replace(/[@$!|]/g, (c) => LEET[c] ?? '')).join(' '); }

const leet = (t: string) => t.replace(/[0-9@$!|]/g, (c) => LEET[c] ?? '');
const arabizi = (t: string) => t.replace(/[0-9]/g, (c) => ARABIZI[c] ?? '').replace(/[@$!|]/g, '');
const collapse = (t: string) => t.replace(/(.)\1+/gu, '$1');
function variants(t: string): string[] {
  if (isArabic(t)) return [t.replace(/[0-9@$!|]/g, '')];
  if (!isLatinish(t) && !MASK.test(t)) return [];
  const out = new Set([leet(t), arabizi(t)]);
  return [...out].filter(Boolean);
}

// ───────────────────────── lexicon ─────────────────────────

interface Term { tokens: string[]; lang: LexiconLang; category: LexiconCategory }
export interface Lexicon { terms: Term[]; single: Map<string, Term[]> }
function canonical(e: Pick<LexiconEntry, 'term' | 'lang'>): string[] {
  return tokenize(e.term).map((t) => (e.lang === 'ARABIZI' ? arabizi(t.v) : e.lang === 'EN' ? leet(t.v) : t.v)).filter(Boolean);
}
export function lexiconKey(e: Pick<LexiconEntry, 'term' | 'lang'>): string { return `${e.lang}:${canonical(e).join(' ')}`; }

/** Seed plus ops changes: an active override adds a term, an inactive one switches the same (normalised) built-in term off. */
export function buildLexicon(seed: readonly LexiconEntry[], overrides: readonly LexiconEntry[]): Lexicon {
  const byKey = new Map<string, LexiconEntry>();
  for (const e of seed) byKey.set(lexiconKey(e), e);
  for (const o of overrides) { const k = lexiconKey(o); if (o.active === false) byKey.delete(k); else byKey.set(k, o); }
  const terms: Term[] = [...byKey.values()].map((e) => ({ tokens: canonical(e), lang: e.lang, category: e.category })).filter((t) => t.tokens.length > 0);
  const single = new Map<string, Term[]>();
  for (const t of terms) if (t.tokens.length === 1) single.set(t.tokens[0], [...(single.get(t.tokens[0]) ?? []), t]);
  return { terms, single };
}

const EN_SUFFIXES = ['ing', 'in', 'ed', 'er', 'ers', 'es', 's', 'y', 'ty', 'head', 'heads'];
const AR_PREFIXES = ['وبال', 'وال', 'بال', 'فال', 'كال', 'لل', 'ال', 'يا', 'و', 'ب', 'ف', 'ل'];
const AR_SUFFIXES = ['هم', 'كم', 'ها', 'ين', 'ات', 'ون', 'ه', 'ك', 'ي'];

/** Does one token (one variant) equal a lexicon token, allowing repeated letters, English suffixes and Arabic clitics? */
function tokenEquals(v: string, term: string): boolean {
  const same = (a: string) => a === term || (collapse(a) === collapse(term) && a.length >= term.length);
  if (same(v)) return true;
  if (isArabic(term)) {
    if (term.length < 3) return false; // short Arabic terms only as whole words
    for (const p of AR_PREFIXES) if (v.startsWith(p) && v.length - p.length >= 3) { const r = v.slice(p.length); if (same(r)) return true; for (const s of AR_SUFFIXES) if (r.endsWith(s) && r.length - s.length >= 3 && same(r.slice(0, -s.length))) return true; }
    for (const s of AR_SUFFIXES) if (v.endsWith(s) && v.length - s.length >= 3 && same(v.slice(0, -s.length))) return true;
    return false;
  }
  if (term.length >= 3) for (const s of EN_SUFFIXES) if (v.endsWith(s) && v.length - s.length >= 3 && same(v.slice(0, -s.length))) return true;
  return false;
}
function maskedEquals(v: string, term: string): boolean {
  if (isArabic(term) || term.length < 4) return false;
  if (MASK.test(v[0]) || term[0] !== v[0]) return false; // a mask never replaces the first letter (keeps "****" from matching everything)
  const re = new RegExp(`^${v.split('').map((c) => (MASK.test(c) ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
  return [term, ...EN_SUFFIXES.map((s) => term + s)].some((c) => re.test(c));
}

function matchAt(toks: Tok[], i: number, t: Term): boolean {
  if (i + t.tokens.length > toks.length) return false;
  return t.tokens.every((tt, k) => {
    const tok = toks[i + k];
    const vs = variants(tok.v);
    if (tok.spaced && t.tokens.length === 1) return vs.some((v) => tt.length >= 3 && v.includes(tt));
    return vs.some((v) => (MASK.test(v) ? maskedEquals(v, tt) : tokenEquals(v, tt)));
  });
}

// ───────────────────────── personal data ─────────────────────────

const PII: [StrippedKind, RegExp][] = [
  ['EMAIL', /[\w.+-]+@[\w-]+\.[\w.-]+/g],
  ['URL', /\b(?:https?:\/\/|www\.)\S+/gi],
  ['NATIONAL_ID', /(?<!\d)[23]\d{13}(?!\d)/g],
  ['PHONE', /(?<!\d)(?:\+?20|0)?1[0-25]\d{8}(?!\d)|(?<!\d)\+?\d[\d\s-]{8,14}\d(?!\d)/g],
  ['NAME', /\b(?:my name is)\s+\p{L}+(?:\s+\p{L}+)?|(?:اسمي|كلموني على)\s+[؀-ۿ]{2,}(?:\s+[؀-ۿ]{2,})?/giu],
];
/** Replace personal data by "•••". Detection runs on a same-length copy with ASCII digits, so positions map 1:1 to the original. */
export function stripPersonalData(text: string): { text: string; stripped: StrippedKind[] } {
  let probe = toAsciiDigits(text); let out = text; const kinds = new Set<StrippedKind>();
  for (const [kind, re] of PII) {
    re.lastIndex = 0; const spans: [number, number][] = [];
    for (let m = re.exec(probe); m; m = re.exec(probe)) { spans.push([m.index, m.index + m[0].length]); if (!m[0].length) re.lastIndex++; }
    for (const [a, b] of spans.reverse()) { out = out.slice(0, a) + '•••' + out.slice(b); probe = probe.slice(0, a) + '•••' + probe.slice(b); kinds.add(kind); }
  }
  return { text: out, stripped: [...kinds].sort() };
}

// ───────────────────────── the filter ─────────────────────────

/** Strip personal data, then look for lexicon terms. HOLD when any category matched. */
export function filterComment(input: string, lex: Lexicon): FilterResult {
  const { text, stripped } = stripPersonalData(input);
  const toks = tokenize(text);
  const cats = new Set<LexiconCategory>();
  for (let i = 0; i < toks.length; i++) for (const t of lex.terms) if (!cats.has(t.category) && matchAt(toks, i, t)) cats.add(t.category);
  const categories = LEXICON_CATEGORIES.filter((c) => cats.has(c));
  return { outcome: categories.length ? 'HOLD' : 'PUBLISH', text, stripped, categories };
}
