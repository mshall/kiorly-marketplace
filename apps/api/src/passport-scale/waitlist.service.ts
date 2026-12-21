import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { blindIndex, encryptField, safeEqual, sha256Hex } from '@kiorly/platform/common/crypto';
import { ApiError, badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportLaunchService } from './launch.service';
import { auditPs } from './passport-scale-support';
import {
  ALLOWED_SIGNUP_FIELDS, CHANNELS, CURRENT_NOTICE_VERSION, DEFAULT_CAPS, decideDelivery, LANGUAGES, maskContact, SERVICE_INTERESTS, validateSignup, WAITLIST_PURPOSE,
  type CampaignFact, type EntryFact,
} from './waitlist-core';

const tokenHash = (t: string) => sha256Hex(`passport-waitlist:${t}`);
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const day = () => new Date(Date.now() - 86_400_000);

@Injectable()
export class PassportWaitlistService {
  constructor(private readonly prisma: PrismaService, private readonly launch: PassportLaunchService) {}

  async cities(market: string) {
    const rows = await this.prisma.marketGeography.findMany({ where: { market: market.toUpperCase(), active: true }, orderBy: [{ level: 'asc' }, { key: 'asc' }] });
    return { market: market.toUpperCase(), purpose: WAITLIST_PURPOSE, noticeVersion: CURRENT_NOTICE_VERSION, interests: SERVICE_INTERESTS, channels: CHANNELS, languages: LANGUAGES, cities: rows.filter((r) => r.level === 'CITY').map((c) => ({ key: c.key, nameEn: c.nameEn, nameAr: c.nameAr, areas: rows.filter((d) => d.level === 'DISTRICT' && d.parentKey === c.key).map((d) => ({ key: d.key, nameEn: d.nameEn, nameAr: d.nameAr })) })) };
  }

  /**
   * Voluntary signup. The answer never reveals whether the contact was already known (no enumeration) and a repeat signup never hands out a second manage token: the
   * token belongs to whoever signed up first. A contact on the suppression list is accepted with the same answer but is never made eligible.
   */
  async join(body: Record<string, unknown>, ip: string, now = new Date()) {
    const v = validateSignup(body);
    if (!v.ok) throw new ApiError(400, v.code, v.message, v.field ? { field: v.field } : {});
    const x = v.value;
    const geoCount = await this.prisma.marketGeography.count({ where: { market: x.market, level: 'CITY', key: x.city, active: true } });
    if (!geoCount) throw badRequest('CITY_UNKNOWN', 'This city is not offered for this market');
    if (x.area && !(await this.prisma.marketGeography.count({ where: { market: x.market, level: 'DISTRICT', key: x.area, parentKey: x.city, active: true } }))) throw badRequest('AREA_UNKNOWN', 'This area is not part of the city');
    const ipHash = createHash('sha256').update(`passport-waitlist-ip:${ip}`).digest('hex');
    if ((await this.prisma.passportMarketWaitlist.count({ where: { ipHash, createdAt: { gte: day() } } })) >= DEFAULT_CAPS.perIpPerDay) throw new ApiError(429, 'RATE_LIMITED', 'Too many signups from this network today');
    if ((await this.prisma.passportMarketWaitlist.count({ where: { createdAt: { gte: day() } } })) >= DEFAULT_CAPS.globalPerDay) throw new ApiError(429, 'WAITLIST_DAILY_CAP', 'The waitlist is closed for today');
    if ((await this.prisma.passportMarketWaitlist.count({ where: { market: x.market, city: x.city, status: 'ACTIVE' } })) >= DEFAULT_CAPS.perCityActive) throw conflict('WAITLIST_CITY_CAP', 'The waitlist for this city is full');
    const blind = blindIndex(`${x.market}:${x.contact}`);
    const accepted = () => ({ accepted: true as const, purpose: WAITLIST_PURPOSE, noticeVersion: CURRENT_NOTICE_VERSION, consentAt: now.toISOString() });
    const suppressed = await this.prisma.passportWaitlistSuppression.findUnique({ where: { market_contactBlind: { market: x.market, contactBlind: blind } } });
    const existing = await this.prisma.passportMarketWaitlist.findUnique({ where: { market_contactBlind: { market: x.market, contactBlind: blind } } });
    if (existing || suppressed) return accepted();
    const token = randomBytes(32).toString('base64url');
    const row = await this.prisma.passportMarketWaitlist.create({ data: { market: x.market, city: x.city, area: x.area, interests: x.interests, channel: x.channel, language: x.language, contactCipher: encryptField(x.contact), contactBlind: blind, contactMask: maskContact(x.channel, x.contact), purpose: WAITLIST_PURPOSE, noticeVersion: CURRENT_NOTICE_VERSION, consentAt: now, tokenHash: tokenHash(token), ipHash } }).catch((e: { code?: string }) => { if (e.code === 'P2002') return null; throw e; });
    if (!row) return accepted();
    return { ...accepted(), entryId: row.id, manageToken: token };
  }

