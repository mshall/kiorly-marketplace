/**
 * Patient-led provider connection (PASSPORT_SCALE_01 s14): Invite My Doctor, provider suggestion, connection request, results request, recipient-verified external viewing and
 * optional claim. Pure rules. There is no directory of invitable providers, no bulk path, no incentive and no use of clinical documents for lead generation.
 */
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const INVITE_KINDS = ['INVITE_DOCTOR', 'SUGGEST_PROVIDER', 'CONNECTION_REQUEST', 'RESULTS_REQUEST'] as const;
export type InviteKind = (typeof INVITE_KINDS)[number];
export const INVITE_STATES = ['CREATED', 'SENT', 'VERIFIED', 'CLAIM_IN_REVIEW', 'CLAIMED', 'REVOKED', 'EXPIRED'] as const;
export type InviteState = (typeof INVITE_STATES)[number];
export const MAX_ACTIVE_INVITES_PER_DAY = 5;
export const INVITE_TTL_DAYS = 14;
export const MAX_VERIFY_ATTEMPTS = 5;
/** What the invite may ever do with documents: deliver what the patient chose. Never lead generation. */
export const INVITE_PURPOSE = 'DOCUMENT_DELIVERY';
export const FORBIDDEN_INVITE_FIELDS = /(incentive|reward|bonus|discount|credit|commission|referral_?fee|bulk|contacts|list|csv|campaign)/i;

export type InviteInput = { kind: InviteKind; contact: string; displayName?: string; note?: string; [k: string]: unknown };
export type InviteCheck = { ok: true; contactHash: string; contactMasked: string } | { ok: false; code: string };
export const normalizeContact = (c: string): string => (c.includes('@') ? c.trim().toLowerCase() : c.replace(/[^0-9+]/g, ''));
export const contactHashOf = (c: string, salt: string): string => createHash('sha256').update(`${salt}:${normalizeContact(c)}`).digest('hex');
export function maskContact(c: string): string {
  const n = normalizeContact(c);
  if (n.includes('@')) { const [u, d] = n.split('@'); return `${u.slice(0, 1)}***@${d}`; }
  return n.length <= 4 ? '****' : `${n.slice(0, 3)}${'*'.repeat(Math.max(0, n.length - 5))}${n.slice(-2)}`;
}
/** One contact per call (no arrays), no incentive-like or bulk fields, a valid email or phone. */
export function checkInvite(b: Record<string, unknown>, salt: string): InviteCheck {
  for (const k of Object.keys(b)) if (FORBIDDEN_INVITE_FIELDS.test(k)) return { ok: false, code: 'FIELD_NOT_ALLOWED' };
  if (typeof b.contact !== 'string') return { ok: false, code: 'ONE_CONTACT_REQUIRED' }; // arrays and objects are the bulk path: refused
  if (!INVITE_KINDS.includes(b.kind as InviteKind)) return { ok: false, code: 'INVALID_KIND' };
  const c = normalizeContact(b.contact);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c) && !/^\+?[0-9]{7,15}$/.test(c)) return { ok: false, code: 'INVALID_CONTACT' };
  if (typeof b.note === 'string' && /\b(diagnos|result|report|prescri|hiv|cancer|psychiatr)\w*/i.test(b.note)) return { ok: false, code: 'CLINICAL_DETAIL_IN_INVITE' }; // an invitation never describes care
  return { ok: true, contactHash: contactHashOf(c, salt), contactMasked: maskContact(c) };
}
export type Duplicate = { duplicate: true; existingId: string } | { duplicate: false };
export const duplicateOf = (existing: { id: string; contactHash: string; state: string }[], contactHash: string): Duplicate => {
  const e = existing.find((x) => x.contactHash === contactHash && ['CREATED', 'SENT', 'VERIFIED', 'CLAIM_IN_REVIEW'].includes(x.state));
  return e ? { duplicate: true, existingId: e.id } : { duplicate: false };
};
export const withinDailyLimit = (createdToday: number) => createdToday < MAX_ACTIVE_INVITES_PER_DAY;

// ── recipient verification: a forwarded link alone proves nothing ──
export const newCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const codeHash = (code: string, inviteId: string, secret: string): string => createHmac('sha256', secret).update(`${inviteId}:${code}`).digest('hex');
export const codesMatch = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export type VerifyDecision = { ok: true } | { ok: false; code: 'EXPIRED' | 'REVOKED' | 'LOCKED' | 'WRONG_CODE' | 'NOT_SENT' };
export function decideVerify(o: { state: InviteState; expiresAt: Date; now: Date; attempts: number; codeMatches: boolean }): VerifyDecision {
  if (o.state === 'REVOKED') return { ok: false, code: 'REVOKED' };
  if (o.state === 'CREATED') return { ok: false, code: 'NOT_SENT' };
  if (o.expiresAt <= o.now || o.state === 'EXPIRED') return { ok: false, code: 'EXPIRED' };
  if (o.attempts >= MAX_VERIFY_ATTEMPTS) return { ok: false, code: 'LOCKED' };
  return o.codeMatches ? { ok: true } : { ok: false, code: 'WRONG_CODE' };
}
/** External viewing is checked on EVERY view: verified session, grant not revoked, not expired. A revoked grant ends access at once. */
export function mayView(o: { inviteState: InviteState; grantRevokedAt: Date | null; grantExpiresAt: Date; viewerVerified: boolean; now: Date }): boolean {
  return o.viewerVerified && !o.grantRevokedAt && o.grantExpiresAt > o.now && ['VERIFIED', 'CLAIM_IN_REVIEW', 'CLAIMED'].includes(o.inviteState);
}
/** A claim of a provider profile is never automatic: impersonation review decides (a different person from the claimant). */
export function decideClaim(o: { claimantContactHash: string; inviteContactHash: string; reviewer?: string; claimant: string; approve?: boolean }): { next: 'CLAIM_IN_REVIEW' | 'CLAIMED' | 'REVOKED'; code?: string } {
  if (o.claimantContactHash !== o.inviteContactHash) return { next: 'REVOKED', code: 'CLAIMANT_NOT_INVITEE' };
  if (!o.reviewer) return { next: 'CLAIM_IN_REVIEW' };
  if (o.reviewer === o.claimant) return { next: 'CLAIM_IN_REVIEW', code: 'SELF_REVIEW' };
  return o.approve ? { next: 'CLAIMED' } : { next: 'REVOKED', code: 'CLAIM_REJECTED' };
}
