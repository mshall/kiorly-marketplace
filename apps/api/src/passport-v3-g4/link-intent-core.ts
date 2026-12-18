/**
 * PASSPORT V3 section 09 (g4): opaque, expiring link intents. PURE decision rules (no Nest, no Prisma).
 * An intent is a random reference. The URL, the QR payload and the push carry ONLY that reference: no health detail, no object id, no name, no token, no redirect target.
 * Two different actions exist and they never mix:
 *   PREVIEW  safe for link previews, crawlers and bots: changes nothing, discloses nothing but "open in Kiorly" (not even the kind or whether the reference exists).
 *   REDEEM   an authenticated call from the app or the web completion page: revalidates everything, returns the destination route, and consumes a one-time claim only when `confirmed`.
 * Opening a link never executes a payment, a grant or a check-in: the returned route leads to the screen that asks (registry `confirm: EXPLICIT`).
 */
import { createHash, randomBytes } from 'node:crypto';
import { entryFor, INTENT_REF_RE, appRouteFor, type DelegationNeed, type IntentKind } from './route-registry-core';

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const newIntentRef = (): string => `li_${randomBytes(16).toString('base64url')}`;
export const isIntentRef = (v: unknown): v is string => typeof v === 'string' && INTENT_REF_RE.test(v);
export const refHash = (ref: string): string => sha256(`intent:${ref}`);

export type IntentState = 'ISSUED' | 'REDEEMED' | 'REVOKED';
export interface IntentFacts {
  kind: IntentKind; state: IntentState; expiresAt: Date;
  /** Patient the object belongs to (null for a generic invitation). */
  subjectSub: string | null;
  /** Server-side object reference the app route needs. Never sent before the checks pass. */
  objectRef: string;
  redeemedBySub: string | null;
  minBuild: number;
}
export interface Delegation { principalSub: string; scopes: DelegationNeed[]; validTo: Date | null }
export interface CallerContext {
  now: Date;
  /** Authenticated account (null = not signed in). Server-derived, never a client claim. */
  sub: string | null;
  /** The acting context of the session (persona-core ContextRef subset). */
  persona: 'PERSONAL' | 'FAMILY_DELEGATE' | 'PROFESSIONAL' | 'BUSINESS_OWNER' | 'STAFF' | 'PRIVILEGED_ADMIN' | null;
  subjectRef: string | null;
  /** Native build number reported by the client (null = browser / PWA, which always supports the web route). */
  build: number | null;
  delegations: Delegation[];
  /** The person pressed "Yes, open this" on the recipient confirmation. */
  confirmed: boolean;
}

export type IntentOutcome =
  | { ok: true; route: string; confirmScreen: boolean; consume: boolean; replay: boolean; viaDelegation: boolean }
  | { ok: false; code: 'SIGN_IN_REQUIRED' | 'EXPIRED' | 'REVOKED' | 'ALREADY_REDEEMED' | 'UNSUPPORTED_BUILD' | 'WRONG_SUBJECT' | 'DELEGATED_CONFIRM_REQUIRED' | 'SWITCH_REQUIRED' | 'DELEGATION_INVALID' | 'NOT_FOUND' | 'CONFIRMATION_REQUIRED'; /** where the client may complete safely instead (never an arbitrary URL) */ webRoute?: string; switchTo?: { persona: 'PERSONAL' | 'FAMILY_DELEGATE'; subjectRef: string }; /** keep the reference across sign-in */ preserve?: boolean };

/**
 * Decide a REDEEM. Order matters (most restrictive first): state and lifetime, sign-in, build, subject and persona, delegation, one-time replay, confirmation.
 * Sign-in interrupted: the client keeps only the reference (`preserve`) and calls again; nothing was consumed.
 */
