/**
 * Depth Master 06.05: who may act for whom. Pure rules; the service reads the rows afresh on EVERY request, so a revoked or expired grant is denied on the next one.
 * Relations: SELF, GUARDIAN (a dependant of this account, until the age of majority) and DELEGATE (an adult who accepted a scoped, expiring grant).
 * A delegate sees the owner only, never the owner's dependants (no transitive access), and only the categories the grant names.
 */
import { CATEGORIES, personRef, type Category } from './timeline.core';

export const GRANT_MAX_DAYS = 365;
/** Grants issued before scopes existed (N04 family view: schedule, care plan, visit summaries, invoices). Results, imaging and prescriptions need an explicit scope. */
export const LEGACY_SCOPES: readonly Category[] = ['VISITS', 'CARE_PLANS', 'FOLLOW_UPS', 'RECEIPTS'];

export interface DependantRow { id: string; guardianSub: string; expiresAt: Date | null; deletedAt: Date | null }
export interface GrantRow { id: string; ownerSub: string; memberSub: string; status: string; expiresAt: Date; revokedAt: Date | null; scopes: readonly string[] }
export interface ActingRequest { dependantId?: string | null; ownerSub?: string | null }
export type ActingCode =
  | 'OK' | 'NOT_GUARDIAN' | 'DEPENDANT_AGE_OF_MAJORITY' | 'GRANT_NOT_FOUND' | 'GRANT_NOT_ACCEPTED' | 'GRANT_REVOKED' | 'GRANT_EXPIRED' | 'AMBIGUOUS_PERSON';

export interface ActingResult {
  allowed: boolean;
  code: ActingCode;
  relation: 'SELF' | 'GUARDIAN' | 'DELEGATE' | null;
  person: string | null;
  /** null = every category. */
  categories: ReadonlySet<Category> | null;
  /** What the app shows on every screen so nobody acts as the wrong person. Ids only; the name is read separately. */
  indicator: { relation: 'SELF' | 'GUARDIAN' | 'DELEGATE'; person: string; expiresAt: string | null } | null;
}

const deny = (code: ActingCode): ActingResult => ({ allowed: false, code, relation: null, person: null, categories: null, indicator: null });

export function grantCategories(scopes: readonly string[]): ReadonlySet<Category> {
  const named = scopes.filter((s): s is Category => (CATEGORIES as readonly string[]).includes(s));
  return new Set(named.length ? named : LEGACY_SCOPES);
}

/** AH-C2 P12-12b: the guardian decision the owner answered (G1 `guardianFacts`); the Marketplace keeps no authority to decide it from a local row. */
export interface ActingGuardian { linked: boolean; expired: boolean }
/** `dependants` stays only for the legacy in-memory callers/tests; the service passes `guardian` (owner decision) and, while F1 is founder-pending, `indicatorExpiresAt` for the screen label. */
export interface ActingData { dependants?: readonly DependantRow[]; guardian?: ActingGuardian | null; indicatorExpiresAt?: Date | null; grants: readonly GrantRow[] }
export function resolveActing(actorSub: string, req: ActingRequest, data: ActingData, now: Date): ActingResult {
  if (req.dependantId && req.ownerSub) return deny('AMBIGUOUS_PERSON'); // one person at a time, never two
  if (req.ownerSub && req.ownerSub !== actorSub) {
    const g = data.grants.filter((x) => x.ownerSub === req.ownerSub && x.memberSub === actorSub).sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())[0];
    if (!g) return deny('GRANT_NOT_FOUND');
    if (g.revokedAt || g.status === 'REVOKED') return deny('GRANT_REVOKED');
    if (g.status !== 'ACTIVE') return deny('GRANT_NOT_ACCEPTED');
    if (g.expiresAt <= now) return deny('GRANT_EXPIRED');
    return { allowed: true, code: 'OK', relation: 'DELEGATE', person: personRef(g.ownerSub), categories: grantCategories(g.scopes), indicator: { relation: 'DELEGATE', person: personRef(g.ownerSub), expiresAt: g.expiresAt.toISOString() } };
  }
  if (req.dependantId) {
    const d = data.guardian ? null : data.dependants?.find((x) => x.id === req.dependantId && x.guardianSub === actorSub && !x.deletedAt);
    // P12-12b: with `guardian` supplied the decision is the owner's G1 answer only (linked ignores expiry; expired keeps D1's own DEPENDANT_AGE_OF_MAJORITY history code).
    const linked = data.guardian ? data.guardian.linked === true : !!d;
    const expired = data.guardian ? data.guardian.expired === true : !!(d?.expiresAt && d.expiresAt <= now);
    if (!linked) return deny('NOT_GUARDIAN');
    if (expired) return deny('DEPENDANT_AGE_OF_MAJORITY'); // from this day the person is reached only through their own account or a grant they give
    const expiresAt = data.indicatorExpiresAt !== undefined ? data.indicatorExpiresAt : (d?.expiresAt ?? null);
    return { allowed: true, code: 'OK', relation: 'GUARDIAN', person: personRef(actorSub, req.dependantId), categories: null, indicator: { relation: 'GUARDIAN', person: personRef(actorSub, req.dependantId), expiresAt: expiresAt?.toISOString() ?? null } };
  }
  return { allowed: true, code: 'OK', relation: 'SELF', person: personRef(actorSub), categories: null, indicator: { relation: 'SELF', person: personRef(actorSub), expiresAt: null } };
}

/** Grant creation rules: scopes must be known, the term at most a year, and RECEIPTS payment rights are a separate decision (VIEW_AND_PAY stays in the N04 flow). */
export function validateGrantRequest(scopes: readonly string[], days: number): { ok: true; scopes: Category[] } | { ok: false; code: 'SCOPES_REQUIRED' | 'SCOPE_UNKNOWN' | 'DAYS_INVALID' } {
  if (!Number.isInteger(days) || days < 1 || days > GRANT_MAX_DAYS) return { ok: false, code: 'DAYS_INVALID' };
  if (!scopes.length) return { ok: false, code: 'SCOPES_REQUIRED' };
  if (!scopes.every((s) => (CATEGORIES as readonly string[]).includes(s))) return { ok: false, code: 'SCOPE_UNKNOWN' };
  return { ok: true, scopes: [...new Set(scopes)] as Category[] };
}
