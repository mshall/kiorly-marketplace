import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { PROVIDER_OWNED_ACCESS, type ProviderOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject, Optional } from '@nestjs/common';
import { OWNER_ACCESS_FLOW, runOwnerAccessTx, type OwnerAccessFlow } from '@kiorly/platform/service-ports/service-ports-public';
import { issueEnrolment } from './enrolment-intent';
import { timingSafeEqual } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { blindIndex, decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { ApiError, conflict, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { MessagingHub, maskRecipient, type MsgChannel } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { directKey } from '../common/ports/direct-send.service';
import { SecureSendService, type SecureSendChannel } from '../common/ports/secure-send.service';
import {
  LINK_TEMPLATE_ID, MAX_FAILS_TOTAL, MAX_LINKS_PER_DAY, MAX_OTP_FAILS, MAX_OTP_SENDS, OTP_RESEND_MS, OTP_TEMPLATE_ID, OTP_TTL_MS, REVEAL_TTL_MS,
  hashOtp, hashToken, linkMessage, newOtp, newToken, otpMessage, otpShapeOk, stateOf, tokenShapeOk,
} from './lead-reveal';

type Row = NonNullable<Awaited<ReturnType<PrismaService['leadEnrolmentReveal']['findUnique']>>>;
const tooMany = (retryAfterSec: number) => new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec });
const eqHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const lim = (name: string, d: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : d; };
const UNAVAILABLE = () => new ApiError(404, 'LINK_UNAVAILABLE', 'This link cannot be used');

/**
 * Secure delivery of the one-time enrolment code (founder decision 28 Nov 2026).
 *  - The approving super admin asks for a link. In ONE transaction a NEW enrolment code is created (the existing mechanism; the unused one is revoked), sealed with AES-256-GCM in
 *    `LeadEnrolmentReveal.codeEnc` and tied to a random link token of which ONLY the sha256 is stored (24 h, single use).
 *  - The link goes to the lead's contact through the shared messaging hub (mock unless MESSAGING_MODE says otherwise): EMAIL when an address was given, else WhatsApp then SMS.
 *  - The page behind the link needs a one-time code sent to the lead's phone, shows the enrolment code once and burns it (`codeEnc` becomes NULL in the same update that marks it REVEALED).
 * The code and the token are never logged, never put in an audit line, a list, a trail line or an API view, and the token never leaves the request body (the link carries it in the URL fragment).
 * The only copy of the link is the message itself (the hub stores a body only in mock mode, for the development inbox).
 */
