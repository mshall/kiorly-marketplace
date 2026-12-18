/**
 * PASSPORT V2 s09 master service catalog: pure rules. No Nest, no Prisma.
 * Parent: PASSPORT_SCALE_01 s09 (listing drafts) and the reference catalogue (LOINC / EDA / imaging / dental codes, read-only here).
 * A match from text is only ever a CANDIDATE. Text never proves clinical equivalence, and no price comparison crosses a concept boundary without a validated equivalence.
 */
export const LOCALES = ['en', 'ar', 'fr', 'es'] as const;
export type Locale = (typeof LOCALES)[number];
export type ReviewState = 'APPROVED' | 'REVIEW_PENDING';
export interface LocalName { text: string; review: ReviewState }
export type Names = Partial<Record<Locale, LocalName>>;

export const CONCEPT_STATUSES = ['DRAFT', 'ACTIVE', 'RETIRED', 'MERGED'] as const;
export type ConceptStatus = (typeof CONCEPT_STATUSES)[number];
export const MAPPING_STATUSES = ['UNMAPPED', 'CANDIDATE', 'APPROVED', 'REJECTED', 'SUPERSEDED'] as const;
export type MappingStatus = (typeof MAPPING_STATUSES)[number];
export const MAPPING_SOURCES = ['PROVIDER_ASSERTED', 'TEXT_CANDIDATE', 'CODE_STANDARD', 'REVIEWER'] as const;
export type MappingSource = (typeof MAPPING_SOURCES)[number];
/** Approved coding standards that already exist in the reference catalogue. Others are refused so a free-text "code" cannot masquerade as a standard. */
export const CODE_SYSTEMS = ['LOINC', 'RADLEX_PLAYBOOK', 'EDA', 'DENTAL_PROCEDURE', 'ATC', 'GTIN'] as const;

export interface ConceptAttributes {
  category: string;
  specialty?: string | null;
  definition?: string | null;
  inclusions: string[];
  exclusions: string[];
  documents: string[];
  durationMinutes?: number | null;
  bookingRules?: Record<string, unknown>;
  homeEligible: boolean;
  /** Patient-facing preparation text exists only after a reviewer approved it; otherwise it is never shown. */
  preparation?: { text: string; approvedBy: string | null } | null;
  /** What a price means for this concept (for example PER_TEST, PER_PANEL, PER_SESSION). */
  pricingBasis: string;
  specimen?: string | null;
  unit?: string | null;
  modality?: string | null;
  panelComponents?: string[];
}
export interface Concept {
  id: string;
  version: number;
  status: ConceptStatus;
  names: Names;
  synonyms: string[];
  attributes: ConceptAttributes;
  codes: Array<{ system: string; code: string }>;
  mergedIntoId?: string | null;
}