export function decideRedeem(f: IntentFacts, c: CallerContext): IntentOutcome {
  const e = entryFor(f.kind);
  if (f.state === 'REVOKED') return { ok: false, code: 'REVOKED' };
  if (f.expiresAt.getTime() <= c.now.getTime()) return { ok: false, code: 'EXPIRED' };
  if (!c.sub) return { ok: false, code: 'SIGN_IN_REQUIRED', preserve: true };
  // A native client below the build that has the destination (or with no native screen yet) completes on the secure web route; a browser or PWA always opens it.
  if (c.build !== null && (e.nativeBuild === null || c.build < Math.max(f.minBuild, e.nativeBuild))) return { ok: false, code: 'UNSUPPORTED_BUILD', webRoute: e.webRoute };
  let viaDelegation = false;
  if (e.subjectBound) {
    if (!f.subjectSub) return { ok: false, code: 'NOT_FOUND' };
    if (f.subjectSub !== c.sub) {
      // Another person's object: only a valid delegation of that person, for the needed scope, in the delegate context, with an explicit confirmation.
      const d = c.delegations.find((x) => x.principalSub === f.subjectSub);
      if (!d || (d.validTo && d.validTo.getTime() <= c.now.getTime()) || !d.scopes.includes(e.delegation)) return { ok: false, code: d ? 'DELEGATION_INVALID' : 'WRONG_SUBJECT' };
      if (c.persona !== 'FAMILY_DELEGATE' || c.subjectRef !== f.subjectSub) return { ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'FAMILY_DELEGATE', subjectRef: f.subjectSub } };
      if (!c.confirmed) return { ok: false, code: 'DELEGATED_CONFIRM_REQUIRED' };
      viaDelegation = true;
    } else if (c.persona !== 'PERSONAL' || c.subjectRef !== c.sub) {
      // The owner is signed in but acting in another context (a dependent, a professional hat): never render silently.
      return { ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'PERSONAL', subjectRef: c.sub } };
    }
  } else if (c.persona !== 'PERSONAL' || c.subjectRef !== c.sub) {
    return { ok: false, code: 'SWITCH_REQUIRED', switchTo: { persona: 'PERSONAL', subjectRef: c.sub } };
  }
  if (f.state === 'REDEEMED') {
    // A repeat by the same account is idempotent (reopening after a crash); anyone else cannot reuse a one-time claim.
    if (f.redeemedBySub === c.sub) return { ok: true, route: appRouteFor(f.kind, f.objectRef), confirmScreen: e.confirm === 'EXPLICIT', consume: false, replay: true, viaDelegation };
    return { ok: false, code: 'ALREADY_REDEEMED' };
  }
  if (e.oneTime && !c.confirmed) {
    // Opening shows the confirmation screen; the claim is consumed only by the confirmed call. A preview or a bare open never consumes.
    return { ok: true, route: appRouteFor(f.kind, f.objectRef), confirmScreen: true, consume: false, replay: false, viaDelegation };
  }
  return { ok: true, route: appRouteFor(f.kind, f.objectRef), confirmScreen: e.confirm === 'EXPLICIT', consume: e.oneTime && c.confirmed, replay: false, viaDelegation };
}

/**
 * PREVIEW for anything unauthenticated (browser, link-preview bot, crawler, the web completion page before sign-in). Identical body for unknown, expired, revoked and valid
 * references: nothing is learned about the object, the kind, the patient or whether a reference exists. No side effect.
 */
export const PREVIEW_BODY = { action: 'OPEN_IN_KIORLY', signInRequired: true, webCompletion: true } as const;
export const previewPublic = (): typeof PREVIEW_BODY => PREVIEW_BODY;

/** Intent creation rules. TTL is the registry default, capped; a caller may only shorten it. */
export function issueWindow(kind: IntentKind, now: Date, requestedTtlMs?: number): Date {
  const max = entryFor(kind).ttlMs;
  const ttl = requestedTtlMs && Number.isFinite(requestedTtlMs) && requestedTtlMs > 0 ? Math.min(requestedTtlMs, max) : max;
  return new Date(now.getTime() + ttl);
}
const OBJECT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
export const isObjectRef = (v: unknown): v is string => typeof v === 'string' && OBJECT_REF_RE.test(v);

/** What the client must erase on logout, persona change or revoked context: the pending reference and the push bindings of that context. */
export function clearOnContextChange(pending: { ref: string; partition: string } | null, leaving: { partition: string } | 'ALL'): { clearPending: boolean; revokePushPartition: string | 'ALL' } {
  const clearPending = !!pending && (leaving === 'ALL' || pending.partition === leaving.partition);
  return { clearPending, revokePushPartition: leaving === 'ALL' ? 'ALL' : leaving.partition };
}

/** Which intent kinds a signed partner product may issue. Platform-only kinds (marketplace invitation) are never partner-issued. */
export const PARTNER_ISSUABLE: Record<'CLINIC' | 'PHARMACY' | 'LAB' | 'RADIOLOGY' | 'DENTAL', readonly IntentKind[]> = {
  CLINIC: ['CLINIC_APPOINTMENT', 'NURSING_VISIT', 'ARRIVAL_CHECKIN', 'SHARING_CONSENT', 'PAYMENT_CHECKOUT', 'PROVIDER_INVITE'],
  PHARMACY: ['PHARMACY_RECEIPT', 'SHARING_CONSENT', 'PAYMENT_CHECKOUT', 'PROVIDER_INVITE'],
  LAB: ['LAB_RESULT', 'ARRIVAL_CHECKIN', 'SHARING_CONSENT', 'PAYMENT_CHECKOUT', 'PROVIDER_INVITE'],
  RADIOLOGY: ['IMAGING_REPORT', 'ARRIVAL_CHECKIN', 'SHARING_CONSENT', 'PAYMENT_CHECKOUT', 'PROVIDER_INVITE'],
  DENTAL: ['DENTAL_PLAN', 'ARRIVAL_CHECKIN', 'SHARING_CONSENT', 'PAYMENT_CHECKOUT', 'PROVIDER_INVITE'],
};
export const partnerMayIssue = (product: string, kind: IntentKind): boolean => (PARTNER_ISSUABLE as Record<string, readonly IntentKind[] | undefined>)[product]?.includes(kind) ?? false;
