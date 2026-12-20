import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { growthKey, randomToken } from '@kiorly/platform/common/privacy-hash';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  INVITE_PURPOSE, INVITE_TTL_DAYS, checkInvite, codeHash, codesMatch, contactHashOf, decideClaim, decideVerify, duplicateOf, mayView, newCode, withinDailyLimit, type InviteState,
} from './connection-core';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Row = NonNullable<Awaited<ReturnType<PrismaService['passportProviderInvite']['findUnique']>>>;

/**
 * Patient-led provider connection (PASSPORT_SCALE_01 s14). The PATIENT creates one invitation per contact and shares the link and PIN themselves: Kiorly sends nothing, so there is
 * no unsolicited or bulk outreach. A forwarded link alone is useless (the PIN is needed), a revoked grant ends access at the next view, and a claim goes to a human review.
 */
@Injectable()
export class PassportConnectionService {
  constructor(private readonly prisma: PrismaService) {}
  private salt() { return growthKey('passport-care-invite').toString('hex'); }
  private secret() { return growthKey('passport-care-invite-code').toString('hex'); }
  private shape(r: Row) { return { id: r.id, kind: r.kind, contact: r.contactMasked, displayName: r.displayName, state: r.state, expiresAt: r.expiresAt, grantRevokedAt: r.grantRevokedAt, createdAt: r.createdAt }; }

