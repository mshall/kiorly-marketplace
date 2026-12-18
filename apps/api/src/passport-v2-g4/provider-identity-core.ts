/**
 * PASSPORT V2 s10 global provider identity: pure rules. No Nest, no Prisma.
 * Parent: Registry* (practitioner, facility, affiliation, privilege), IdentityCredential (credential-rules) and the professional calendar (exclusion constraint). Reused, not forked.
 * Delta: per-jurisdiction and per-site evaluation, disputed affiliation, publication consent per site and market, other-facility busy projection, duplicate review.
 */
import { normalizeText } from './service-catalog-core';

export const SITE_ROLES = ['OWNER', 'EMPLOYEE', 'CONTRACTOR', 'VISITING'] as const;
export type SiteRole = (typeof SITE_ROLES)[number];
export const AFFILIATION_STATES = ['REQUESTED', 'ACTIVE', 'DISPUTED', 'SUSPENDED', 'ENDED', 'REJECTED'] as const;
export type AffiliationState = (typeof AFFILIATION_STATES)[number];

export interface CredentialFact {
  type: string; market: string; status: string; effectiveFrom: Date; expiresAt: Date | null;
  /** Empty means every site of the market; otherwise only the listed facility ids. */
  scope: string[];
}
const validAt = (c: CredentialFact, at: Date) => c.status === 'VERIFIED' && c.effectiveFrom <= at && (!c.expiresAt || c.expiresAt > at);

export interface SiteFacts {
  facilityId: string;
  facilityMarket: string;
  facilityStatus: string;
  role: SiteRole;
  affiliation: { status: AffiliationState; validFrom: Date; validTo: Date | null } | null;
  /** Consent to publish this professional at this site in this market. */
  publication: { status: 'GRANTED' | 'WITHDRAWN' | 'PENDING'; market: string; facilityId: string } | null;
}
export interface SiteDecision { bookable: boolean; publishable: boolean; reasons: string[] }

/**
 * Whether one practitioner may take bookings and be shown at ONE site, judged with that site's market and scope only. An expired credential
 * at one site or market never changes the answer for another. A DISPUTED affiliation stops that site only, and nothing about the dispute is public.
 */
export function evaluateSite(credentials: CredentialFact[], s: SiteFacts, at: Date): SiteDecision {
  const r: string[] = [];
  const relevant = credentials.filter((c) => c.market === s.facilityMarket && (c.scope.length === 0 || c.scope.includes(s.facilityId)));
  const licences = relevant.filter((c) => c.type === 'PROFESSIONAL_LICENCE');
  if (!licences.some((c) => validAt(c, at))) r.push(licences.length ? 'LICENCE_NOT_VALID_IN_MARKET' : 'LICENCE_MISSING_IN_MARKET');
  // Any scoped credential that was once decided and is no longer valid blocks that site (a site-level certificate expiring is not hidden by a valid licence).
  for (const c of relevant) if (c.type !== 'PROFESSIONAL_LICENCE' && c.scope.includes(s.facilityId) && ['VERIFIED', 'SUSPENDED', 'REVOKED'].includes(c.status) && !validAt(c, at)) r.push(`SITE_CREDENTIAL_NOT_VALID:${c.type}`);
  const a = s.affiliation;
  if (!a) r.push('NO_AFFILIATION');
  else if (a.status === 'DISPUTED') r.push('AFFILIATION_DISPUTED');
  else if (a.status !== 'ACTIVE') r.push('AFFILIATION_NOT_ACTIVE');
  else if (a.validFrom > at || (a.validTo && a.validTo <= at)) r.push('AFFILIATION_OUTSIDE_DATES');
  if (s.facilityStatus !== 'VERIFIED') r.push('FACILITY_NOT_VERIFIED');
  const bookable = r.length === 0;
  const consent = s.publication && s.publication.status === 'GRANTED' && s.publication.market === s.facilityMarket && s.publication.facilityId === s.facilityId;
  if (!consent) r.push('PUBLICATION_CONSENT_MISSING');
  return { bookable, publishable: bookable && !!consent, reasons: [...new Set(r)].sort() };
}