  private async byToken(id: string, token: string) {
    const row = await this.prisma.passportMarketWaitlist.findUnique({ where: { id } });
    if (!row || !token || !safeEqual(row.tokenHash, tokenHash(token))) throw notFound('WAITLIST_ENTRY_NOT_FOUND', 'Entry not found');
    return row;
  }
  private view(r: { id: string; market: string; city: string; area: string | null; interests: string[]; channel: string; language: string; contactMask: string | null; status: string; purpose: string; noticeVersion: string; consentAt: Date }) {
    return { id: r.id, market: r.market, city: r.city, area: r.area, interests: r.interests, channel: r.channel, language: r.language, contact: r.contactMask, status: r.status, purpose: r.purpose, noticeVersion: r.noticeVersion, consentAt: r.consentAt.toISOString() };
  }
  async get(id: string, token: string) { return this.view(await this.byToken(id, token)); }

  async edit(id: string, token: string, b: Record<string, unknown>, now = new Date()) {
    const row = await this.byToken(id, token);
    if (row.status !== 'ACTIVE') throw conflict('ENTRY_NOT_ACTIVE', 'This entry was unsubscribed or deleted; join again to start over');
    for (const k of Object.keys(b)) if (!['city', 'area', 'interests', 'channel', 'language'].includes(k)) throw badRequest('FIELD_NOT_ALLOWED', `Field ${k} cannot be edited`);
    const data: Record<string, unknown> = {};
    if (b.city !== undefined) {
      if (typeof b.city !== 'string' || !KEY.test(b.city.trim().toLowerCase())) throw badRequest('CITY_INVALID', 'city must be a catalogue key');
      const city = b.city.trim().toLowerCase();
      if (!(await this.prisma.marketGeography.count({ where: { market: row.market, level: 'CITY', key: city, active: true } }))) throw badRequest('CITY_UNKNOWN', 'This city is not offered for this market');
      if (city !== row.city) { data.city = city; data.area = null; data.moveCount = { increment: 1 }; data.regionMovedAt = now; }
    }
    if (b.area !== undefined) {
      const city = (data.city as string | undefined) ?? row.city;
      if (b.area === null) data.area = null;
      else { const a = String(b.area).trim().toLowerCase(); if (!KEY.test(a) || !(await this.prisma.marketGeography.count({ where: { market: row.market, level: 'DISTRICT', key: a, parentKey: city, active: true } }))) throw badRequest('AREA_UNKNOWN', 'This area is not part of the city'); data.area = a; }
    }
    if (b.interests !== undefined) { if (!Array.isArray(b.interests) || !b.interests.length || b.interests.some((i) => !(SERVICE_INTERESTS as readonly string[]).includes(String(i)))) throw badRequest('INTEREST_NOT_ALLOWED', 'Pick broad service types only'); data.interests = [...new Set(b.interests as string[])]; }
    if (b.channel !== undefined) throw badRequest('CHANNEL_CHANGE_NEEDS_NEW_SIGNUP', 'A different channel needs a new signup with that contact');
    if (b.language !== undefined) { if (!(LANGUAGES as readonly string[]).includes(String(b.language))) throw badRequest('LANGUAGE_INVALID', 'language must be ar, en, fr or es'); data.language = b.language; }
    const upd = await this.prisma.passportMarketWaitlist.update({ where: { id }, data });
    return this.view(upd);
  }

  /** Immediate suppression; repeated requests answer the same. */
  async unsubscribe(id: string, token: string, now = new Date()) {
    const row = await this.byToken(id, token);
    if (row.status !== 'UNSUBSCRIBED' && row.status !== 'DELETED') await this.prisma.passportMarketWaitlist.update({ where: { id }, data: { status: 'UNSUBSCRIBED', unsubscribedAt: now } });
    await this.prisma.passportWaitlistSuppression.upsert({ where: { market_contactBlind: { market: row.market, contactBlind: row.contactBlind } }, create: { market: row.market, contactBlind: row.contactBlind, reason: 'UNSUBSCRIBED' }, update: {} });
    return { status: 'UNSUBSCRIBED' as const };
  }

