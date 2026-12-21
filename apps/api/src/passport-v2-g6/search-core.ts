import { createHash } from 'node:crypto';
import { normalizeText } from '@kiorly/platform/safety/safety-public';
import { CONCEPTS, LEXICON_VERSION, PLACE_TERMS, ROLE_TERMS, SPONSOR_LABEL, STOP_WORDS, type Concept } from './search-lexicon';

/**
 * PASSPORT V2 section 20 (g6): search over approved PUBLIC projections only. Deterministic, transparent, no model, no network.
 * Every result carries the exact rule points that produced its score. Sponsorship is a label and has no effect on rank.
 */
export const RANKING_VERSION = 'rank/2026-12-1';
export const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

export interface ProjectionService { conceptId: string; priceMinor?: number | null; currency?: string | null; priceAsOf?: string | null; comparableGroup?: string | null }
export interface PublicProjection {
  kind: 'PROVIDER' | 'FACILITY'; id: string; market: string; version?: number;
  names: Partial<Record<Locale, string>>; aliases?: string[];
  specialties: string[]; facilityKinds?: string[]; services?: ProjectionService[];
  unitPath: string[]; insurers?: string[]; homeService?: boolean; accessibility?: string[]; languages?: string[];
  earliestAvailableAt?: string | null; availabilityAsOf?: string | null;
  credentialState: 'VERIFIED' | 'WITHDRAWN' | 'EXPIRED' | 'PENDING'; listingState: 'PUBLISHED' | 'UNPUBLISHED' | 'PAUSED'; validUntil?: string | null;
  sponsorship?: { id: string } | null;
}
export interface PlaceUnit { key: string; level: string; parentKey: string | null; names: Partial<Record<Locale, string>> }

/** The only fields a projection may carry. A phone, an exact coordinate, an address, a note or an internal id is refused, so it cannot reach the index. */
export const PROJECTION_FIELDS = ['kind', 'id', 'market', 'version', 'names', 'aliases', 'specialties', 'facilityKinds', 'services', 'unitPath', 'insurers', 'homeService', 'accessibility', 'languages', 'earliestAvailableAt', 'availabilityAsOf', 'credentialState', 'listingState', 'validUntil', 'sponsorship'] as const;
export function validateProjection(raw: unknown): { ok: true; value: PublicProjection } | { ok: false; errors: string[] } {
  const errors: string[] = []; const p = raw as Record<string, unknown>;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, errors: ['NOT_AN_OBJECT'] };
  for (const k of Object.keys(p)) if (!(PROJECTION_FIELDS as readonly string[]).includes(k)) errors.push(`FIELD_NOT_ALLOWED:${k}`);
  if (p.kind !== 'PROVIDER' && p.kind !== 'FACILITY') errors.push('KIND_INVALID');
  if (typeof p.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(p.id)) errors.push('ID_INVALID');
  if (typeof p.market !== 'string' || !/^[A-Z]{2}$/.test(p.market)) errors.push('MARKET_INVALID');
  const names = p.names as Record<string, unknown> | undefined;
  if (!names || typeof names !== 'object' || !Object.keys(names).length) errors.push('NAMES_REQUIRED');
  else for (const [k, v] of Object.entries(names)) if (!(LOCALES as readonly string[]).includes(k) || typeof v !== 'string' || !v.trim() || v.length > 160) errors.push(`NAME_INVALID:${k}`);
  for (const f of ['specialties', 'unitPath'] as const) if (!Array.isArray(p[f]) || (p[f] as unknown[]).some((x) => typeof x !== 'string')) errors.push(`${f.toUpperCase()}_INVALID`);
  if (Array.isArray(p.unitPath) && !(p.unitPath as unknown[]).length) errors.push('UNITPATH_EMPTY');
  if (!['VERIFIED', 'WITHDRAWN', 'EXPIRED', 'PENDING'].includes(String(p.credentialState))) errors.push('CREDENTIAL_STATE_INVALID');
  if (!['PUBLISHED', 'UNPUBLISHED', 'PAUSED'].includes(String(p.listingState))) errors.push('LISTING_STATE_INVALID');
  for (const s of (Array.isArray(p.services) ? p.services : []) as Array<Record<string, unknown>>) {
    for (const k of Object.keys(s)) if (!['conceptId', 'priceMinor', 'currency', 'priceAsOf', 'comparableGroup'].includes(k)) errors.push(`SERVICE_FIELD_NOT_ALLOWED:${k}`);
    if (s.priceMinor != null && (!Number.isInteger(s.priceMinor) || (s.priceMinor as number) < 0)) errors.push('PRICE_INVALID');
    if (s.priceMinor != null && (!s.currency || !s.priceAsOf)) errors.push('PRICE_NEEDS_CURRENCY_AND_DATE');
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: p as unknown as PublicProjection };
}

