/**
 * Marketplace listing drafts (PASSPORT_SCALE_01 s09). Pure: readiness score, hard gates, diff, material change, validation and the publication allow-list.
 * A listing is a PRIVATE, VERSIONED projection of publishable data; nothing becomes public until every hard gate passes AND the provider explicitly consented.
 */
export const READINESS_FORMULA_VERSION = 'readiness-v1';
export const READINESS_WEIGHTS = { profile: 15, verification: 20, servicePricing: 15, clinicians: 10, availability: 15, media: 5, location: 5, operational: 10, policies: 5 } as const;
export type ComponentKey = keyof typeof READINESS_WEIGHTS;
export const COMPONENT_KEYS = Object.keys(READINESS_WEIGHTS) as ComponentKey[];
/** Minimum weighted score to publish. A parameter of the versioned formula, not a hard gate: the gates below hold at any score. */
export const PUBLISH_THRESHOLD = 70;
export const CURRENT_TERMS_VERSION = 'marketplace-terms-2026-12';
export const SUBJECT_KINDS = ['PROVIDER', 'BRANCH', 'PRACTITIONER'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
/** Components an approved alternate rubric may mark not applicable (verification and policies never). */
const EXCLUDABLE: ComponentKey[] = ['clinicians', 'availability', 'media', 'location', 'operational', 'servicePricing'];

export type ListingFields = {
  displayName?: string; bio?: string; specialty?: string; languages?: string[]; accessibility?: string[];
  publicContact?: { phone?: string; email?: string; website?: string };
  services?: { code: string; name: string; priceMinor: number; currency: string }[];
  schedules?: { weekday: number; from: string; to: string }[];
  paymentMethods?: string[]; insurance?: string[];
  media?: { key: string; kind: string; rightsConfirmed: boolean; approved: boolean }[];
  clinicians?: { ref: string; name: string; specialty?: string }[];
  location?: { city?: string; district?: string; lat?: number; lng?: number };
  cancellationPolicy?: { text?: string; freeUntilHours?: number };
  [k: string]: unknown;
};
/** Server-side facts the provider cannot edit: they come from the registries, the capacity ledger and the consent record. */
export type ListingFacts = {
  verification: 'VERIFIED' | 'PENDING' | 'NOT_VERIFIED' | 'EXPIRED' | 'REVOKED' | 'UNKNOWN';
  license: 'VALID' | 'EXPIRED' | 'MISSING' | 'UNKNOWN';
  termsAcceptedVersion: string | null;
  consent: { at: string; by: string; listingVersion: number } | null;
  safetyHold: boolean;
  /** Distinct days in the next 14 with at least one open slot in the capacity ledger. */
  liveCapacityDays: number;
  operationalIntegration: boolean;
  calendarFresh: boolean;
};
export type AlternateRubric = { id: string; approvedBy: string; approvedAt: string; notApplicable: ComponentKey[] };
export type Check = { id: string; ok: boolean; fix: string };
export type Contribution = { key: ComponentKey; weight: number; earned: number; applicable: boolean; checks: Check[]; missing: string[] };
export type Readiness = {
  formulaVersion: string; score: number; contributions: Contribution[];
  gates: { verification: boolean; license: boolean; terms: boolean; consent: boolean; operationalSafety: boolean };
  blockedBy: string[]; canPublish: boolean; rubric: string;
};

const nonEmpty = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
const arr = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);