  /** Deletion removes the contact and everything about the person at once; only the keyed hash stays so the person is never contacted again. */
  async remove(id: string, token: string, now = new Date()) {
    const row = await this.byToken(id, token);
    await this.prisma.passportWaitlistSuppression.upsert({ where: { market_contactBlind: { market: row.market, contactBlind: row.contactBlind } }, create: { market: row.market, contactBlind: row.contactBlind, reason: 'DELETED' }, update: { reason: 'DELETED' } });
    await this.prisma.passportMarketWaitlist.update({ where: { id }, data: { status: 'DELETED', deletedAt: now, contactCipher: null, contactMask: null, ipHash: null, interests: [], area: null, city: 'deleted' } });
    return { status: 'DELETED' as const };
  }

  // ───────────── Control Center ─────────────
  async stats(markets: string[]) {
    const rows = await this.prisma.passportMarketWaitlist.groupBy({ by: ['market', 'city', 'status'], where: { market: { in: markets } }, _count: { _all: true } });
    const K = 5;
    return { suppressionK: K, rows: rows.map((r) => ({ market: r.market, city: r.city, status: r.status, count: r._count._all >= K || r._count._all === 0 ? r._count._all : null, suppressed: r._count._all > 0 && r._count._all < K })) };
  }

  async createCampaign(u: AuthUser, b: { name: string; market: string; cities?: string[]; areas?: string[]; interests?: string[]; channel: string; language?: string; cap?: number; scheduledFor?: string; purpose?: string }) {
    const purpose = b.purpose ?? null; // absent keeps the older behaviour (no per-purpose gate); a named purpose requires the matching separate choice
    if (purpose !== null && !['AREA_AVAILABILITY', 'BETA', 'MARKETING'].includes(purpose)) throw badRequest('PURPOSE_INVALID', 'purpose must be AREA_AVAILABILITY, BETA or MARKETING');
    if (!(CHANNELS as readonly string[]).includes(b.channel)) throw badRequest('CHANNEL_INVALID', 'channel must be EMAIL, SMS or WHATSAPP');
    if (b.interests?.some((i) => !(SERVICE_INTERESTS as readonly string[]).includes(i))) throw badRequest('INTEREST_NOT_ALLOWED', 'Target broad service types only');
    const cap = Math.min(b.cap ?? DEFAULT_CAPS.perCampaign, DEFAULT_CAPS.perCampaign);
    const row = await this.prisma.passportWaitlistCampaign.create({ data: { name: b.name.slice(0, 120), market: b.market.toUpperCase(), cities: (b.cities ?? []).map((c) => c.toLowerCase()), areas: (b.areas ?? []).map((a) => a.toLowerCase()), interests: b.interests ?? [], channel: b.channel, language: b.language ?? null, purpose, cap, scheduledFor: b.scheduledFor ? new Date(b.scheduledFor) : null, createdBy: u.sub } });
    await auditPs(this.prisma, u.sub, 'waitlist.campaign.create', 'waitlist-campaign', row.id, { market: row.market, cap, liveOutreach: false });
    return { id: row.id, status: row.status, cap, liveOutreach: false as const };
  }

  private fact(c: { market: string; cities: string[]; areas: string[]; interests: string[]; channel: string; language: string | null; cap: number; purpose?: string | null }): CampaignFact { return { market: c.market, cities: c.cities, areas: c.areas, interests: c.interests, channel: c.channel, language: c.language, cap: c.cap, purpose: (c.purpose ?? undefined) as CampaignFact['purpose'] }; }

  /** Scheduling snapshots who matches NOW. It decides nothing about delivery: that happens at prepare time with current data. */
  async schedule(u: AuthUser, id: string) {
    const c = await this.prisma.passportWaitlistCampaign.findUnique({ where: { id } });
    if (!c) throw notFound('CAMPAIGN_NOT_FOUND', 'Campaign not found');
    if (c.status === 'CANCELLED') throw conflict('CAMPAIGN_CANCELLED', 'Campaign is cancelled');
    const n = await this.prisma.passportMarketWaitlist.count({ where: { market: c.market, status: 'ACTIVE', channel: c.channel, ...(c.cities.length ? { city: { in: c.cities } } : {}) } });
    await this.prisma.passportWaitlistCampaign.update({ where: { id }, data: { status: 'SCHEDULED', scheduledCount: Math.min(n, c.cap), scheduledFor: c.scheduledFor ?? new Date() } });
    await auditPs(this.prisma, u.sub, 'waitlist.campaign.schedule', 'waitlist-campaign', id, { scheduledCount: Math.min(n, c.cap) });
    return { id, status: 'SCHEDULED' as const, scheduledCount: Math.min(n, c.cap), liveOutreach: false as const };
  }