// ───────────── text ─────────────

/** Fold, drop dotted abbreviations (C.B.C. = cbc), split on anything that is not a letter or digit. */
export function tokenize(text: string): string[] {
  let t = normalizeText(String(text ?? '').slice(0, 200));
  t = t.replace(/(?<![\p{L}\p{N}])((?:[\p{L}]\.){2,})/gu, (m) => m.replace(/\./g, ''));
  t = t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return t ? t.split(' ').map(stem) : [];
}
/** Light, symmetric stemming: the Arabic definite article and the trailing plural s of Latin words. Applied to queries, names and lexicon alike, so it can only make both sides meet. */
function stem(w: string): string {
  if (/^[؀-ۿ]+$/.test(w)) { if (w.length >= 5 && w.startsWith('وال')) return w.slice(3); if (w.length >= 4 && (w.startsWith('ال') || w.startsWith('لل') || w.startsWith('بال'))) return w.startsWith('بال') ? w.slice(3) : w.slice(2); return w; }
  if (w.length >= 5 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
const phraseKey = (s: string) => tokenize(s).join(' ');

/** Damerau-Levenshtein (optimal string alignment) with an early cut-off. Deterministic. */
export function editDistance(a: string, b: string, max: number): number {
  if (a === b) return 0; if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length, n = b.length; let prev2: number[] = []; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v; if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[n]!;
}
const allowedTypos = (len: number) => (len >= 8 ? 2 : len >= 5 ? 1 : 0);

// ───────────── lexicon tables (built once) ─────────────

interface PhraseHit { conceptId: string; ambiguous: boolean }
const PHRASES = new Map<string, PhraseHit[]>();
const VOCAB: Array<{ term: string; type: 'concept' | 'place'; conceptIds: string[] }> = [];
const CONCEPT_BY_ID = new Map<string, Concept>(CONCEPTS.map((c) => [c.id, c]));
(() => {
  const vocab = new Map<string, Set<string>>();
  for (const c of CONCEPTS) {
    const amb = new Set((c.ambiguous ?? []).map((a) => phraseKey(a.term)));
    for (const loc of LOCALES) for (const term of c.terms[loc]) {
      const k = phraseKey(term); if (!k) continue;
      const arr = PHRASES.get(k) ?? []; if (!arr.some((h) => h.conceptId === c.id)) arr.push({ conceptId: c.id, ambiguous: amb.has(k) }); PHRASES.set(k, arr);
      if (!k.includes(' ') && k.length >= 5) (vocab.get(k) ?? vocab.set(k, new Set()).get(k)!).add(c.id);
    }
  }
  for (const [term, ids] of [...vocab.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) VOCAB.push({ term, type: 'concept', conceptIds: [...ids].sort() });
})();
const ROLE = new Set(ROLE_TERMS.map(phraseKey)); const PLACE = new Set(PLACE_TERMS.map(phraseKey)); const STOP = new Set(STOP_WORDS.map(phraseKey));
const PLACE_VOCAB = [...PLACE].filter((t) => t.length >= 5).sort();

// ───────────── index ─────────────

export interface IndexDoc {
  p: PublicProjection; nameTokens: string[]; unitSet: Set<string>; conceptSet: Set<string>; serviceSet: Set<string>; hash: string;
}
export interface SearchIndex { docs: IndexDoc[]; places: Array<{ key: string; level: string; parentKey: string | null; phrases: string[] }>; placeByKey: Map<string, PlaceUnit>; version: string; builtAt: string; excluded: Array<{ id: string; reason: string }>; lexicon: string; ranking: string }

/** Why a projection must not be in the index right now. The same check runs again when a query is answered, so a withdrawal or an expiry takes effect even while the index is older. */
export function servableReason(p: PublicProjection, now: Date): string | null {
  if (p.listingState !== 'PUBLISHED') return 'UNPUBLISHED';
  if (p.credentialState !== 'VERIFIED') return `CREDENTIAL_${p.credentialState}`;
  if (p.validUntil && new Date(p.validUntil).getTime() <= now.getTime()) return 'PROJECTION_EXPIRED';
  return null;
}
export function buildIndex(projections: PublicProjection[], places: PlaceUnit[], now: Date): SearchIndex {
  const excluded: Array<{ id: string; reason: string }> = []; const docs: IndexDoc[] = [];
  for (const p of [...projections].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const r = servableReason(p, now); if (r) { excluded.push({ id: p.id, reason: r }); continue; }
    const nameTokens = [...new Set([...Object.values(p.names), ...(p.aliases ?? [])].flatMap((n) => tokenize(n!)))].sort();
    const conceptSet = new Set([...p.specialties, ...(p.facilityKinds ?? [])]);
    const hash = createHash('sha256').update(JSON.stringify(p)).digest('hex').slice(0, 16);
    docs.push({ p, nameTokens, unitSet: new Set(p.unitPath), conceptSet, serviceSet: new Set((p.services ?? []).map((s) => s.conceptId)), hash });
  }
  const placeEntries = places.map((u) => ({ key: u.key, level: u.level, parentKey: u.parentKey, phrases: [...new Set(Object.values(u.names).map((n) => phraseKey(n!)).filter(Boolean))] })).sort((a, b) => (a.key < b.key ? -1 : 1));
  const version = createHash('sha256').update(docs.map((d) => `${d.p.id}:${d.hash}`).join('|') + '#' + placeEntries.map((p) => p.key + p.phrases.join(',')).join('|') + LEXICON_VERSION + RANKING_VERSION).digest('hex').slice(0, 16);
  return { docs, places: placeEntries, placeByKey: new Map(places.map((u) => [u.key, u])), version, builtAt: now.toISOString(), excluded, lexicon: LEXICON_VERSION, ranking: RANKING_VERSION };
}

// ───────────── query parsing ─────────────

export interface Interpretation { token: string; kind: 'concept' | 'concept_fuzzy' | 'place' | 'name' | 'role' | 'place_word' | 'stop' | 'unknown'; conceptIds?: string[]; unitKeys?: string[]; distance?: number; matchedTerm?: string; ambiguousReadings?: string[] }
export interface ParsedQuery {
  raw: string; tokens: string[]; concepts: Array<{ id: string; fuzzy: boolean; distance: number; ambiguousName: boolean }>; unitKeys: string[]; nameTokens: string[];
  role: boolean; placeWord: boolean; interpretations: Interpretation[]; ambiguity: Array<{ term: string; readings: string[] }>;
}
export function parseQuery(q: string, index: SearchIndex): ParsedQuery {
  const tokens = tokenize(q); const out: ParsedQuery = { raw: q, tokens, concepts: [], unitKeys: [], nameTokens: [], role: false, placeWord: false, interpretations: [], ambiguity: [] };
  const used = new Array(tokens.length).fill(false);
  const addConcept = (id: string, fuzzy: boolean, distance: number, ambiguousName: boolean) => { const ex = out.concepts.find((c) => c.id === id); if (!ex) out.concepts.push({ id, fuzzy, distance, ambiguousName }); else { if (!fuzzy) ex.fuzzy = false; ex.ambiguousName ||= ambiguousName; } };
  const placeIndex = new Map<string, string[]>(); for (const p of index.places) for (const ph of p.phrases) (placeIndex.get(ph) ?? placeIndex.set(ph, []).get(ph)!).push(p.key);
  // 1. longest phrase first: concepts and places
  for (let i = 0; i < tokens.length; i++) {
    if (used[i]) continue;
    for (let n = Math.min(5, tokens.length - i); n >= 1; n--) {
      const key = tokens.slice(i, i + n).join(' ');
      const hits = PHRASES.get(key); const pl = placeIndex.get(key);
      if (!hits && !pl) continue;
      if (hits) {
        for (const h of hits) addConcept(h.conceptId, false, 0, h.ambiguous);
        // an ambiguous word inside the phrase ("دكتور سنان" contains "سنان") keeps its second reading alive: the word is searched as a name too
        const amb: string[] = []; const ambWords: string[] = []; const kt = key.split(' ');
        for (const h of hits) for (const a of CONCEPT_BY_ID.get(h.conceptId)!.ambiguous ?? []) {
          const w = phraseKey(a.term).split(' ');
          if (w.every((x) => kt.includes(x))) { amb.push(a.alsoReads); ambWords.push(...w); }
        }
        if (amb.length) { out.ambiguity.push({ term: key, readings: [`concept: ${hits.map((h) => h.conceptId).join(', ')}`, ...amb] }); out.nameTokens.push(...new Set(ambWords)); }
        out.interpretations.push({ token: key, kind: 'concept', conceptIds: hits.map((h) => h.conceptId), ambiguousReadings: amb.length ? amb : undefined });
      }
      if (pl) { out.unitKeys.push(...pl); out.interpretations.push({ token: key, kind: 'place', unitKeys: pl }); }
      const parts = key.split(' '); if (parts.some((x) => ROLE.has(x))) out.role = true; if (parts.some((x) => PLACE.has(x))) out.placeWord = true;
      for (let k = i; k < i + n; k++) used[k] = true; i += n - 1; break;
    }
  }
  // 2. the rest: role and place words, stop words, typos, free text
  for (let i = 0; i < tokens.length; i++) {
    if (used[i]) continue; const t = tokens[i]!;
    if (ROLE.has(t)) { out.role = true; out.interpretations.push({ token: t, kind: 'role' }); continue; }
    if (PLACE.has(t)) { out.placeWord = true; out.interpretations.push({ token: t, kind: 'place_word' }); continue; }
    if (STOP.has(t) || /^\d+$/.test(t)) { out.interpretations.push({ token: t, kind: 'stop' }); continue; }
    const max = allowedTypos(t.length); let best: { term: string; d: number; ids: string[] } | null = null; let bestPlace: { term: string; d: number } | null = null;
    if (max > 0) {
      for (const v of VOCAB) { const d = editDistance(t, v.term, max); if (d <= max && (!best || d < best.d)) best = { term: v.term, d, ids: v.conceptIds }; }
      for (const v of PLACE_VOCAB) { const d = editDistance(t, v, max); if (d <= max && (!bestPlace || d < bestPlace.d)) bestPlace = { term: v, d }; }
      // a typo of a place word never beats a concept typo of equal distance
      if (!best && bestPlace) { out.placeWord = true; out.interpretations.push({ token: t, kind: 'place_word', distance: bestPlace.d, matchedTerm: bestPlace.term }); continue; }
    }
    if (best) {
      for (const id of best.ids) addConcept(id, true, best.d, false);
      out.interpretations.push({ token: t, kind: 'concept_fuzzy', conceptIds: best.ids, distance: best.d, matchedTerm: best.term });
      // a near-miss can also be a name: keep it as a name token, scored lower than an exact concept
      out.nameTokens.push(t); continue;
    }
    out.nameTokens.push(t); out.interpretations.push({ token: t, kind: 'name' });
  }
  out.nameTokens = [...new Set(out.nameTokens)]; out.unitKeys = [...new Set(out.unitKeys)].sort();
  return out;
}

/** Free words that match no name, alias or known place in the index: the response lists them so the screen can say "we did not recognise X" instead of silently ignoring it. */
function unmatchedOf(pq: ParsedQuery, index: SearchIndex): string[] {
  const vocab = new Set(index.docs.flatMap((d) => d.nameTokens));
  return pq.nameTokens.filter((t) => { if (vocab.has(t)) return false; const max = allowedTypos(t.length); if (max && [...vocab].some((v) => editDistance(t, v, max) <= max)) return false; return !pq.interpretations.some((i) => i.token === t && i.kind === 'concept_fuzzy'); });
}

// ───────────── search ─────────────

export interface SearchFilters { homeService?: boolean; insurer?: string; accessibility?: string[]; unitKey?: string; specialty?: string; serviceConcept?: string; sort?: 'relevance' | 'earliest' | 'price' }
export interface SearchRequest { q: string; locale: Locale; market: string; filters?: SearchFilters; limit?: number; offset?: number; priceTtlHours?: number; now: Date }
export interface Reason { rule: string; points: number; detail?: string }
export interface PriceView { state: 'FRESH' | 'STALE' | 'MISSING' | 'NOT_COMPARABLE'; amountMinor?: number; currency?: string; asOf?: string; comparableGroup?: string }
export interface ResultItem {
  id: string; kind: 'PROVIDER' | 'FACILITY'; name: string; score: number; reasons: Reason[]; sponsored: boolean; sponsoredLabel?: string; sponsorshipRankEffect: 'NONE';
  unitPath: string[]; price: PriceView | null; earliestAvailableAt: string | null; availability: 'FRESH' | 'STALE' | 'MISSING'; missing: string[];
}
export interface SearchResponse {
  query: { raw: string; locale: Locale; unmatched: string[]; interpretations: Interpretation[]; ambiguity: ParsedQuery['ambiguity']; concepts: string[]; unitKeys: string[] };
  items: ResultItem[]; total: number; empty: boolean; alternatives: Array<{ relaxed: string; note: string; items: ResultItem[]; total: number }>; suggestions: string[];
  hint?: 'QUERY_TOO_SHORT' | 'QUERY_TOO_BROAD'; indexVersion: string; ranking: string; lexicon: string; sponsorshipPolicy: 'LABEL_ONLY';
}
const W = { SPECIALTY: 100, SERVICE: 90, FACILITY_KIND: 70, NAME_EXACT: 60, NAME_PREFIX: 35, NAME_FUZZY_BASE: 40, ALIAS: 50, UNIT_LEAF: 30, UNIT_ANCESTOR: 25, HOME: 20, ROLE_PROVIDER: 15, PLACEWORD_FACILITY: 15, FRESH_SLOT: 10, FUZZY_PENALTY: 15, AMBIG_NAME: 0 } as const;
const display = (p: PublicProjection, loc: Locale) => p.names[loc] ?? p.names.en ?? p.names.ar ?? Object.values(p.names)[0] ?? p.id;

function scoreDoc(d: IndexDoc, pq: ParsedQuery, f: SearchFilters, now: Date, ttlH: number, places: SearchIndex['placeByKey']): { score: number; reasons: Reason[]; candidate: boolean; conceptOk: boolean; nameOk: boolean; placeOk: boolean } {
  const reasons: Reason[] = []; const add = (rule: string, points: number, detail?: string) => { if (points) reasons.push({ rule, points, detail }); };
  let conceptOk = pq.concepts.length === 0, nameOk = false, placeOk = pq.unitKeys.length === 0;
  for (const c of pq.concepts) {
    const pen = c.fuzzy ? W.FUZZY_PENALTY * c.distance : 0; const tag = c.fuzzy ? `${c.id} (typo distance ${c.distance})` : c.id;
    if (d.p.specialties.includes(c.id)) { conceptOk = true; add(c.fuzzy ? 'SPECIALTY_FUZZY' : 'SPECIALTY_MATCH', W.SPECIALTY - pen, tag); }
    else if (d.serviceSet.has(c.id)) { conceptOk = true; add('SERVICE_MATCH', W.SERVICE - pen, tag); }
    else if ((d.p.facilityKinds ?? []).includes(c.id)) { conceptOk = true; add('FACILITY_KIND_MATCH', W.FACILITY_KIND - pen, tag); }
  }
  for (const tok of pq.nameTokens) {
    let best = 0; let how = '';
    for (const nt of d.nameTokens) {
      if (nt === tok) { best = Math.max(best, W.NAME_EXACT); how = 'exact'; }
      else if (tok.length >= 3 && nt.startsWith(tok) && best < W.NAME_PREFIX) { best = W.NAME_PREFIX; how = 'prefix'; }
      else { const max = allowedTypos(tok.length); if (max > 0) { const dist = editDistance(tok, nt, max); if (dist <= max && W.NAME_FUZZY_BASE - 10 * dist > best) { best = W.NAME_FUZZY_BASE - 10 * dist; how = `typo ${dist}`; } } }
    }
    if (best) { nameOk = true; // an ambiguous concept term that also reads as a name scores as a name only when the name really matches
      add('NAME_MATCH', best, `${tok} (${how})`); }
  }
  for (const a of d.p.aliases ?? []) { const ak = tokenize(a).join(' '); if (ak && pq.tokens.join(' ').includes(ak)) { nameOk = true; add('ALIAS_MATCH', W.ALIAS, a); } }
  if (pq.unitKeys.length) {
    for (const u of pq.unitKeys) {
      if (d.unitSet.has(u)) { placeOk = true; const leaf = d.p.unitPath[0] === u; add(leaf ? 'LOCATION_EXACT' : 'LOCATION_WITHIN', leaf ? W.UNIT_LEAF : W.UNIT_ANCESTOR, u); break; }
    }
  }
  if (pq.role && d.p.kind === 'PROVIDER') add('ROLE_WORD_PROVIDER', W.ROLE_PROVIDER);
  if (pq.placeWord && d.p.kind === 'FACILITY') add('PLACE_WORD_FACILITY', W.PLACEWORD_FACILITY);
  if (f.homeService === undefined && pq.concepts.some((c) => c.id === 'intent:home_service') && d.p.homeService) add('HOME_SERVICE', W.HOME);
  const avail = availabilityOf(d.p, now);
  if (avail.state === 'FRESH' && new Date(avail.at!).getTime() - now.getTime() <= 48 * 3_600_000) add('FRESH_EARLY_SLOT', W.FRESH_SLOT, avail.at!);
  void ttlH; void places;
  const hasConceptQuery = pq.concepts.some((c) => !c.id.startsWith('intent:') && !c.id.startsWith('accessibility:'));
  const conceptOkReal = !hasConceptQuery || reasons.some((r) => r.rule.startsWith('SPECIALTY') || r.rule === 'SERVICE_MATCH' || r.rule === 'FACILITY_KIND_MATCH');
  // candidate: the concept reading OR (for ambiguous words and pure name queries) the name reading satisfies the query
  const textOk = hasConceptQuery ? (conceptOkReal || (nameOk && pq.ambiguity.length > 0)) : (pq.nameTokens.length ? nameOk : true);
  const candidate = textOk && (pq.unitKeys.length ? placeOk : true);
  return { score: reasons.reduce((s, r) => s + r.points, 0), reasons, candidate, conceptOk: conceptOkReal, nameOk, placeOk };
}

function availabilityOf(p: PublicProjection, now: Date): { state: 'FRESH' | 'STALE' | 'MISSING'; at: string | null } {
  if (!p.earliestAvailableAt || !p.availabilityAsOf) return { state: 'MISSING', at: null };
  const age = now.getTime() - new Date(p.availabilityAsOf).getTime(); const at = new Date(p.earliestAvailableAt).getTime();
  if (age > 24 * 3_600_000 || at < now.getTime()) return { state: 'STALE', at: null };
  return { state: 'FRESH', at: p.earliestAvailableAt };
}
function priceOf(p: PublicProjection, serviceConcept: string | undefined, ttlH: number, now: Date): PriceView | null {
  if (!serviceConcept) return null;
  const s = (p.services ?? []).find((x) => x.conceptId === serviceConcept);
  if (!s) return null;
  if (s.priceMinor == null || !s.priceAsOf) return { state: 'MISSING' };
  if (now.getTime() - new Date(s.priceAsOf).getTime() > ttlH * 3_600_000) return { state: 'STALE', currency: s.currency ?? undefined, asOf: s.priceAsOf };
  if (!s.comparableGroup) return { state: 'NOT_COMPARABLE', amountMinor: s.priceMinor, currency: s.currency ?? undefined, asOf: s.priceAsOf };
  return { state: 'FRESH', amountMinor: s.priceMinor, currency: s.currency ?? undefined, asOf: s.priceAsOf, comparableGroup: s.comparableGroup };
}

function applyFilters(d: IndexDoc, f: SearchFilters, skip: Set<string>): boolean {
  if (!skip.has('HOME') && f.homeService && !d.p.homeService) return false;
  if (!skip.has('INSURER') && f.insurer && !(d.p.insurers ?? []).includes(f.insurer)) return false;
  if (!skip.has('ACCESSIBILITY') && f.accessibility?.length && !f.accessibility.every((a) => (d.p.accessibility ?? []).includes(a))) return false;
  if (!skip.has('SPECIALTY') && f.specialty && !d.p.specialties.includes(f.specialty)) return false;
  if (!skip.has('LOCATION') && f.unitKey && !d.unitSet.has(f.unitKey)) return false;
  if (!skip.has('SERVICE') && f.serviceConcept && !d.serviceSet.has(f.serviceConcept)) return false;
  return true;
}

export function search(index: SearchIndex, req: SearchRequest): SearchResponse {
  const now = req.now; const f = req.filters ?? {}; const ttl = req.priceTtlHours ?? 72;
  const limit = Math.min(30, Math.max(1, Math.floor(req.limit ?? 10))); const offset = Math.max(0, Math.floor(req.offset ?? 0));
  const pq = parseQuery(req.q ?? '', index); const market = req.market.toUpperCase();
  const base = (): Omit<SearchResponse, 'items' | 'total' | 'empty' | 'alternatives' | 'suggestions'> => ({ query: { raw: req.q, locale: req.locale, unmatched: unmatchedOf(pq, index), interpretations: pq.interpretations, ambiguity: pq.ambiguity, concepts: pq.concepts.map((c) => c.id), unitKeys: pq.unitKeys }, indexVersion: index.version, ranking: RANKING_VERSION, lexicon: LEXICON_VERSION, sponsorshipPolicy: 'LABEL_ONLY' });
  const meaningful = pq.concepts.length || pq.nameTokens.length || pq.unitKeys.length || f.unitKey || f.specialty;
  if (!meaningful) return { ...base(), items: [], total: 0, empty: true, alternatives: [], suggestions: [], hint: pq.tokens.length ? 'QUERY_TOO_BROAD' : 'QUERY_TOO_SHORT' };
  const serviceConcept = f.serviceConcept ?? pq.concepts.find((c) => c.id.startsWith('service:'))?.id;
  const accFromText = pq.concepts.filter((c) => c.id.startsWith('accessibility:')).map((c) => c.id);
  const homeFromText = pq.concepts.some((c) => c.id === 'intent:home_service');
  const effective: SearchFilters = { ...f, accessibility: [...new Set([...(f.accessibility ?? []), ...accFromText])], homeService: f.homeService ?? (homeFromText ? true : undefined) };
  const run = (filters: SearchFilters, skip: Set<string>, dropPlace: boolean, parentPlace: boolean): ResultItem[] => {
    const q2: ParsedQuery = dropPlace ? { ...pq, unitKeys: [] } : parentPlace ? { ...pq, unitKeys: [...new Set(pq.unitKeys.map((u) => index.placeByKey.get(u)?.parentKey).filter((x): x is string => !!x))].sort() } : pq;
    const out: Array<ResultItem & { _t: number | null; _p: number | null }> = [];
    for (const d of index.docs) {
      if (d.p.market.toUpperCase() !== market) continue;
      if (servableReason(d.p, now)) continue; // withdrawal / expiry between index build and now
      if (!applyFilters(d, filters, skip)) continue;
      const s = scoreDoc(d, q2, filters, now, ttl, index.placeByKey); if (!s.candidate || s.score <= 0) continue;
      const av = availabilityOf(d.p, now); const price = priceOf(d.p, serviceConcept, ttl, now); const missing: string[] = [];
      if (av.state !== 'FRESH') missing.push(av.state === 'STALE' ? 'availability_stale' : 'availability'); if (serviceConcept && (price === null || price.state !== 'FRESH')) missing.push(price ? `price_${price.state.toLowerCase()}` : 'price');
      out.push({ id: d.p.id, kind: d.p.kind, name: display(d.p, req.locale), score: s.score, reasons: s.reasons.sort((a, b) => b.points - a.points || (a.rule < b.rule ? -1 : 1)), sponsored: !!d.p.sponsorship, ...(d.p.sponsorship ? { sponsoredLabel: SPONSOR_LABEL[req.locale] } : {}), sponsorshipRankEffect: 'NONE', unitPath: d.p.unitPath, price, earliestAvailableAt: av.at, availability: av.state, missing, _t: av.at ? new Date(av.at).getTime() : null, _p: price?.state === 'FRESH' ? price.amountMinor ?? null : null });
    }
    const sort = filters.sort ?? 'relevance';
    out.sort((a, b) => {
      if (sort === 'earliest') { const d = (a._t ?? Infinity) - (b._t ?? Infinity); if (d) return d; }
      if (sort === 'price') { const d = (a._p ?? Infinity) - (b._p ?? Infinity); if (d) return d; }
      return b.score - a.score || (a.id < b.id ? -1 : 1);
    });
    return out.map(({ _t, _p, ...r }) => (void _t, void _p, r));
  };
  const all = run(effective, new Set(), false, false);
  const items = all.slice(offset, offset + limit);
  const res: SearchResponse = { ...base(), items, total: all.length, empty: all.length === 0, alternatives: [], suggestions: [] };
  if (all.length === 0) {
    const tries: Array<{ relaxed: string; note: string; skip: Set<string>; dropPlace: boolean; parentPlace: boolean; applies: boolean }> = [
      { relaxed: 'NEARBY_CITY', note: 'Same specialty in the wider area', skip: new Set(['LOCATION']), dropPlace: false, parentPlace: true, applies: pq.unitKeys.length > 0 },
      { relaxed: 'ANY_LOCATION', note: 'Same specialty in any area of this market', skip: new Set(['LOCATION']), dropPlace: true, parentPlace: false, applies: pq.unitKeys.length > 0 || !!f.unitKey },
      { relaxed: 'WITHOUT_HOME_SERVICE', note: 'Without the home service requirement', skip: new Set(['HOME']), dropPlace: false, parentPlace: false, applies: !!effective.homeService },
      { relaxed: 'WITHOUT_INSURER', note: 'Without the accepted-insurance filter', skip: new Set(['INSURER']), dropPlace: false, parentPlace: false, applies: !!f.insurer },
      { relaxed: 'WITHOUT_ACCESSIBILITY', note: 'Without the accessibility filter', skip: new Set(['ACCESSIBILITY']), dropPlace: false, parentPlace: false, applies: !!effective.accessibility?.length },
    ];
    for (const t of tries) {
      if (!t.applies) continue;
      const alt = run({ ...effective, ...(t.skip.has('HOME') ? { homeService: undefined } : {}), ...(t.skip.has('LOCATION') ? { unitKey: undefined } : {}), ...(t.skip.has('INSURER') ? { insurer: undefined } : {}), ...(t.skip.has('ACCESSIBILITY') ? { accessibility: [] } : {}) }, t.skip, t.dropPlace, t.parentPlace);
      if (alt.length) res.alternatives.push({ relaxed: t.relaxed, note: t.note, items: alt.slice(0, 5), total: alt.length });
    }
    // did-you-mean: the nearest known concept labels for tokens that matched nothing
    const sugg = new Set<string>();
    for (const t of pq.nameTokens) { if (t.length < 4) continue; const max = Math.max(1, allowedTypos(t.length) + 1); for (const v of VOCAB) if (editDistance(t, v.term, max) <= max) for (const id of v.conceptIds) sugg.add(CONCEPT_BY_ID.get(id)!.labels[req.locale]); }
    res.suggestions = [...sugg].sort().slice(0, 5);
  }
  return res;
}

// ───────────── labeled evaluation, relevance and latency by locale ─────────────

export interface LabeledQuery { id: string; q: string; locale: Locale; market?: string; relevant: string[]; expectEmpty?: boolean; filters?: SearchFilters; note?: string }
export interface LocaleMetrics { queries: number; top1: number; precisionAt3: number; mrr: number; emptyRate: number; unexpectedEmpty: number; latencyMs: { p50: number; p95: number; p99: number; max: number } }
export interface EvalReport { fixtureVersion: string; indexVersion: string; ranking: string; lexicon: string; runs: number; overall: LocaleMetrics; byLocale: Record<string, LocaleMetrics>; misses: Array<{ id: string; q: string; locale: string; got: string[]; want: string[] }>; basis: 'FIXTURE_TESTED' }
const pct = (xs: number[], p: number) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!; };
const r3 = (n: number) => Math.round(n * 1000) / 1000;
export function evaluate(index: SearchIndex, labeled: LabeledQuery[], now: Date, opts: { market: string; fixtureVersion: string; runs?: number; clock?: () => number }): EvalReport {
  const runs = Math.max(1, opts.runs ?? 5); const clock = opts.clock ?? (() => Number(process.hrtime.bigint()) / 1e6);
  const acc = new Map<string, { n: number; top1: number; p3: number; rr: number; empty: number; unexpected: number; lat: number[] }>();
  const misses: EvalReport['misses'] = [];
  const bump = (key: string, f: (a: NonNullable<ReturnType<typeof acc.get>>) => void) => { const a = acc.get(key) ?? { n: 0, top1: 0, p3: 0, rr: 0, empty: 0, unexpected: 0, lat: [] }; f(a); acc.set(key, a); };
  for (const lq of labeled) {
    let res!: SearchResponse;
    for (let i = 0; i < runs; i++) { const t0 = clock(); res = search(index, { q: lq.q, locale: lq.locale, market: lq.market ?? opts.market, filters: lq.filters, now }); const dt = clock() - t0; for (const k of [lq.locale, 'ALL']) bump(k, (a) => a.lat.push(dt)); }
    const ids = res.items.map((x) => x.id); const rel = new Set(lq.relevant);
    const firstRel = ids.findIndex((x) => rel.has(x));
    const ok = lq.expectEmpty ? ids.length === 0 : ids.length > 0 && rel.has(ids[0]!);
    const p3 = lq.expectEmpty ? (ids.length === 0 ? 1 : 0) : ids.slice(0, 3).filter((x) => rel.has(x)).length / Math.max(1, Math.min(3, rel.size));
    for (const k of [lq.locale, 'ALL']) bump(k, (a) => { a.n++; a.top1 += ok ? 1 : 0; a.p3 += p3; a.rr += lq.expectEmpty ? (ids.length === 0 ? 1 : 0) : firstRel >= 0 ? 1 / (firstRel + 1) : 0; a.empty += ids.length === 0 ? 1 : 0; a.unexpected += ids.length === 0 && !lq.expectEmpty ? 1 : 0; });
    if (!ok) misses.push({ id: lq.id, q: lq.q, locale: lq.locale, got: ids.slice(0, 3), want: lq.relevant });
  }
  const fin = (a: NonNullable<ReturnType<typeof acc.get>>): LocaleMetrics => ({ queries: a.n, top1: r3(a.top1 / a.n), precisionAt3: r3(a.p3 / a.n), mrr: r3(a.rr / a.n), emptyRate: r3(a.empty / a.n), unexpectedEmpty: a.unexpected, latencyMs: { p50: r3(pct(a.lat, 50)), p95: r3(pct(a.lat, 95)), p99: r3(pct(a.lat, 99)), max: r3(Math.max(...a.lat)) } });
  const byLocale: Record<string, LocaleMetrics> = {}; for (const l of LOCALES) if (acc.has(l)) byLocale[l] = fin(acc.get(l)!);
  return { fixtureVersion: opts.fixtureVersion, indexVersion: index.version, ranking: RANKING_VERSION, lexicon: LEXICON_VERSION, runs, overall: fin(acc.get('ALL')!), byLocale, misses, basis: 'FIXTURE_TESTED' };
}