// ───────────────────────── commitments across facilities ─────────────────────────
export interface CalendarEntry { facilityId: string | null; blockedFrom: Date; blockedTo: Date; state: string; privateTitle?: string | null; source?: string; sourceRef?: string; category?: string }
export interface BusyBlock { from: string; to: string; kind: 'BUSY'; own?: true }
/** What one facility may see of the same practitioner's time: its own entries as busy blocks it can open, every other facility's as an opaque BUSY block (no facility, title, source or reference). */
export function busyProjection(entries: CalendarEntry[], viewerFacilityId: string): BusyBlock[] {
  return entries.filter((e) => ['HELD', 'CONFIRMED'].includes(e.state))
    .map((e) => ({ from: e.blockedFrom.toISOString(), to: e.blockedTo.toISOString(), kind: 'BUSY' as const, ...(e.facilityId === viewerFacilityId ? { own: true as const } : {}) }))
    .sort((a, b) => a.from.localeCompare(b.from));
}
export const overlaps = (aFrom: Date, aTo: Date, bFrom: Date, bTo: Date) => aFrom < bTo && bFrom < aTo;
/** A new commitment conflicts when any live entry anywhere overlaps. The reason says only that the practitioner is unavailable. */
export function commitmentConflict(entries: CalendarEntry[], from: Date, to: Date): { conflict: boolean; reason: 'PRACTITIONER_UNAVAILABLE' | null } {
  const hit = entries.some((e) => ['HELD', 'CONFIRMED'].includes(e.state) && overlaps(e.blockedFrom, e.blockedTo, from, to));
  return { conflict: hit, reason: hit ? 'PRACTITIONER_UNAVAILABLE' : null };
}

// ───────────────────────── duplicate profiles ─────────────────────────
export interface ProfileFacts { id: string; market: string; nameEn: string; nameAr?: string | null; specialty: string; licenceAuthority: string; licenceNumber: string; accountSub?: string | null }
/** 0..100. Same licence in the same market is 100; otherwise name and specialty similarity. Only ever opens a review case. */
export function duplicateScore(a: ProfileFacts, b: ProfileFacts): { score: number; signals: string[] } {
  if (a.id === b.id) return { score: 0, signals: [] };
  const s: string[] = [];
  if (a.market === b.market && a.licenceAuthority === b.licenceAuthority && normalizeText(a.licenceNumber) === normalizeText(b.licenceNumber)) return { score: 100, signals: ['SAME_LICENCE'] };
  let score = 0;
  const ta = new Set(normalizeText(a.nameEn).split(' ')), tb = new Set(normalizeText(b.nameEn).split(' '));
  const inter = [...ta].filter((t) => tb.has(t)).length, union = new Set([...ta, ...tb]).size;
  const nameSim = union ? inter / union : 0;
  if (nameSim >= 0.75) { score += 50; s.push('NAME_SIMILAR'); }
  if (a.nameAr && b.nameAr && normalizeText(a.nameAr) === normalizeText(b.nameAr)) { score += 20; s.push('ARABIC_NAME_SAME'); }
  if (normalizeText(a.specialty) === normalizeText(b.specialty)) { score += 15; s.push('SPECIALTY_SAME'); }
  if (a.accountSub && a.accountSub === b.accountSub) { score += 30; s.push('SAME_ACCOUNT'); }
  return { score: Math.min(99, score), signals: s };
}
export const DUPLICATE_REVIEW_THRESHOLD = 60;
export const DUPLICATE_STATES = ['OPEN', 'MERGED', 'KEPT_SEPARATE', 'ESCALATED', 'UNMERGED'] as const;
export type DuplicateState = (typeof DUPLICATE_STATES)[number];
const DUP_NEXT: Record<DuplicateState, readonly DuplicateState[]> = { OPEN: ['MERGED', 'KEPT_SEPARATE', 'ESCALATED'], ESCALATED: ['MERGED', 'KEPT_SEPARATE'], MERGED: ['UNMERGED'], KEPT_SEPARATE: ['OPEN'], UNMERGED: ['OPEN'] };
/** The reviewer who decides is never the person who opened the case; a merge cannot cross markets. Returns a reason code or null. */
export function duplicateDecisionError(i: { from: DuplicateState; to: DuplicateState; actor: string; openedBy: string; sameMarket: boolean }): string | null {
  if (!(DUP_NEXT[i.from] ?? []).includes(i.to)) return 'ILLEGAL_TRANSITION';
  if (i.to === 'MERGED' && !i.sameMarket) return 'CROSS_MARKET_MERGE';
  if (['MERGED', 'KEPT_SEPARATE'].includes(i.to) && i.actor === i.openedBy) return 'SELF_REVIEW';
  return null;
}
export const AFFILIATION_DISPUTE_STATES = ['OPEN', 'UPHELD', 'DISMISSED'] as const;