  /** Delivery preparation: suppression, region, consent version, channel and the launch gate are evaluated immediately before delivery. Nothing is sent: this module has no sender. */
  async prepare(u: AuthUser, id: string, now = new Date()) {
    const c = await this.prisma.passportWaitlistCampaign.findUnique({ where: { id } });
    if (!c) throw notFound('CAMPAIGN_NOT_FOUND', 'Campaign not found');
    if (c.status !== 'SCHEDULED' && c.status !== 'PREPARED') throw conflict('CAMPAIGN_NOT_SCHEDULED', `Campaign is ${c.status}`);
    // Candidates: everything the campaign could reach plus entries that were reachable at scheduling time and have since moved or left, so each is judged on its current state.
    const rows = await this.prisma.passportMarketWaitlist.findMany({ where: { OR: [{ market: c.market, channel: c.channel }, { market: c.market, status: { in: ['UNSUBSCRIBED', 'DELETED', 'SUPPRESSED'] } }] }, orderBy: { consentAt: 'asc' }, take: 20000 });
    const supp = new Set((await this.prisma.passportWaitlistSuppression.findMany({ where: { market: c.market } })).map((s) => s.contactBlind));
    const facts: EntryFact[] = rows.map((r) => ({ id: r.id, market: r.market, city: r.city, area: r.area, interests: r.interests, channel: r.channel, language: r.language, status: r.status, contactBlind: r.contactBlind, noticeVersion: r.noticeVersion, betaInterest: r.betaInterest, areaNotify: r.areaNotify, marketingOptIn: r.marketingOptIn }));
    const gates = new Map<string, boolean>();
    for (const f of facts) { const k = `${f.market}|${f.city}|${f.area ?? ''}`; if (!gates.has(k)) gates.set(k, (await this.launch.gate({ country: f.market, city: f.city, area: f.area ?? undefined }, 'WAITLIST_OUTREACH', 'PUBLIC', now)).allowed); }
    const decisions = decideDelivery(this.fact(c), facts, supp, (e) => gates.get(`${e.market}|${e.city}|${e.area ?? ''}`) ?? false);
    await this.prisma.passportWaitlistDelivery.deleteMany({ where: { campaignId: id } });
    if (decisions.length) await this.prisma.passportWaitlistDelivery.createMany({ data: decisions.map((d) => ({ campaignId: id, entryId: d.entryId, decision: d.decision, reason: d.reason })) });
    await this.prisma.passportWaitlistCampaign.update({ where: { id }, data: { status: 'PREPARED', preparedAt: now } });
    const would = decisions.filter((d) => d.decision === 'WOULD_SEND').length; const byReason: Record<string, number> = {};
    for (const d of decisions) if (d.reason) byReason[d.reason] = (byReason[d.reason] ?? 0) + 1;
    await auditPs(this.prisma, u.sub, 'waitlist.campaign.prepare', 'waitlist-campaign', id, { wouldSend: would, suppressed: decisions.length - would, liveOutreach: false });
    return { id, status: 'PREPARED' as const, liveOutreach: false as const, evaluatedAt: now.toISOString(), wouldSend: would, suppressed: decisions.length - would, byReason, wouldSendEntryIds: decisions.filter((d) => d.decision === 'WOULD_SEND').map((d) => d.entryId) };
  }

  async cancel(u: AuthUser, id: string) {
    const c = await this.prisma.passportWaitlistCampaign.findUnique({ where: { id } });
    if (!c) throw notFound('CAMPAIGN_NOT_FOUND', 'Campaign not found');
    await this.prisma.passportWaitlistCampaign.update({ where: { id }, data: { status: 'CANCELLED' } });
    await auditPs(this.prisma, u.sub, 'waitlist.campaign.cancel', 'waitlist-campaign', id, {});
    return { id, status: 'CANCELLED' as const };
  }

  readonly allowedFields = ALLOWED_SIGNUP_FIELDS;
}