function checksFor(key: ComponentKey, f: ListingFields, x: ListingFacts): Check[] {
  switch (key) {
    case 'profile': return [
      { id: 'displayName', ok: nonEmpty(f.displayName), fix: 'Add a display name' },
      { id: 'bio', ok: nonEmpty(f.bio) && f.bio!.trim().length >= 20, fix: 'Add a description of at least 20 characters' },
      { id: 'languages', ok: arr(f.languages).length > 0, fix: 'List the languages spoken' },
      { id: 'publicContact', ok: nonEmpty(f.publicContact?.phone) || nonEmpty(f.publicContact?.email), fix: 'Add a public phone or email' },
      { id: 'accessibility', ok: Array.isArray(f.accessibility), fix: 'State accessibility (an empty list means none offered)' },
    ];
    case 'verification': return [{ id: 'verified', ok: x.verification === 'VERIFIED', fix: 'Complete Kiorly verification' }];
    case 'servicePricing': return [
      { id: 'services', ok: arr(f.services).length > 0, fix: 'Add at least one service' },
      { id: 'prices', ok: arr(f.services).length > 0 && arr(f.services).every((s) => Number.isInteger(s.priceMinor) && s.priceMinor >= 0 && /^[A-Z]{3}$/.test(s.currency ?? '')), fix: 'Every service needs a price and currency' },
      { id: 'payments', ok: arr(f.paymentMethods).length > 0, fix: 'List accepted payment methods' },
      { id: 'insurance', ok: Array.isArray(f.insurance), fix: 'State accepted insurance (an empty list means none)' },
    ];
    case 'clinicians': return [
      { id: 'clinicians', ok: arr(f.clinicians).length > 0, fix: 'Add at least one clinician' },
      { id: 'specialty', ok: arr(f.clinicians).length > 0 && arr(f.clinicians).every((c) => nonEmpty(c.specialty)) || nonEmpty(f.specialty), fix: 'Every clinician needs a specialty' },
    ];
    case 'availability': return [
      { id: 'schedules', ok: arr(f.schedules).length > 0, fix: 'Publish working hours' },
      { id: 'liveCapacity', ok: x.liveCapacityDays > 0, fix: 'Publish bookable capacity for the next 14 days' },
    ];
    case 'media': return [{ id: 'approvedMedia', ok: arr(f.media).some((m) => m.approved && m.rightsConfirmed), fix: 'Add media with confirmed rights and approval' }];
    case 'location': return [
      { id: 'cityDistrict', ok: nonEmpty(f.location?.city) && nonEmpty(f.location?.district), fix: 'Add city and district' },
      { id: 'coordinates', ok: typeof f.location?.lat === 'number' && typeof f.location?.lng === 'number', fix: 'Add map coordinates' },
    ];
    case 'operational': return [
      { id: 'integration', ok: x.operationalIntegration, fix: 'Connect the provider system so availability is live' },
      { id: 'calendarFresh', ok: x.calendarFresh, fix: 'Refresh the calendar sync (it is stale)' },
    ];
    case 'policies': return [
      { id: 'cancellationText', ok: nonEmpty(f.cancellationPolicy?.text), fix: 'Write the cancellation policy' },
      { id: 'freeUntil', ok: Number.isInteger(f.cancellationPolicy?.freeUntilHours) && f.cancellationPolicy!.freeUntilHours! >= 0, fix: 'State the free-cancellation window in hours' },
    ];
  }
}

/** Valid only when it carries an approver and cannot exclude verification or policies. */
export function rubricUsable(r: AlternateRubric | undefined | null): r is AlternateRubric {
  return !!r && nonEmpty(r.approvedBy) && nonEmpty(r.approvedAt) && r.notApplicable.every((k) => EXCLUDABLE.includes(k));
}