  /** The token and PIN are returned ONCE, to the patient, and stored only as hashes. A duplicate for the same contact returns the existing invitation, never a second one. */
  async create(sub: string, body: Record<string, unknown>, now = new Date()) {
    const c = checkInvite(body, this.salt());
    if (!c.ok) throw badRequest(c.code, `Invitation refused: ${c.code}`);
    const mine = await this.prisma.passportProviderInvite.findMany({ where: { patientSub: sub, createdAt: { gte: new Date(now.getTime() - 86_400_000) } }, select: { id: true, contactHash: true, state: true } });
    const dup = duplicateOf(await this.prisma.passportProviderInvite.findMany({ where: { patientSub: sub, contactHash: c.contactHash }, select: { id: true, contactHash: true, state: true } }), c.contactHash);
    if (dup.duplicate) return { duplicate: true as const, ...this.shape((await this.prisma.passportProviderInvite.findUnique({ where: { id: dup.existingId } }))!) };
    if (!withinDailyLimit(mine.length)) throw conflict('DAILY_LIMIT', 'You can create a limited number of invitations per day');
    const token = randomToken(24), code = newCode();
    const id = (await this.prisma.passportProviderInvite.create({ data: { patientSub: sub, kind: body.kind as string, contactHash: c.contactHash, contactMasked: c.contactMasked, displayName: typeof body.displayName === 'string' ? body.displayName.slice(0, 80) : null, tokenHash: sha(token), expiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000), purpose: INVITE_PURPOSE, grantExpiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000) } })).id;
    await this.prisma.passportProviderInvite.update({ where: { id }, data: { codeHash: codeHash(code, id, this.secret()) } });
    return { duplicate: false as const, ...this.shape((await this.prisma.passportProviderInvite.findUnique({ where: { id } }))!), shareOnce: { token, pin: code, note: 'Share the link and the PIN yourself; Kiorly sends nothing on your behalf' } };
  }
  async list(sub: string) { return (await this.prisma.passportProviderInvite.findMany({ where: { patientSub: sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((r) => this.shape(r)); }
  private async mineOne(sub: string, id: string) { const r = await this.prisma.passportProviderInvite.findUnique({ where: { id } }); if (!r || r.patientSub !== sub) throw notFound('INVITE_NOT_FOUND', 'Invitation not found'); return r; }
  async markShared(sub: string, id: string) { const r = await this.mineOne(sub, id); if (r.state !== 'CREATED') return this.shape(r); return this.shape(await this.prisma.passportProviderInvite.update({ where: { id }, data: { state: 'SENT' } })); }
  async revoke(sub: string, id: string, now = new Date()) { const r = await this.mineOne(sub, id); return this.shape(await this.prisma.passportProviderInvite.update({ where: { id }, data: { state: 'REVOKED', grantRevokedAt: r.grantRevokedAt ?? now } })); }

  private async byToken(token: string): Promise<Row> {
    const r = await this.prisma.passportProviderInvite.findUnique({ where: { tokenHash: sha(token ?? '') } });
    if (!r) throw notFound('INVITE_NOT_FOUND', 'This link is not valid'); // unknown, forwarded-without-token and malformed look the same
    return r;
  }
  /** Recipient opens the link with the PIN the patient gave them. Wrong PINs are counted; after the limit the invitation locks. */
  async verify(token: string, pin: string, now = new Date()) {
    const r = await this.byToken(token);
    const match = !!r.codeHash && codesMatch(codeHash(pin ?? '', r.id, this.secret()), r.codeHash);
    const d = decideVerify({ state: r.state as InviteState, expiresAt: r.expiresAt, now, attempts: r.attempts, codeMatches: match });
    if (!d.ok) {
      if (d.code === 'WRONG_CODE') await this.prisma.passportProviderInvite.update({ where: { id: r.id }, data: { attempts: { increment: 1 } } });
      throw (d.code === 'WRONG_CODE' || d.code === 'LOCKED' ? forbidden(d.code, 'Verification failed') : notFound('INVITE_NOT_FOUND', 'This link is not valid'));
    }
    if (r.state === 'SENT') await this.prisma.passportProviderInvite.update({ where: { id: r.id }, data: { state: 'VERIFIED' } });
    return this.viewOf(r.id, now);
  }
  /** Viewing is re-checked on EVERY call (token + PIN): a revoked or expired grant ends access immediately. */
  async view(token: string, pin: string, now = new Date()) {
    const r = await this.byToken(token);
    const match = !!r.codeHash && codesMatch(codeHash(pin ?? '', r.id, this.secret()), r.codeHash);
    if (!match || r.attempts >= 5) throw forbidden('VERIFICATION_REQUIRED', 'Verification failed');
    return this.viewOf(r.id, now);
  }
  private async viewOf(id: string, now: Date) {
    const r = (await this.prisma.passportProviderInvite.findUnique({ where: { id } }))!;
    if (!mayView({ inviteState: r.state as InviteState, grantRevokedAt: r.grantRevokedAt, grantExpiresAt: r.grantExpiresAt ?? r.expiresAt, viewerVerified: true, now })) throw notFound('INVITE_NOT_FOUND', 'This link is not valid');
    // The recipient needs no subscription and sees only what the patient chose to deliver; the invitation never exposes anything about other providers or other care.
    return { kind: r.kind, purpose: r.purpose, state: r.state, documents: [] as unknown[], canClaim: true, business: { optional: true, note: 'Kiorly Business is a separate, optional sign-up' } };
  }
  /** Optional claim of a provider profile. Never automatic: the claimant must match the invited contact and a different person reviews it (impersonation review). */
  async claim(token: string, pin: string, b: { contact: string; orgDisplayName: string }) {
    const r = await this.byToken(token);
    if (!r.codeHash || !codesMatch(codeHash(pin ?? '', r.id, this.secret()), r.codeHash)) throw forbidden('VERIFICATION_REQUIRED', 'Verification failed');
    if (r.state === 'REVOKED' || r.grantRevokedAt) throw notFound('INVITE_NOT_FOUND', 'This link is not valid');
    const d = decideClaim({ claimantContactHash: contactHashOf(b.contact ?? '', this.salt()), inviteContactHash: r.contactHash, claimant: 'recipient' });
    if (d.next === 'REVOKED') throw forbidden(d.code ?? 'CLAIM_REFUSED', 'This claim cannot proceed');
    await this.prisma.passportProviderInvite.update({ where: { id: r.id }, data: { state: 'CLAIM_IN_REVIEW', displayName: (b.orgDisplayName ?? '').slice(0, 80) || r.displayName } });
    return { state: 'CLAIM_IN_REVIEW' as const };
  }
  async reviewClaim(id: string, reviewer: string, approve: boolean, orgId?: string) {
    const r = await this.prisma.passportProviderInvite.findUnique({ where: { id } });
    if (!r || r.state !== 'CLAIM_IN_REVIEW') throw notFound('CLAIM_NOT_FOUND', 'No claim awaiting review');
    if (approve && !orgId) throw badRequest('ORG_REQUIRED', 'orgId of the verified provider is required to approve');
    const d = decideClaim({ claimantContactHash: r.contactHash, inviteContactHash: r.contactHash, reviewer, claimant: r.id, approve });
    return this.shape(await this.prisma.passportProviderInvite.update({ where: { id }, data: { state: d.next === 'CLAIMED' ? 'CLAIMED' : 'VERIFIED', claimedOrgId: d.next === 'CLAIMED' ? orgId : null, claimReviewedBy: reviewer } }));
  }
}