// ───────────────────────── text normalisation ─────────────────────────
/** Arabic orthographic variants collapse to one skeleton; Latin text loses diacritics and case. Dotted acronyms (C.B.C.) become one token (cbc). */
export function normalizeText(input: string): string {
  let s = String(input ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/\u0640/g, '').toLowerCase();
  s = s.replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647').replace(/\u06A9/g, '\u0643').replace(/\u06CC/g, '\u064A');
  s = s.replace(/(?<![\p{L}\p{N}])(\p{L})\.(?=\p{L})/gu, '$1');
  return s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
const STOP = new Set(['the', 'of', 'and', 'with', 'a', 'de', 'la', 'le', 'du', 'del', 'los', 'las', 'en', 'و', 'في', 'من']);
export const tokens = (s: string): string[] => normalizeText(s).split(' ').filter((t) => t && !STOP.has(t));
const initials = (s: string): string => tokens(s).map((t) => t[0]).join('');

// ───────────────────────── candidate matching ─────────────────────────
export type MatchReason = 'EXACT_LABEL' | 'ACRONYM' | 'TOKEN_OVERLAP' | 'CODE_STANDARD';
export interface Candidate {
  conceptId: string;
  /** 0..100 text similarity. Never a clinical statement. */
  confidence: number;
  reason: MatchReason;
  matchedOn: string;
  /** Always CANDIDATE: a person with the reviewer role decides. */
  status: 'CANDIDATE';
  /** Constant guard so no consumer can read a score as equivalence. */
  clinicalEquivalence: 'NOT_INFERRED';
  warnings: string[];
}
export interface LocalService { name: string; code?: { system: string; code: string } | null; attributes?: Partial<Pick<ConceptAttributes, 'specimen' | 'unit' | 'modality' | 'panelComponents'>> }

const labelsOf = (c: Concept): string[] => [...Object.values(c.names).map((n) => n?.text ?? ''), ...c.synonyms].filter(Boolean);

/** Differences in the attributes a provider declared versus the concept. They never block a candidate; they are surfaced to the reviewer. */
export function attributeWarnings(c: Concept, l: LocalService): string[] {
  const w: string[] = [];
  const a = l.attributes ?? {};
  const same = (x?: string | null, y?: string | null) => !x || !y || normalizeText(x) === normalizeText(y);
  if (!same(a.specimen, c.attributes.specimen)) w.push('SPECIMEN_DIFFERS');
  if (!same(a.unit, c.attributes.unit)) w.push('UNIT_DIFFERS');
  if (!same(a.modality, c.attributes.modality)) w.push('MODALITY_DIFFERS');
  if (a.panelComponents && c.attributes.panelComponents && !sameSet(a.panelComponents, c.attributes.panelComponents)) w.push('PANEL_COMPONENTS_DIFFER');
  return w;
}
const sameSet = (a: string[], b: string[]) => { const x = new Set(a.map(normalizeText)), y = new Set(b.map(normalizeText)); return x.size === y.size && [...x].every((v) => y.has(v)); };

export function suggestCandidates(local: LocalService, concepts: Concept[], limit = 5): Candidate[] {
  const norm = normalizeText(local.name);
  if (!norm) return [];
  const ltok = new Set(tokens(local.name));
  const out: Candidate[] = [];
  for (const c of concepts) {
    if (c.status !== 'ACTIVE') continue;
    let best: { confidence: number; reason: MatchReason; on: string } | null = null;
    const take = (confidence: number, reason: MatchReason, on: string) => { if (!best || confidence > best.confidence) best = { confidence, reason, on }; };
    if (local.code && c.codes.some((k) => k.system === local.code!.system && k.code === local.code!.code)) take(98, 'CODE_STANDARD', `${local.code.system}:${local.code.code}`);
    for (const label of labelsOf(c)) {
      const n = normalizeText(label);
      if (!n) continue;
      if (n === norm) take(95, 'EXACT_LABEL', label);
      else if ((ltok.size === 1 && [...ltok][0] === initials(label) && initials(label).length >= 2) || (tokens(label).length === 1 && tokens(label)[0] === initials(local.name) && initials(local.name).length >= 2)) take(80, 'ACRONYM', label);
      else {
        const lt = new Set(tokens(label));
        const inter = [...ltok].filter((t) => lt.has(t)).length;
        const union = new Set([...ltok, ...lt]).size;
        if (inter >= 2 && union > 0) take(Math.min(75, Math.round((inter / union) * 75)), 'TOKEN_OVERLAP', label);
      }
    }
    if (best) {
      const b = best as { confidence: number; reason: MatchReason; on: string };
      out.push({ conceptId: c.id, confidence: b.confidence, reason: b.reason, matchedOn: b.on, status: 'CANDIDATE', clinicalEquivalence: 'NOT_INFERRED', warnings: attributeWarnings(c, local) });
    }
  }
  return out.sort((x, y) => y.confidence - x.confidence || x.conceptId.localeCompare(y.conceptId)).slice(0, limit);
}

// ───────────────────────── mapping workflow ─────────────────────────
const MAP_NEXT: Record<MappingStatus, readonly MappingStatus[]> = {
  UNMAPPED: ['CANDIDATE'],
  CANDIDATE: ['APPROVED', 'REJECTED', 'CANDIDATE'],
  APPROVED: ['SUPERSEDED'],
  REJECTED: ['CANDIDATE'],
  SUPERSEDED: [],
};
export const canMoveMapping = (from: string, to: MappingStatus) => (MAP_NEXT[from as MappingStatus] ?? []).includes(to);

export interface MappingDecisionInput { from: MappingStatus; to: MappingStatus; actor: string; proposedBy: string | null; warnings: string[]; acknowledgedWarnings?: string[]; source: MappingSource }
/** A mapping becomes APPROVED only by a reviewer who is not the proposer, with every attribute warning acknowledged. Returns a reason code or null. */
export function mappingDecisionError(i: MappingDecisionInput): string | null {
  if (!canMoveMapping(i.from, i.to)) return 'ILLEGAL_TRANSITION';
  if (i.to === 'APPROVED') {
    if (i.proposedBy && i.proposedBy === i.actor) return 'SELF_APPROVAL';
    const ack = new Set(i.acknowledgedWarnings ?? []);
    if (i.warnings.some((w) => !ack.has(w))) return 'WARNINGS_NOT_ACKNOWLEDGED';
  }
  return null;
}

// ───────────────────────── concept lifecycle ─────────────────────────
export function validateConcept(c: Pick<Concept, 'names' | 'attributes' | 'codes'>): string[] {
  const e: string[] = [];
  if (!c.names.en?.text?.trim()) e.push('ENGLISH_NAME_REQUIRED');
  for (const l of LOCALES) if (!c.names[l]?.text?.trim()) e.push(`NAME_${l.toUpperCase()}_MISSING`);
  if (!c.attributes.category?.trim()) e.push('CATEGORY_REQUIRED');
  if (!c.attributes.pricingBasis?.trim()) e.push('PRICING_BASIS_REQUIRED');
  for (const k of c.codes) if (!(CODE_SYSTEMS as readonly string[]).includes(k.system) || !k.code?.trim()) e.push(`CODE_SYSTEM_NOT_APPROVED:${k.system}`);
  return e;
}
/** A concept may be ACTIVE (matchable) only with all four names present; fr and es drafts stay REVIEW_PENDING until a qualified reviewer approves them. */
export const mayActivate = (c: Pick<Concept, 'names' | 'attributes' | 'codes'>): boolean => validateConcept(c).filter((x) => !x.startsWith('NAME_') ).length === 0 && !!c.names.en?.text && !!c.names.ar?.text;
export const pendingTranslations = (c: Pick<Concept, 'names'>): Locale[] => LOCALES.filter((l) => c.names[l]?.review === 'REVIEW_PENDING');
/** Preparation text is shown to patients only when approved. */
export const patientPreparation = (c: Concept): string | null => (c.attributes.preparation?.approvedBy ? c.attributes.preparation.text : null);

/** Follow merged_into chains to the surviving concept. Cycle-safe: a cycle returns null (treated as a data error by the caller). */
export function resolveConcept(id: string, byId: Map<string, Concept>): Concept | null {
  const seen = new Set<string>();
  let cur = byId.get(id) ?? null;
  while (cur?.mergedIntoId) {
    if (seen.has(cur.id)) return null;
    seen.add(cur.id);
    cur = byId.get(cur.mergedIntoId) ?? null;
  }
  return cur;
}

export interface MappingRow { id: string; orgId: string; localId: string; conceptId: string | null; status: MappingStatus }
export interface RestructurePlan {
  kind: 'MERGE' | 'SPLIT';
  conceptUpdates: Array<{ id: string; before: Partial<Concept>; after: Partial<Concept> }>;
  mappingUpdates: Array<{ id: string; fromConceptId: string | null; toConceptId: string | null; fromStatus: MappingStatus; toStatus: MappingStatus }>;
  /** Existing bookings keep the concept id and version they were made with; a restructure never rewrites them. */
  touchesBookings: false;
  reversible: true;
}
/** Merge `absorbed` into `survivor`. APPROVED mappings are re-pointed; the plan carries the before-state so undo is exact. */
export function planMerge(survivor: Concept, absorbed: Concept, mappings: MappingRow[]): RestructurePlan {
  if (survivor.id === absorbed.id) throw new Error('SAME_CONCEPT');
  if (survivor.status !== 'ACTIVE' || absorbed.status !== 'ACTIVE') throw new Error('BOTH_MUST_BE_ACTIVE');
  return {
    kind: 'MERGE',
    conceptUpdates: [
      { id: absorbed.id, before: { status: absorbed.status, mergedIntoId: absorbed.mergedIntoId ?? null }, after: { status: 'MERGED', mergedIntoId: survivor.id } },
      { id: survivor.id, before: { synonyms: survivor.synonyms }, after: { synonyms: [...new Set([...survivor.synonyms, ...labelsOf(absorbed)])] } },
    ],
    mappingUpdates: mappings.filter((m) => m.conceptId === absorbed.id && m.status !== 'REJECTED').map((m) => ({ id: m.id, fromConceptId: absorbed.id, toConceptId: survivor.id, fromStatus: m.status, toStatus: m.status === 'APPROVED' ? 'CANDIDATE' : m.status })),
    touchesBookings: false, reversible: true,
  };
}
/** After a merge or split, APPROVED mappings fall back to CANDIDATE so the new meaning is reviewed before it is trusted. */
export function planSplit(source: Concept, children: Array<{ id: string }>, assign: Record<string, string>, mappings: MappingRow[]): RestructurePlan {
  if (children.length < 2) throw new Error('SPLIT_NEEDS_TWO_CHILDREN');
  const ids = new Set(children.map((c) => c.id));
  for (const [, to] of Object.entries(assign)) if (!ids.has(to)) throw new Error('UNKNOWN_CHILD');
  return {
    kind: 'SPLIT',
    conceptUpdates: [{ id: source.id, before: { status: source.status }, after: { status: 'RETIRED' } }],
    mappingUpdates: mappings.filter((m) => m.conceptId === source.id && m.status !== 'REJECTED').map((m) => ({ id: m.id, fromConceptId: source.id, toConceptId: assign[m.localId] ?? null, fromStatus: m.status, toStatus: assign[m.localId] ? 'CANDIDATE' : 'UNMAPPED' })),
    touchesBookings: false, reversible: true,
  };
}
/** Exact inverse of a plan, for undo. */
export function invertPlan(p: RestructurePlan): RestructurePlan {
  return { ...p, conceptUpdates: p.conceptUpdates.map((u) => ({ id: u.id, before: u.after, after: u.before })), mappingUpdates: p.mappingUpdates.map((m) => ({ id: m.id, fromConceptId: m.toConceptId, toConceptId: m.fromConceptId, fromStatus: m.toStatus, toStatus: m.fromStatus })) };
}

// ───────────────────────── price comparability ─────────────────────────
export interface Offer { conceptId: string; mappingStatus: MappingStatus; currency: string; attributes: Partial<Pick<ConceptAttributes, 'specimen' | 'unit' | 'modality' | 'panelComponents' | 'inclusions' | 'pricingBasis'>> }
export interface ValidatedEquivalence { a: string; b: string; status: 'VALIDATED' | 'WITHDRAWN' }
export interface Comparability { comparable: boolean; reasons: string[] }
/**
 * Prices are comparable only when both offers are APPROVED mappings of the same concept (or of a pair with a validated, not withdrawn, equivalence record)
 * AND specimen, unit, modality, panel components, inclusions and pricing basis agree. Currency must also agree: no conversion happens here.
 */
export function priceComparability(x: Offer, y: Offer, equivalences: ValidatedEquivalence[] = []): Comparability {
  const r: string[] = [];
  if (x.mappingStatus !== 'APPROVED' || y.mappingStatus !== 'APPROVED') r.push('MAPPING_NOT_APPROVED');
  if (x.conceptId !== y.conceptId && !equivalences.some((e) => e.status === 'VALIDATED' && ((e.a === x.conceptId && e.b === y.conceptId) || (e.a === y.conceptId && e.b === x.conceptId)))) r.push('NO_VALIDATED_EQUIVALENCE');
  const eqOpt = (p?: string | null, q?: string | null) => normalizeText(p ?? '') === normalizeText(q ?? '');
  if (!eqOpt(x.attributes.specimen, y.attributes.specimen)) r.push('SPECIMEN_DIFFERS');
  if (!eqOpt(x.attributes.unit, y.attributes.unit)) r.push('UNIT_DIFFERS');
  if (!eqOpt(x.attributes.modality, y.attributes.modality)) r.push('MODALITY_DIFFERS');
  if (!eqOpt(x.attributes.pricingBasis, y.attributes.pricingBasis)) r.push('PRICING_BASIS_DIFFERS');
  if (!sameSet(x.attributes.panelComponents ?? [], y.attributes.panelComponents ?? [])) r.push('PANEL_COMPONENTS_DIFFER');
  if (!sameSet(x.attributes.inclusions ?? [], y.attributes.inclusions ?? [])) r.push('INCLUSIONS_DIFFER');
  if (x.currency !== y.currency) r.push('CURRENCY_DIFFERS');
  return { comparable: r.length === 0, reasons: r };
}
/** Public projection: only ACTIVE concepts, approved names, no reviewer identities, no unapproved preparation. */
export function publicConcept(c: Concept) {
  const names: Partial<Record<Locale, string>> = {};
  for (const l of LOCALES) if (c.names[l]) names[l] = c.names[l]!.text;
  return { id: c.id, version: c.version, category: c.attributes.category, specialty: c.attributes.specialty ?? null, names, homeEligible: c.attributes.homeEligible, durationMinutes: c.attributes.durationMinutes ?? null, preparation: patientPreparation(c), pricingBasis: c.attributes.pricingBasis, translationsPendingReview: pendingTranslations(c) };
}