export function computeReadiness(f: ListingFields, x: ListingFacts, opts: { listingVersion: number; rubric?: AlternateRubric | null } = { listingVersion: 0 }): Readiness {
  const rubric = rubricUsable(opts.rubric) ? opts.rubric : null;
  const contributions: Contribution[] = COMPONENT_KEYS.map((key) => {
    const applicable = !(rubric && rubric.notApplicable.includes(key));
    const checks = applicable ? checksFor(key, f, x) : [];
    const passed = checks.filter((c) => c.ok).length;
    const weight = READINESS_WEIGHTS[key];
    return { key, weight, applicable, checks, earned: applicable ? Math.round((weight * passed) / checks.length * 100) / 100 : 0, missing: checks.filter((c) => !c.ok).map((c) => c.id) };
  });
  const applicableWeight = contributions.filter((c) => c.applicable).reduce((s, c) => s + c.weight, 0);
  const earned = contributions.reduce((s, c) => s + c.earned, 0);
  const score = Math.round((earned / applicableWeight) * 100);
  const gates = {
    verification: x.verification === 'VERIFIED',
    license: x.license === 'VALID',
    terms: x.termsAcceptedVersion === CURRENT_TERMS_VERSION,
    consent: !!x.consent && x.consent.listingVersion === opts.listingVersion,
    operationalSafety: !x.safetyHold,
  };
  const blockedBy: string[] = (Object.keys(gates) as (keyof typeof gates)[]).filter((g) => !gates[g]);
  if (score < PUBLISH_THRESHOLD) blockedBy.push('score');
  return { formulaVersion: READINESS_FORMULA_VERSION, score, contributions, gates, blockedBy, canPublish: blockedBy.length === 0, rubric: rubric ? rubric.id : 'STANDARD' };
}

// ── validation, diff, material change ──
export type FieldError = { path: string; code: string };
export function validateFields(f: ListingFields): FieldError[] {
  const e: FieldError[] = [];
  const bad = (path: string, code: string) => e.push({ path, code });
  if (f.displayName !== undefined && (!nonEmpty(f.displayName) || f.displayName.length > 120)) bad('displayName', 'INVALID_LENGTH');
  if (f.bio !== undefined && (typeof f.bio !== 'string' || f.bio.length > 2000)) bad('bio', 'INVALID_LENGTH');
  const phone = f.publicContact?.phone; if (phone !== undefined && !/^\+?[0-9 ()-]{6,20}$/.test(phone)) bad('publicContact.phone', 'INVALID_FORMAT');
  const mail = f.publicContact?.email; if (mail !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) bad('publicContact.email', 'INVALID_FORMAT');
  arr(f.services).forEach((s, i) => {
    if (!nonEmpty(s.name)) bad(`services[${i}].name`, 'REQUIRED');
    if (!Number.isInteger(s.priceMinor) || s.priceMinor < 0) bad(`services[${i}].priceMinor`, 'INVALID_AMOUNT');
    if (!/^[A-Z]{3}$/.test(s.currency ?? '')) bad(`services[${i}].currency`, 'INVALID_CURRENCY');
  });
  arr(f.schedules).forEach((s, i) => {
    if (!Number.isInteger(s.weekday) || s.weekday < 0 || s.weekday > 6) bad(`schedules[${i}].weekday`, 'INVALID_WEEKDAY');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.from ?? '') || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.to ?? '') || s.from >= s.to) bad(`schedules[${i}]`, 'INVALID_WINDOW');
  });
  const l = f.location; if (l) {
    if (l.lat !== undefined && (typeof l.lat !== 'number' || l.lat < -90 || l.lat > 90)) bad('location.lat', 'OUT_OF_RANGE');
    if (l.lng !== undefined && (typeof l.lng !== 'number' || l.lng < -180 || l.lng > 180)) bad('location.lng', 'OUT_OF_RANGE');
  }
  const c = f.cancellationPolicy?.freeUntilHours; if (c !== undefined && (!Number.isInteger(c) || c < 0 || c > 24 * 30)) bad('cancellationPolicy.freeUntilHours', 'OUT_OF_RANGE');
  arr(f.media).forEach((m, i) => { if (m.approved && !m.rightsConfirmed) bad(`media[${i}]`, 'APPROVED_WITHOUT_RIGHTS'); });
  for (const k of Object.keys(f)) if (!PUBLISHABLE_KEYS.includes(k as never)) bad(k, 'NOT_PUBLISHABLE_FIELD');
  return e;
}

