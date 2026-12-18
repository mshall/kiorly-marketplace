/**
 * PASSPORT_V2 section 17 (g5): anonymous journey. PURE rules. A visitor chooses service, branch, provider, time, locale and takes a permitted quote BEFORE signing in. The journey keeps
 * ONLY that selection (an allow-list; no identity, no form data, no health data), resumes on another device through a one-time secret plus a short proof, rotates its session secret on every
 * use, binds to a patient only at an explicit confirmation by an authenticated person, and revalidates price, availability, plan and patient before any commitment.
 * Extends ps-05 booking (slots, holds) and ps-02 identity (the authenticated subject); it creates no account, profile or booking by itself.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const SNAPSHOT_KEYS = ['serviceCode', 'orgId', 'branchId', 'providerId', 'slotIds', 'startsAt', 'locale', 'quote'] as const;
export const QUOTE_KEYS = ['quoteId', 'priceMinor', 'currency', 'planId', 'quotedAt', 'validUntil', 'availabilityVersion'] as const;
export const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
export interface Quote { quoteId: string; priceMinor: number; currency: string; planId: string | null; quotedAt: string; validUntil: string; availabilityVersion: number }
export interface Snapshot { serviceCode: string; orgId: string; branchId?: string | null; providerId?: string | null; slotIds: string[]; startsAt: string; locale: string; quote?: Quote | null }
export type SnapshotCheck = { ok: true; value: Snapshot } | { ok: false; code: 'FIELD_NOT_ALLOWED' | 'FIELD_INVALID'; field: string };

const KEYLIKE = /^[A-Za-z0-9_.:-]{1,120}$/;
/** Health-looking or identity-looking values are refused even inside allowed keys (a service code is a catalogue key, never free text). */
export function validateSnapshot(raw: Record<string, unknown>): SnapshotCheck {
  for (const k of Object.keys(raw)) if (!(SNAPSHOT_KEYS as readonly string[]).includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', field: k };
  const b = raw as Partial<Snapshot>;
  if (typeof b.serviceCode !== 'string' || !KEYLIKE.test(b.serviceCode)) return { ok: false, code: 'FIELD_INVALID', field: 'serviceCode' };
  if (typeof b.orgId !== 'string' || !KEYLIKE.test(b.orgId)) return { ok: false, code: 'FIELD_INVALID', field: 'orgId' };
  for (const k of ['branchId', 'providerId'] as const) if (b[k] != null && (typeof b[k] !== 'string' || !KEYLIKE.test(b[k] as string))) return { ok: false, code: 'FIELD_INVALID', field: k };
  if (!Array.isArray(b.slotIds) || b.slotIds.length < 1 || b.slotIds.length > 6 || b.slotIds.some((s) => typeof s !== 'string' || !KEYLIKE.test(s))) return { ok: false, code: 'FIELD_INVALID', field: 'slotIds' };
  if (typeof b.startsAt !== 'string' || Number.isNaN(Date.parse(b.startsAt))) return { ok: false, code: 'FIELD_INVALID', field: 'startsAt' };
  if (typeof b.locale !== 'string' || !(LOCALES as readonly string[]).includes(b.locale)) return { ok: false, code: 'FIELD_INVALID', field: 'locale' };
  if (b.quote != null) {
    const q = b.quote as unknown as Record<string, unknown>;
    for (const k of Object.keys(q)) if (!(QUOTE_KEYS as readonly string[]).includes(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED', field: `quote.${k}` };
    if (typeof q.quoteId !== 'string' || !KEYLIKE.test(q.quoteId)) return { ok: false, code: 'FIELD_INVALID', field: 'quote.quoteId' };
    if (!Number.isInteger(q.priceMinor) || (q.priceMinor as number) < 0) return { ok: false, code: 'FIELD_INVALID', field: 'quote.priceMinor' };
    if (typeof q.currency !== 'string' || !/^[A-Z]{3}$/.test(q.currency)) return { ok: false, code: 'FIELD_INVALID', field: 'quote.currency' };
    if (q.planId != null && (typeof q.planId !== 'string' || !KEYLIKE.test(q.planId))) return { ok: false, code: 'FIELD_INVALID', field: 'quote.planId' };
    for (const k of ['quotedAt', 'validUntil']) if (typeof q[k] !== 'string' || Number.isNaN(Date.parse(q[k] as string))) return { ok: false, code: 'FIELD_INVALID', field: `quote.${k}` };
    if (!Number.isInteger(q.availabilityVersion)) return { ok: false, code: 'FIELD_INVALID', field: 'quote.availabilityVersion' };
  }
  return { ok: true, value: b as Snapshot };
}

// ── secrets ──
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const newSecret = (bytes = 32): string => randomBytes(bytes).toString('base64url');
/** A 6 digit proof shown on the first device and typed on the second; never sent in the link. */
export const newProof = (): string => String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0');
export const safeEqualHex = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const JOURNEY_TTL_MS = 30 * 60_000; export const MAX_PROOF_ATTEMPTS = 5; export const QUOTE_MAX_AGE_MS = 15 * 60_000;
/** The resume link carries the secret in the URL FRAGMENT (never sent to servers, referrers or access logs) and never anything else. */
export const resumeLink = (base: string, secret: string): string => `${base.replace(/\/$/, '')}/resume#t=${secret}`;
/** Where in the browser it may live: memory only; never localStorage, cookies without HttpOnly, query strings or analytics. */
export const STORAGE_POLICY = { snapshot: 'MEMORY_OR_SERVER_ONLY', secret: 'URL_FRAGMENT_THEN_MEMORY', sessionCookie: 'HTTP_ONLY_SECURE_SAMESITE_STRICT', forbidden: ['localStorage', 'sessionStorage', 'query string', 'referrer', 'analytics payload', 'access log'] } as const;

export type JourneyState = 'OPEN' | 'VERIFICATION_PENDING' | 'BOUND' | 'COMMITTED' | 'EXPIRED' | 'REVOKED';
export interface JourneyFacts {
  state: JourneyState; expiresAt: Date; rev: number; attempts: number; boundSub: string | null; secretHash: string; proofHash: string | null; sessionHash: string; now: Date;
}
export type ResumeDecision =
  | { ok: true; rotateSession: true; needsProof: false }
  | { ok: false; code: 'SECRET_INVALID' | 'EXPIRED' | 'REVOKED' | 'ALREADY_COMMITTED' | 'PROOF_REQUIRED' | 'PROOF_INVALID' | 'TOO_MANY_ATTEMPTS' | 'BOUND_TO_OTHER_PROFILE'; attemptsLeft?: number };
/**
 * Resume on any device: the secret must match; a different device (no session cookie match) also needs the proof; a bound journey resumes only for the SAME authenticated subject
 * (never for a different returning user, never silently as an anonymous visitor). Every successful resume rotates the session secret.
 */
export function decideResume(f: JourneyFacts, p: { secret: string; proof?: string | null; sessionSecret?: string | null; sub?: string | null }): ResumeDecision {
  if (f.state === 'REVOKED') return { ok: false, code: 'REVOKED' };
  if (f.state === 'COMMITTED') return { ok: false, code: 'ALREADY_COMMITTED' };
  if (f.state === 'EXPIRED' || f.expiresAt.getTime() <= f.now.getTime()) return { ok: false, code: 'EXPIRED' };
  if (f.attempts >= MAX_PROOF_ATTEMPTS) return { ok: false, code: 'TOO_MANY_ATTEMPTS', attemptsLeft: 0 };
  if (!safeEqualHex(sha256(p.secret), f.secretHash)) return { ok: false, code: 'SECRET_INVALID', attemptsLeft: MAX_PROOF_ATTEMPTS - f.attempts - 1 };
  if (f.boundSub && f.boundSub !== (p.sub ?? null)) return { ok: false, code: 'BOUND_TO_OTHER_PROFILE' };
  const sameDevice = !!p.sessionSecret && safeEqualHex(sha256(p.sessionSecret), f.sessionHash);
  if (!sameDevice) {
    if (!f.proofHash) return { ok: false, code: 'PROOF_REQUIRED' };
    if (!p.proof) return { ok: false, code: 'PROOF_REQUIRED', attemptsLeft: MAX_PROOF_ATTEMPTS - f.attempts };
    if (!safeEqualHex(sha256(p.proof), f.proofHash)) return { ok: false, code: 'PROOF_INVALID', attemptsLeft: MAX_PROOF_ATTEMPTS - f.attempts - 1 };
  }
  return { ok: true, rotateSession: true, needsProof: false };
}

/** Optimistic update rule: browser back or a second tab holding an older revision cannot overwrite newer choices. */
export type UpdateDecision = { ok: true; rev: number } | { ok: false; code: 'STALE_REVISION' | 'JOURNEY_CLOSED' | 'FIELD_NOT_ALLOWED' | 'FIELD_INVALID'; field?: string };
export function decideUpdate(f: Pick<JourneyFacts, 'state' | 'rev'>, baseRev: number, patch: Record<string, unknown>, current: Snapshot): UpdateDecision & { next?: Snapshot } {
  if (!['OPEN', 'VERIFICATION_PENDING'].includes(f.state)) return { ok: false, code: 'JOURNEY_CLOSED' };
  if (baseRev !== f.rev) return { ok: false, code: 'STALE_REVISION' };
  const merged = { ...current, ...patch } as Record<string, unknown>;
  const v = validateSnapshot(merged);
  if (!v.ok) return { ok: false, code: v.code, field: v.field };
  return { ok: true, rev: f.rev + 1, next: v.value };
}
/** Language change keeps everything (the quote is language independent) and only changes the locale. */
export const changeLocale = (s: Snapshot, locale: string): Snapshot | null => ((LOCALES as readonly string[]).includes(locale) ? { ...s, locale } : null);

/** Binding: only an authenticated subject, only after an explicit confirmation, never twice, never over another subject. */
export type BindDecision = { ok: true } | { ok: false; code: 'AUTH_REQUIRED' | 'CONFIRMATION_REQUIRED' | 'ALREADY_BOUND_OTHER' | 'JOURNEY_CLOSED' };
export function decideBind(f: Pick<JourneyFacts, 'state' | 'boundSub'>, sub: string | null, confirmed: boolean): BindDecision {
  if (!['OPEN', 'VERIFICATION_PENDING', 'BOUND'].includes(f.state)) return { ok: false, code: 'JOURNEY_CLOSED' };
  if (!sub) return { ok: false, code: 'AUTH_REQUIRED' };
  if (f.boundSub && f.boundSub !== sub) return { ok: false, code: 'ALREADY_BOUND_OTHER' };
  if (!confirmed) return { ok: false, code: 'CONFIRMATION_REQUIRED' };
  return { ok: true };
}

// ── client-side drafts: never into another profile ──
/** A draft (form fields typed by someone) is stored under a key derived from the profile; a different profile can neither read nor receive it. */
export const draftKey = (sub: string | null, journeyId: string): string => `draft:${sha256(`${sub ?? 'anon'}|${journeyId}`).slice(0, 32)}`;
export const mayRestoreDraft = (draftOwnerSub: string | null, currentSub: string | null): boolean => draftOwnerSub !== null && draftOwnerSub === currentSub;

// ── revalidation before commitment ──
export interface LiveFacts {
  slots: { id: string; free: boolean; blocked: boolean; startsAt: string }[];
  price: { priceMinor: number; currency: string; availabilityVersion: number } | null;
  planActive: boolean | null; patientEligible: boolean | null; patientMatchesProfile: boolean;
}
export type Reason = 'QUOTE_EXPIRED' | 'PRICE_CHANGED' | 'CURRENCY_CHANGED' | 'AVAILABILITY_CHANGED' | 'SLOT_TAKEN' | 'SLOT_BLOCKED' | 'SLOT_PAST' | 'PLAN_NOT_ACTIVE' | 'PATIENT_NOT_ELIGIBLE' | 'PATIENT_CHANGED' | 'QUOTE_UNAVAILABLE';
export interface Revalidation { ok: boolean; reasons: Reason[]; needsReconfirm: boolean; showAlternatives: boolean; priceDelta: number | null }
/** Commit only when every check passes. A changed price is never silently charged: it needs an explicit reconfirmation, and an expired or taken selection shows alternatives. */
export function revalidate(s: Snapshot, live: LiveFacts, now: Date): Revalidation {
  const reasons: Reason[] = []; let delta: number | null = null;
  const q = s.quote;
  if (q) {
    if (Date.parse(q.validUntil) <= now.getTime() || now.getTime() - Date.parse(q.quotedAt) > QUOTE_MAX_AGE_MS) reasons.push('QUOTE_EXPIRED');
    if (!live.price) reasons.push('QUOTE_UNAVAILABLE');
    else {
      if (live.price.currency !== q.currency) reasons.push('CURRENCY_CHANGED');
      else if (live.price.priceMinor !== q.priceMinor) { reasons.push('PRICE_CHANGED'); delta = live.price.priceMinor - q.priceMinor; }
      if (live.price.availabilityVersion !== q.availabilityVersion) reasons.push('AVAILABILITY_CHANGED');
    }
    if (q.planId && live.planActive !== true) reasons.push('PLAN_NOT_ACTIVE');
  }
  for (const id of s.slotIds) {
    const l = live.slots.find((x) => x.id === id);
    if (!l || !l.free) reasons.push('SLOT_TAKEN');
    else if (l.blocked) reasons.push('SLOT_BLOCKED');
    else if (Date.parse(l.startsAt) <= now.getTime()) reasons.push('SLOT_PAST');
  }
  if (live.patientEligible === false) reasons.push('PATIENT_NOT_ELIGIBLE');
  if (!live.patientMatchesProfile) reasons.push('PATIENT_CHANGED');
  const uniq = [...new Set(reasons)];
  const slotProblem = uniq.some((r) => ['SLOT_TAKEN', 'SLOT_BLOCKED', 'SLOT_PAST', 'QUOTE_EXPIRED', 'AVAILABILITY_CHANGED'].includes(r));
  return { ok: uniq.length === 0, reasons: uniq, needsReconfirm: uniq.some((r) => r === 'PRICE_CHANGED' || r === 'PLAN_NOT_ACTIVE'), showAlternatives: slotProblem, priceDelta: delta };
}
