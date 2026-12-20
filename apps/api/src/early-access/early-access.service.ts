import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { blindIndex, encryptField, safeEqual, sha256Hex } from '@kiorly/platform/common/crypto';
import { ApiError, badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportLaunchService, PassportSupplyService, passportScalePseudonym as pseudonym, passportScaleAudit as auditPs } from '../passport-scale/passport-scale-public';
import {
  areaStatus, effectiveStatus, INVITE_CAPS, INVITE_TTL_DAYS, inviterAllowed, maskInviteContact, transition, validateInvite, validatePrefs, type Action,
} from './early-access-core';

const tokenHash = (t: string) => sha256Hex(`early-access-invite:${t}`);
const waitHash = (t: string) => sha256Hex(`passport-waitlist:${t}`);
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;

@Injectable()
export class EarlyAccessService {
  constructor(private readonly prisma: PrismaService, private readonly launch: PassportLaunchService, private readonly supply: PassportSupplyService) {}

  /** Aggregated, opted-in readiness for a place. Counts never name a person; a small cohort is replaced by "fewer than K". */
  async area(market: string, city: string, area?: string, now = new Date()) {
    const m = market.toUpperCase(); const c = city.trim().toLowerCase(); const a = area?.trim().toLowerCase() || undefined;
    if (!KEY.test(c) || (a && !KEY.test(a))) throw badRequest('PLACE_INVALID', 'city and area must be catalogue keys');
    if (!(await this.prisma.marketGeography.count({ where: { market: m, level: 'CITY', key: c, active: true } }))) throw badRequest('CITY_UNKNOWN', 'This city is not offered for this market');
    const gate = await this.launch.gate({ country: m, city: c, area: a }, 'LISTING_DISCOVERY', 'PUBLIC', now);
    const optedInDemand = await this.prisma.passportMarketWaitlist.count({ where: { market: m, city: c, ...(a ? { area: a } : {}), status: 'ACTIVE', OR: [{ areaNotify: true }, { betaInterest: true }] } });
    const facts = (await this.supply.facts([m], now)).filter((f) => f.city === c && (!a || f.district === a));
    const verified = new Set(facts.filter((f) => f.verified).map((f) => f.providerId));
    const bookable = new Set(facts.filter((f) => f.bookable).map((f) => f.providerId));
    const slotted = new Set(facts.filter((f) => f.bookable && (f.slotCount ?? 0) > 0 && f.availabilityConfirmed !== false).map((f) => f.providerId));
    return { market: m, city: c, area: a ?? null, evaluatedAt: now.toISOString(), ...areaStatus({ gateAllowed: gate.allowed, gateState: gate.state, optedInDemand, verifiedProviders: verified.size, bookableProviders: bookable.size, confirmedSlotProviders: slotted.size }) };
  }

  private async entry(id: string, token: string) {
    const row = await this.prisma.passportMarketWaitlist.findUnique({ where: { id } });
    if (!row || !token || !safeEqual(row.tokenHash, waitHash(token))) throw notFound('WAITLIST_ENTRY_NOT_FOUND', 'Entry not found');
    return row;
  }

  /** One read for the "my early access" screen: enrolment, the three separate choices and the real area status. */
  async mine(id: string, token: string, now = new Date()) {
    const r = await this.entry(id, token);
    const status = r.status === 'ACTIVE' ? await this.area(r.market, r.city, r.area ?? undefined, now).catch(() => null) : null;
    return { id: r.id, enrolment: { status: r.status, consentAt: r.consentAt.toISOString(), noticeVersion: r.noticeVersion }, market: r.market, city: r.city, area: r.area, interests: r.interests, channel: r.channel, language: r.language, contact: r.contactMask,
      preferences: { betaInterest: r.betaInterest, areaNotify: r.areaNotify, marketingOptIn: r.marketingOptIn, updatedAt: r.prefsUpdatedAt?.toISOString() ?? null }, areaStatus: status };
  }

  async setPrefs(id: string, token: string, body: Record<string, unknown>, now = new Date()) {
    const v = validatePrefs(body);
    if (!v.ok) throw new ApiError(400, v.code, v.message, v.field ? { field: v.field } : {});
    const r = await this.entry(id, token);
    if (r.status !== 'ACTIVE') throw conflict('ENTRY_NOT_ACTIVE', 'This entry was unsubscribed or deleted; join again to choose anything');
    const upd = await this.prisma.passportMarketWaitlist.update({ where: { id }, data: { ...v.value, prefsUpdatedAt: now } });
    return { betaInterest: upd.betaInterest, areaNotify: upd.areaNotify, marketingOptIn: upd.marketingOptIn, updatedAt: now.toISOString() };
  }