/** The ONLY keys a listing may carry. Licence documents, licence numbers and anything else are rejected at write, so they cannot reach a projection. */
export const PUBLISHABLE_KEYS = ['displayName', 'bio', 'specialty', 'languages', 'accessibility', 'publicContact', 'services', 'schedules', 'paymentMethods', 'insurance', 'media', 'clinicians', 'location', 'cancellationPolicy'] as const;
/** Fields whose change needs a new approval: money, who and where, what the patient is promised. */
export const MATERIAL_KEYS: readonly string[] = ['displayName', 'services', 'paymentMethods', 'insurance', 'media', 'clinicians', 'location', 'cancellationPolicy', 'publicContact', 'specialty'];

const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as object).sort(([a], [b]) => a.localeCompare(b))) : val));
export type FieldDiff = { field: string; before: unknown; after: unknown; material: boolean };
export function diffListing(source: ListingFields, edited: ListingFields): FieldDiff[] {
  const keys = [...new Set([...Object.keys(source), ...Object.keys(edited)])].sort();
  return keys.filter((k) => stable(source[k]) !== stable(edited[k])).map((k) => ({ field: k, before: source[k] ?? null, after: edited[k] ?? null, material: MATERIAL_KEYS.includes(k) }));
}
export const hasMaterialChange = (a: ListingFields, b: ListingFields) => diffListing(a, b).some((d) => d.material);
export const snapshotHash = (f: ListingFields): string => { let h = 5381; for (const ch of stable(f)) h = ((h << 5) + h + ch.charCodeAt(0)) | 0; return (h >>> 0).toString(16).padStart(8, '0'); };

export type StaleWarning = { code: 'SOURCE_CHANGED' | 'FACTS_OLD' | 'LISTING_OLD'; detail: string };
export function staleWarnings(o: { draftSourceHash: string; currentSourceHash: string; updatedAt: Date; now: Date; maxAgeDays?: number; calendarFresh: boolean }): StaleWarning[] {
  const w: StaleWarning[] = [];
  if (o.draftSourceHash !== o.currentSourceHash) w.push({ code: 'SOURCE_CHANGED', detail: 'The provider source changed after this draft was made; compare and resubmit' });
  if (!o.calendarFresh) w.push({ code: 'FACTS_OLD', detail: 'The calendar sync is stale' });
  if ((o.now.getTime() - o.updatedAt.getTime()) / 86_400_000 > (o.maxAgeDays ?? 30)) w.push({ code: 'LISTING_OLD', detail: 'Not reviewed for over 30 days' });
  return w;
}

// ── lifecycle ──
export type ListingStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PUBLISHED' | 'PAUSED' | 'UNPUBLISHED';
const EDGES: Record<ListingStatus, ListingStatus[]> = {
  DRAFT: ['SUBMITTED'], SUBMITTED: ['APPROVED', 'DRAFT'], APPROVED: ['PUBLISHED', 'DRAFT', 'UNPUBLISHED'],
  PUBLISHED: ['PAUSED', 'UNPUBLISHED'], PAUSED: ['PUBLISHED', 'UNPUBLISHED'], UNPUBLISHED: ['DRAFT'],
};
export const canMove = (from: ListingStatus, to: ListingStatus) => EDGES[from]?.includes(to) ?? false;
/** Editing a version that is not live resets it to DRAFT and clears approval and consent (a live version is never edited in place: the edit is a new version). */
export const EDITABLE: ListingStatus[] = ['DRAFT', 'SUBMITTED', 'APPROVED'];

/** Public projection: the allow-list, approved media with confirmed rights only, never anything else. Sponsored content carries its label. */
export function publicProjection(f: ListingFields, o: { sponsored?: boolean } = {}) {
  const pick: Record<string, unknown> = {};
  for (const k of PUBLISHABLE_KEYS) if (f[k] !== undefined) pick[k] = f[k];
  if (Array.isArray(f.media)) pick.media = f.media.filter((m) => m.approved && m.rightsConfirmed).map((m) => ({ key: m.key, kind: m.kind }));
  return { ...pick, ...(o.sponsored ? { sponsorship: { label: 'SPONSORED' } } : {}) };
}