@Injectable()
export class LeadRevealService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('lead-reveal');
  private timer?: NodeJS.Timeout;
  private limiter: RateLimiter = new SlidingWindowLimiter();
  constructor(private readonly prisma: PrismaService, private readonly hub: MessagingHub, @Inject(SVC.partnerEnrolment) private readonly enrolments: ServiceHandles['partnerEnrolment'], @Inject(PROVIDER_OWNED_ACCESS) private readonly providerAccess: ProviderOwnedAccess, @Optional() @Inject(OWNER_ACCESS_FLOW) private readonly ownerFlow?: OwnerAccessFlow, @Optional() private readonly secure?: SecureSendService) {
    this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never);
  }
  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.purgeExpired().catch((e) => this.log.warn(`reveal purge failed: ${(e as Error).message}`)), 10 * 60_000); this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async resetLimits() { await this.limiter.reset(); }

  private audit(actor: string, action: string, id: string, metadata?: object) {
    return this.prisma.auditLog.create({ data: { actor, action: `lead_enrolment_reveal.${action}`, resource: 'LeadEnrolmentReveal', resourceId: id, metadata: metadata as never } });
  }
  private trail(leadId: string, actor: string, actorName: string | null, data: Record<string, unknown>) {
    return this.prisma.leadEvent.create({ data: { id: newId('le'), leadId, kind: 'ONBOARDING', actor, actorName, data: data as never } });
  }
  private dec(s: string | null): string | null { if (!s) return null; try { return decryptField(s); } catch { return null; } }

  /** Burns every sealed code whose link ran out. Idempotent. */
  async purgeExpired(now = new Date()): Promise<number> {
    const r = await this.prisma.leadEnrolmentReveal.updateMany({ where: { status: 'ACTIVE', expiresAt: { lte: now } }, data: { status: 'EXPIRED', codeEnc: null, otpHash: null } });
    if (r.count) { await this.prisma.auditLog.create({ data: { actor: 'system:lead-reveal', action: 'lead_enrolment_reveal.expired', resource: 'LeadEnrolmentReveal', resourceId: 'sweep', metadata: { count: r.count } as never } }); this.log.log(`reveal links expired count=${r.count}`); }
    return r.count;
  }

  /** What the console shows for a draft: the state of the latest link. Never a token, a code or a phone number. */
  async summary(requestId: string, now = new Date()) {
    const r = await this.prisma.leadEnrolmentReveal.findFirst({ where: { requestId }, orderBy: { createdAt: 'desc' } });
    if (!r) return { state: 'NOT_SENT' as const, sentAt: null, channel: null, expiresAt: null, revealedAt: null, otpSends: 0, linksLast24h: 0, maxLinksPerDay: MAX_LINKS_PER_DAY };
    const n = await this.prisma.leadEnrolmentReveal.count({ where: { requestId, createdAt: { gt: new Date(now.getTime() - 86_400_000) } } });
    return { state: stateOf(r, now), sentAt: r.linkSentAt, channel: r.linkChannel, expiresAt: r.expiresAt, revealedAt: r.revealedAt, otpSends: r.otpSends, linksLast24h: n, maxLinksPerDay: MAX_LINKS_PER_DAY };
  }

  // ───────────────────────── admin: create and send ─────────────────────────

  /**
   * super_admin only (the controller). Issues a NEW enrolment code for an APPROVED CONNECTED draft, seals it, and sends the link. Returns what the console needs, never the code or the token.
   * `sent:false` means no channel accepted the message: the link is burned again and the unused code stays (the admin can retry or use "show once").
   */
  async sendSecure(u: AuthUser, requestId: string): Promise<{ sent: boolean; channel: MsgChannel | null; revealId: string; reason?: string }> {
    const r = await this.prisma.leadOnboardingRequest.findUnique({ where: { id: requestId } });
    if (!r) throw notFound('LEAD_ONBOARDING_NOT_FOUND', 'Onboarding request not found');
    if (r.status !== 'APPROVED' || r.mode !== 'CONNECTED' || !r.kind) throw conflict('NO_ENROLMENT_FOR_THIS_REQUEST', 'Only an approved connected request has an enrolment code', { status: r.status, mode: r.mode });
    const lead = await this.prisma.lead.findUnique({ where: { id: r.leadId }, select: { id: true, ref: true, phoneEnc: true, emailEnc: true, locale: true, market: true } });
    if (!lead) throw notFound('LEAD_NOT_FOUND', 'Join request not found');
    const phone = this.dec(lead.phoneEnc); const email = this.dec(lead.emailEnc);
    if (!phone) throw conflict('LEAD_PHONE_MISSING', 'The join request has no phone number to verify');
    // Snapshot the enrolment id the caller intends to replace (same pattern as reissueEnrolment).
    // Without FOR UPDATE, two concurrent sendSecure calls can both pass the USED check and both win the
    // conditional swap when enrolmentId is still null — the race test expects [200, 409].
    const expectedEnrolmentId = r.enrolmentId;
    const prior = expectedEnrolmentId ? await this.providerAccess.partnerEnrolment().findUnique({ where: { id: expectedEnrolmentId } }) : null;
    if (prior?.status === 'USED') throw conflict('ENROLMENT_USED', 'The code was already used: recover a lost key in Partner onboarding');
    const sent24 = await this.prisma.leadEnrolmentReveal.count({ where: { requestId, createdAt: { gt: new Date(Date.now() - 86_400_000) } } });
    if (sent24 >= MAX_LINKS_PER_DAY) throw new ApiError(429, 'LINK_LIMIT', `At most ${MAX_LINKS_PER_DAY} secure links per request in 24 hours`, { max: MAX_LINKS_PER_DAY });

    const token = newToken(); const tokenHash = hashToken(token); const revealId = newId('ler');
    await runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM "LeadOnboardingRequest" WHERE id = $1 FOR UPDATE`, requestId);
      const locked = await tx.leadOnboardingRequest.findUniqueOrThrow({ where: { id: requestId } });
      if (locked.status !== 'APPROVED' || locked.mode !== 'CONNECTED' || !locked.kind) {
        throw conflict('NO_ENROLMENT_FOR_THIS_REQUEST', 'Only an approved connected request has an enrolment code', { status: locked.status, mode: locked.mode });
      }
      if (locked.enrolmentId !== expectedEnrolmentId) {
        throw conflict('ENROLMENT_CHANGED', 'Another person issued a code at the same time: reload');
      }
      const lockedPrior = locked.enrolmentId ? await this.providerAccess.partnerEnrolment(tx).findUnique({ where: { id: locked.enrolmentId } }) : null;
      if (lockedPrior?.status === 'USED') throw conflict('ENROLMENT_USED', 'The code was already used: recover a lost key in Partner onboarding');
      const e = await issueEnrolment(this.enrolments, u.sub, { kind: locked.kind, label: `${locked.legalName.slice(0, 95)} ${locked.contactRef}`.slice(0, 120) }, `enrol:${requestId}:after:${expectedEnrolmentId ?? 'none'}`, tx);
      const swap = await tx.leadOnboardingRequest.updateMany({
        where: { id: requestId, status: 'APPROVED', enrolmentId: expectedEnrolmentId },
        data: { enrolmentId: e.id, enrolmentIssuedAt: new Date(), enrolmentIssuedBy: u.sub },
      });
      if (swap.count !== 1) throw conflict('ENROLMENT_CHANGED', 'Another person issued a code at the same time: reload');
      if (lockedPrior && lockedPrior.status === 'ACTIVE') {
        await this.providerAccess.partnerEnrolment(tx).update({ where: { id: lockedPrior.id }, data: { status: 'REVOKED', revokedBy: u.sub, revokedAt: new Date() } });
      }
      await tx.leadEnrolmentReveal.updateMany({ where: { requestId, status: 'ACTIVE' }, data: { status: 'REVOKED', codeEnc: null, otpHash: null } }); // an older link stops working
      await tx.leadEnrolmentReveal.create({ data: { id: revealId, requestId, leadId: locked.leadId, enrolmentId: e.id, tokenHash, codeEnc: encryptField(e.code), expiresAt: new Date(Date.now() + REVEAL_TTL_MS), createdBy: u.sub } });
    });

    const url = `${cfg().publicBaseUrl.replace(/\/+$/, '')}/api/v1/public/lead-enrolment#${token}`;
    const ar = lead.locale === 'ar'; const m = linkMessage(ar ? 'ar' : 'en', url);
    let channel: MsgChannel | null = null; let uncertain = false;
    try {
      const targets: Partial<Record<MsgChannel, string>> = { WHATSAPP: phone, SMS: phone, ...(email ? { EMAIL: email } : {}) };
      // P12-02-5c site 1: SECURITY link through `SecureSendService`. LOCAL (flag `SEPARATION_PORT_NOTIFY_SENDSECURE_REMOTE` unset/false) = the exact `hub.sendWithFailover` call
      // this site made before, unchanged; REMOTE = one `notify.sendSecure` call (LEAD_REVEAL_LINK) for the same failover targets, keyed by this reveal row, never queued or retried.
      // Without an injected helper (a unit that builds the class by hand) the helper is built around the same hub; with the flag on and no PortClients it refuses, never calls the hub.
      const sender = this.secure ?? new SecureSendService(this.hub);
      const out = await sender.send({
        purpose: 'LEAD_REVEAL_LINK', key: directKey('lead-reveal-link', revealId),
        msg: { templateId: LINK_TEMPLATE_ID, locale: ar ? 'ar' : 'en', subject: m.subject, body: m.body, messageClass: 'TRANSACTIONAL', market: lead.market },
        targets: targets as Partial<Record<SecureSendChannel, string>>,
        order: email ? ['EMAIL', 'WHATSAPP', 'SMS'] : ['WHATSAPP', 'SMS'],
      });
      uncertain = out.unknown === true;
      channel = out.ok ? ((out.channel as MsgChannel | null | undefined) ?? null) : null;
    } catch (e) { this.log.warn(`secure link message failed reveal=${revealId}: ${(e as Error).name}`); }
    if (!channel) {
      await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: revealId }, data: { status: 'REVOKED', codeEnc: null } });
      await this.audit(u.sub, 'secure_link_failed', revealId, { requestId, enrolmentId: (await this.prisma.leadOnboardingRequest.findUnique({ where: { id: requestId }, select: { enrolmentId: true } }))?.enrolmentId });
      await this.trail(r.leadId, u.sub, u.name ?? null, { action: 'SECURE_LINK_FAILED', requestId });
      // A timeout is UNKNOWN (the owner may still deliver the link): the row is still revoked (the admin can resend), the admin is told the outcome is unknown, and nothing is retried here.
      return { sent: false, channel: null, revealId, reason: uncertain ? 'DELIVERY_UNKNOWN' : 'NOT_DELIVERED' };
    }
    const done = await this.prisma.leadEnrolmentReveal.update({ where: { id: revealId }, data: { linkChannel: channel, linkSentAt: new Date() } });
    await this.audit(u.sub, 'secure_link_sent', revealId, { requestId, enrolmentId: done.enrolmentId, channel });
    await this.audit(u.sub, 'enrolment_issued', requestId, { enrolmentId: done.enrolmentId, kind: r.kind, via: 'secure_link', revoked: prior?.status === 'ACTIVE' ? prior.id : null });
    await this.trail(r.leadId, u.sub, u.name ?? null, { action: 'SECURE_LINK_SENT', requestId, channel, enrolmentId: done.enrolmentId });
    this.log.log(`secure link sent reveal=${revealId} request=${requestId} channel=${channel}`);
    return { sent: true, channel, revealId };
  }

  // ───────────────────────── public: the lead ─────────────────────────

  private ipKey(ip: string | undefined) { return blindIndex(`reveal-ip:${ip ?? 'unknown'}`).slice(0, 32); }
  private async gate(ip: string | undefined, bucket: string, limit: number, windowMs: number) {
    const k = this.ipKey(ip);
    const bad = await this.limiter.blocked(`rev-bad:${k}`, lim('REVEAL_RATE_BAD_PER_10MIN', 20), 600_000); if (!bad.ok) throw tooMany(bad.retryAfterSec);
    const h = await this.limiter.hit(`rev-${bucket}:${k}`, limit, windowMs); if (!h.ok) throw tooMany(h.retryAfterSec);
  }
  private async unknownToken(ip: string | undefined) { await this.limiter.hit(`rev-bad:${this.ipKey(ip)}`, lim('REVEAL_RATE_BAD_PER_10MIN', 20), 600_000); }

  /** The row behind a token, or null (wrong shape, unknown, or no longer ACTIVE). An expired link is burned on the spot. */
  private async load(token: unknown, ip: string | undefined): Promise<{ row: Row; closed?: 'USED' | 'EXPIRED' | 'LOCKED' | 'UNAVAILABLE' }> {
    if (!tokenShapeOk(token)) { await this.unknownToken(ip); throw UNAVAILABLE(); }
    const row = await this.prisma.leadEnrolmentReveal.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!row) { await this.unknownToken(ip); throw UNAVAILABLE(); }
    if (row.status === 'ACTIVE' && row.expiresAt.getTime() <= Date.now()) {
      await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: row.id, status: 'ACTIVE' }, data: { status: 'EXPIRED', codeEnc: null, otpHash: null } });
      return { row: { ...row, status: 'EXPIRED', codeEnc: null }, closed: 'EXPIRED' };
    }
    if (row.status === 'REVEALED') return { row, closed: 'USED' };
    if (row.status === 'EXPIRED') return { row, closed: 'EXPIRED' };
    if (row.status === 'LOCKED') return { row, closed: 'LOCKED' };
    if (row.status !== 'ACTIVE') return { row, closed: 'UNAVAILABLE' };
    return { row };
  }
  private async phoneOf(leadId: string) { const l = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { phoneEnc: true, locale: true, market: true } }); return { phone: this.dec(l?.phoneEnc ?? null), locale: l?.locale === 'ar' ? 'ar' as const : 'en' as const, market: l?.market ?? 'EG' }; }

  /** POST status: is the link usable, and which (masked) phone gets the code. Reveals nothing else. */
  async status(token: unknown, ip: string | undefined) {
    await this.gate(ip, 'ip', lim('REVEAL_RATE_IP_PER_10MIN', 60), 600_000);
    let l; try { l = await this.load(token, ip); } catch (e) { if ((e as ApiError).getStatus?.() === 404) return { valid: false, reason: 'UNAVAILABLE' }; throw e; }
    if (l.closed) return { valid: false, reason: l.closed };
    const { phone } = await this.phoneOf(l.row.leadId);
    return { valid: true, phoneMasked: phone ? maskRecipient('SMS', phone) : null, expiresAt: l.row.expiresAt, otpSent: l.row.otpSends > 0, sendsLeft: Math.max(0, MAX_OTP_SENDS - l.row.otpSends) };
  }

  /** POST code: sends the 6-digit phone code (SECURITY class, WhatsApp then SMS). At most 3 per link, 60 s apart, 6 per phone and day, rate limited per address. */
  async sendOtp(token: unknown, ip: string | undefined) {
    await this.gate(ip, 'otp', lim('REVEAL_RATE_OTP_IP_PER_10MIN', 10), 600_000);
    const { row, closed } = await this.load(token, ip);
    if (closed) throw new ApiError(closed === 'LOCKED' ? 423 : 404, closed === 'LOCKED' ? 'LINK_LOCKED' : 'LINK_UNAVAILABLE', 'This link cannot be used');
    if (row.otpSends >= MAX_OTP_SENDS) throw new ApiError(429, 'OTP_LIMIT', 'No more codes can be sent for this link');
    const wait = row.otpSentAt ? row.otpSentAt.getTime() + OTP_RESEND_MS - Date.now() : 0;
    if (wait > 0) throw new ApiError(429, 'OTP_TOO_SOON', 'Wait a moment before asking for another code', { retryAfterSec: Math.ceil(wait / 1000) });
    const { phone, locale, market } = await this.phoneOf(row.leadId);
    if (!phone) throw conflict('LEAD_PHONE_MISSING', 'No phone number to verify');
    const day = await this.limiter.hit(`rev-phone:${blindIndex(phone).slice(0, 32)}`, lim('REVEAL_RATE_OTP_PHONE_PER_DAY', 6), 86_400_000); if (!day.ok) throw tooMany(day.retryAfterSec);
    const otp = newOtp(); const now = new Date();
    // claim the send first: two simultaneous requests cannot both spend the same turn
    const claim = await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: row.id, status: 'ACTIVE', otpSends: row.otpSends }, data: { otpHash: hashOtp(row.tokenHash, otp), otpExpiresAt: new Date(now.getTime() + OTP_TTL_MS), otpSentAt: now, otpSends: { increment: 1 }, otpFails: 0 } });
    if (claim.count !== 1) throw new ApiError(429, 'OTP_TOO_SOON', 'Wait a moment before asking for another code', { retryAfterSec: 5 });
    const m = otpMessage(locale, otp);
    let ok = false; let uncertain = false;
    try {
      // P12-02-5c site 2: SECURITY one-time code through `SecureSendService`. LOCAL = the exact `hub.sendWithFailover` call this site made before, unchanged;
      // REMOTE = one `notify.sendSecure` call (LEAD_REVEAL_OTP), never queued and never retried. The key carries the reveal row and the attempt number just claimed:
      // a new code is a new attempt and a new key; the row id keeps two links for the same lead from colliding inside the 15-minute stored-answer window.
      const sender = this.secure ?? new SecureSendService(this.hub);
      const attemptNo = row.otpSends + 1;
      const out = await sender.send({
        purpose: 'LEAD_REVEAL_OTP', key: directKey('lead-reveal-otp', row.leadId, row.id, String(attemptNo)),
        msg: { templateId: OTP_TEMPLATE_ID, locale, subject: m.subject, body: m.body, messageClass: 'SECURITY', market, variables: { code: otp } },
        targets: { WHATSAPP: phone, SMS: phone },
        order: ['WHATSAPP', 'SMS'],
      });
      ok = out.ok;
      uncertain = out.unknown === true;
    } catch (e) { this.log.warn(`reveal otp message failed reveal=${row.id}: ${(e as Error).name}`); }
    if (!ok) {
      // A timeout / in-flight call is UNKNOWN: the code may still arrive, so the hash just stored stays (the verifier accepts only the latest code) and the user is told the outcome is
      // unknown; there is no automatic resend. A known non-delivery clears the claimed hash as before. A later explicit request is a new attempt (new key) and overwrites the hash.
      if (!uncertain) await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: row.id, status: 'ACTIVE' }, data: { otpHash: null, otpExpiresAt: null } });
      if (uncertain) throw new ApiError(503, 'OTP_STATUS_UNKNOWN', 'The code may have been sent. Enter it if you received it, or ask for a new one in a minute');
      throw new ApiError(502, 'OTP_NOT_SENT', 'The code could not be sent, try again');
    }
    await this.audit('public:lead-reveal', 'otp_sent', row.id, { sends: row.otpSends + 1 });
    return { sent: true, phoneMasked: maskRecipient('SMS', phone), expiresInSec: OTP_TTL_MS / 1000, sendsLeft: MAX_OTP_SENDS - (row.otpSends + 1) };
  }

  /** POST reveal: checks the phone code and returns the enrolment code ONCE; the sealed copy is erased by the same update that marks the link used. */
  async reveal(token: unknown, otp: unknown, ip: string | undefined): Promise<{ code: string; kind: string | null; validUntil: Date | null }> {
    await this.gate(ip, 'reveal', lim('REVEAL_RATE_REVEAL_IP_PER_10MIN', 20), 600_000);
    const { row, closed } = await this.load(token, ip);
    if (closed) throw new ApiError(closed === 'LOCKED' ? 423 : 404, closed === 'LOCKED' ? 'LINK_LOCKED' : 'LINK_UNAVAILABLE', 'This link cannot be used');
    if (!row.otpHash || !row.otpExpiresAt || row.otpExpiresAt.getTime() <= Date.now()) throw conflict('OTP_REQUIRED', 'Ask for a verification code first');
    if (row.otpFails >= MAX_OTP_FAILS) throw conflict('OTP_REQUIRED', 'Ask for a new verification code');
    if (!otpShapeOk(otp) || !eqHex(hashOtp(row.tokenHash, otp), row.otpHash)) {
      const bump = await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: row.id, status: 'ACTIVE' }, data: { otpFails: { increment: 1 }, failsTotal: { increment: 1 } } });
      const now = bump.count ? await this.prisma.leadEnrolmentReveal.findUnique({ where: { id: row.id } }) : null;
      if (now && now.failsTotal >= MAX_FAILS_TOTAL) {
        await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: row.id, status: 'ACTIVE' }, data: { status: 'LOCKED', codeEnc: null, otpHash: null } });
        await this.audit('public:lead-reveal', 'locked', row.id, { failures: now.failsTotal });
        throw new ApiError(423, 'LINK_LOCKED', 'Too many wrong codes: this link is closed');
      }
      await this.limiter.hit(`rev-bad:${this.ipKey(ip)}`, lim('REVEAL_RATE_BAD_PER_10MIN', 20), 600_000);
      throw new ApiError(400, 'OTP_INVALID', 'That code is not right', { attemptsLeft: Math.max(0, MAX_OTP_FAILS - (now?.otpFails ?? row.otpFails + 1)) });
    }
    const sealed = row.codeEnc;
    const won = await this.prisma.leadEnrolmentReveal.updateMany({ where: { id: row.id, status: 'ACTIVE', codeEnc: { not: null }, expiresAt: { gt: new Date() } }, data: { status: 'REVEALED', revealedAt: new Date(), codeEnc: null, otpHash: null } });
    if (won.count !== 1 || !sealed) throw new ApiError(404, 'LINK_UNAVAILABLE', 'This link cannot be used'); // a simultaneous second reveal, or the link just expired
    const code = this.dec(sealed);
    if (!code) throw new ApiError(500, 'REVEAL_FAILED', 'The code could not be read: ask for a new link');
    const e = await this.providerAccess.partnerEnrolment().findUnique({ where: { id: row.enrolmentId }, select: { kind: true, expiresAt: true } });
    await this.audit('public:lead-reveal', 'revealed', row.id, { requestId: row.requestId, enrolmentId: row.enrolmentId });
    await this.trail(row.leadId, 'public:lead-reveal', null, { action: 'SECURE_LINK_REVEALED', requestId: row.requestId, enrolmentId: row.enrolmentId });
    return { code, kind: e?.kind ?? null, validUntil: e?.expiresAt ?? null };
  }
}