  // ───────────── invites (P1) ─────────────
  async createInvite(u: AuthUser, body: Record<string, unknown>, now = new Date()) {
    const v = validateInvite(body);
    if (!v.ok) throw new ApiError(400, v.code, v.message, v.field ? { field: v.field } : {});
    const x = v.value; const inviterRef = pseudonym('early-access-inviter', u.sub);
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const load = { today: await this.prisma.earlyAccessInvite.count({ where: { inviterRef, createdAt: { gte: dayAgo } } }), pending: await this.prisma.earlyAccessInvite.count({ where: { inviterRef, status: 'PENDING', expiresAt: { gt: now } } }) };
    const cap = inviterAllowed(load);
    if (!cap.ok) throw new ApiError(429, cap.code, 'Too many invitations; try again later');
    const blind = x.contact ? blindIndex(`invite:${x.contact}`) : null;
    if (blind) {
      // a recipient who declined (or was withdrawn) is not invited again by anyone for a while; the answer to the inviter stays the same, so declining is not revealed
      const since = new Date(now.getTime() - INVITE_CAPS.redeclineDays * 86_400_000);
      const blocked = await this.prisma.earlyAccessInvite.count({ where: { recipientBlind: blind, status: 'DECLINED', respondedAt: { gte: since } } });
      const dup = await this.prisma.earlyAccessInvite.findFirst({ where: { inviterRef, recipientBlind: blind, kind: x.kind, status: 'PENDING', expiresAt: { gt: now } } });
      if (dup) return { id: dup.id, kind: dup.kind, status: 'PENDING' as const, duplicate: true, expiresAt: dup.expiresAt.toISOString(), sink: 'TEST_SINK' as const, grantsRecordAccess: false as const };
      if (blocked) return { id: null, kind: x.kind, status: 'QUEUED' as const, duplicate: false, expiresAt: null, sink: 'TEST_SINK' as const, grantsRecordAccess: false as const };
    }
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000);
    const row = await this.prisma.earlyAccessInvite.create({ data: { kind: x.kind, inviterRef, channel: x.channel, recipientCipher: x.contact ? encryptField(x.contact) : null, recipientBlind: blind, recipientMask: x.contact && x.channel ? maskInviteContact(x.channel, x.contact) : null, city: x.city, area: x.area, serviceInterest: x.serviceInterest, tokenHash: tokenHash(token), expiresAt } });
    await auditPs(this.prisma, u.sub, 'early_access.invite.create', 'early-access-invite', row.id, { kind: x.kind, sink: 'TEST_SINK' });
    // The token is the secret link fragment the inviter hands over; it is never logged and only its hash is stored. Nothing is sent: delivery goes to the TEST sink.
    return { id: row.id, kind: row.kind, status: 'PENDING' as const, duplicate: false, expiresAt: expiresAt.toISOString(), sink: 'TEST_SINK' as const, grantsRecordAccess: false as const, linkFragment: `${row.id}.${token}` };
  }

  async myInvites(u: AuthUser, now = new Date()) {
    const rows = await this.prisma.earlyAccessInvite.findMany({ where: { inviterRef: pseudonym('early-access-inviter', u.sub) }, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map((r) => ({ id: r.id, kind: r.kind, to: r.recipientMask, status: effectiveStatus(r.status, r.expiresAt, now), expiresAt: r.expiresAt.toISOString(), sink: r.sink, grantsRecordAccess: false as const }));
  }

  private async byInviteToken(id: string, token: string) {
    const row = await this.prisma.earlyAccessInvite.findUnique({ where: { id } });
    if (!row || !token || !safeEqual(row.tokenHash, tokenHash(token))) throw notFound('INVITE_NOT_FOUND', 'Invitation not found');
    return row;
  }

  /** What a recipient sees: only the kind and that it is a referral. Never who invited, never any record. */
  async peek(id: string, token: string, now = new Date()) {
    const r = await this.byInviteToken(id, token);
    return { id: r.id, kind: r.kind, status: effectiveStatus(r.status, r.expiresAt, now), expiresAt: r.expiresAt.toISOString(), grantsRecordAccess: false as const };
  }

  private async respond(id: string, token: string, action: Action, now: Date) {
    const r = await this.byInviteToken(id, token);
    const cur = effectiveStatus(r.status, r.expiresAt, now);
    const want = action === 'ACCEPT' ? 'ACCEPTED' : action === 'DECLINE' ? 'DECLINED' : 'REVOKED';
    if (cur === want) return { id, status: cur, grantsRecordAccess: false as const }; // replay: same answer, no change
    const t = transition(cur, action);
    if (!t.ok) throw conflict(t.code, 'This invitation can no longer be changed');
    // optimistic: only a still-pending row changes, so two taps race to one winner
    const res = await this.prisma.earlyAccessInvite.updateMany({ where: { id, status: 'PENDING' }, data: { status: t.to, respondedAt: now } });
    if (!res.count) throw conflict('INVITE_NOT_PENDING', 'This invitation can no longer be changed');
    return { id, status: t.to, grantsRecordAccess: false as const };
  }
  accept(id: string, token: string, now = new Date()) { return this.respond(id, token, 'ACCEPT', now); }
  decline(id: string, token: string, now = new Date()) { return this.respond(id, token, 'DECLINE', now); }

  /** The inviter withdraws it. Revocation needs the signed-in inviter, not the token. */
  async revoke(u: AuthUser, id: string, now = new Date()) {
    const r = await this.prisma.earlyAccessInvite.findUnique({ where: { id } });
    if (!r || r.inviterRef !== pseudonym('early-access-inviter', u.sub)) throw notFound('INVITE_NOT_FOUND', 'Invitation not found');
    const cur = effectiveStatus(r.status, r.expiresAt, now);
    if (cur === 'REVOKED') return { id, status: cur };
    const t = transition(cur, 'REVOKE');
    if (!t.ok) throw conflict(t.code, 'This invitation can no longer be revoked');
    const res = await this.prisma.earlyAccessInvite.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REVOKED', respondedAt: now } });
    if (!res.count) throw conflict('INVITE_NOT_PENDING', 'This invitation can no longer be revoked');
    await auditPs(this.prisma, u.sub, 'early_access.invite.revoke', 'early-access-invite', id, {});
    return { id, status: 'REVOKED' as const };
  }
}
