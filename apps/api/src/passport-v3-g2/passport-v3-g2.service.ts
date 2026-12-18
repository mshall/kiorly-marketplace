import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { PassportLaunchService } from '../passport-scale/launch.service';
import { simulationAllowed } from '../passport-scale/passport-scale-flags';
import {
  ALLOWED_ACTIONS, AREAS, BROAD_INTERESTS, currentStatus, decideDispatch, decideJoin, describeArea, KINDS, NOTICE_VERSION, patientVisible, scopeKey, validateJoin,
  type Area, type DispatchFact, type Kind, type Status,
} from './coming-soon-core';
import {
  afterDismiss, resolveNavigation, shouldShowCard, TEASER_SETTINGS, visibilityFromLaunch,
  type CardKind, type DiscoverAudience, type LaunchStateLike, type NavDecision, type TeaserSetting, type Visibility,
} from './stage-core';

const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MARKET = /^[A-Za-z]{2}$/;
/** Minimum app build that can render Discover. Configurable per environment; a client that cannot be trusted to know its build sends none and is treated as too old. */
const minDiscoverBuild = (): number => { const n = Number(process.env.PASSPORT_V3_MIN_DISCOVER_BUILD ?? '1'); return Number.isFinite(n) && n > 0 ? n : 1; };
const CONFIG_MAX_AGE_SEC = 300;

export interface Where { market: string; city: string; district: string | null }

@Injectable()
export class PassportV3G2Service {
  constructor(private readonly prisma: PrismaService, private readonly launch: PassportLaunchService) {}

  /** `cityOptional`: navigation may be asked before the person has chosen an area; it then evaluates the market-level settings only. Anything stored needs a city. */
  private where(q: { market?: unknown; city?: unknown; district?: unknown }, cityOptional = false): Where {
    if (typeof q.market !== 'string' || !MARKET.test(q.market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code');
    if (cityOptional && (q.city === undefined || q.city === null || q.city === '')) return { market: q.market.toUpperCase(), city: '', district: null };
    if (typeof q.city !== 'string' || !KEY.test(q.city.trim().toLowerCase())) throw badRequest('CITY_INVALID', 'city must be a catalogue key');
    if (q.district != null && q.district !== '' && (typeof q.district !== 'string' || !KEY.test(q.district.trim().toLowerCase()))) throw badRequest('DISTRICT_INVALID', 'district must be a catalogue key');
    return { market: q.market.toUpperCase(), city: q.city.trim().toLowerCase(), district: q.district ? String(q.district).trim().toLowerCase() : null };
  }

  /** The most specific setting wins: district row, then city row, then market row. Missing means HIDDEN and no tab. */
  private async settings(w: Where) {
    const d = w.district ?? '';
    const rows = await this.prisma.pv3G2AreaSetting.findMany({ where: { market: w.market, city: { in: [w.city, ''] }, district: { in: d ? [d, ''] : [''] } } });
    const levels: [string, string][] = [...(d ? [[w.city, d] as [string, string]] : []), [w.city, ''], ['', '']];
    const at = (service: string, [city, district]: [string, string]) => rows.find((r: { service: string; city: string; district: string }) => r.service === service && r.city === city && r.district === district) ?? null;
    /** Exact service row at the most specific level that has one. Used for the tab placement ('*'). */
    const pick = (service: string) => { for (const l of levels) { const r = at(service, l); if (r) return r; } return null; };
    /** The teaser for an area: at each level from the most specific, the area's own row, else that level's '*' default. */
    const teaserFor = (area: string): TeaserSetting => { for (const l of levels) { const r = at(area, l) ?? at('*', l); if (r && (TEASER_SETTINGS as readonly string[]).includes(r.teaser)) return r.teaser as TeaserSetting; } return 'HIDDEN'; };
    return { pick, teaserFor, version: rows.reduce((n: number, r: { version: number }) => n + r.version, 0) };
  }

  /** Visibility of one area for one place, from the launch ladder first and the teaser setting only when nothing is live. */
  private async visibility(w: Where, area: Area, teaser: TeaserSetting): Promise<Visibility> {
    const g = await this.launch.gate({ country: w.market, city: w.city, area: w.district ?? undefined, service: area.toLowerCase() }, 'LISTING_DISCOVERY', 'PUBLIC');
    return visibilityFromLaunch(g.state as LaunchStateLike, teaser);
  }

  /** The audience is established by the server from the person's own records, never from the request. */
  private async audience(sub: string, w: Where, area: Area): Promise<DiscoverAudience> {
    const invited = await this.prisma.pv3G2Subscription.count({ where: { sub, scopeKey: scopeKey({ ...w, area }), status: 'INVITED' } });
    return invited > 0 ? 'INVITED' : 'PUBLIC';
  }

  private async areaStates(sub: string, w: Where) {
    const st = await this.settings(w);
    const out: { area: Area; visibility: Visibility; audience: DiscoverAudience }[] = [];
    for (const area of AREAS) {
      out.push({ area, visibility: await this.visibility(w, area, st.teaserFor(area)), audience: await this.audience(sub, w, area) });
    }
    return { states: out, tabEnabled: st.pick('*')?.discoverTab === true, configVersion: st.version };
  }

  // ───────────── s05 navigation ─────────────
  /**
   * What the client may show. On any failure to read configuration the answer is the safe default (core tabs, no commerce) and says so: the client never invents a stage.
   * The answer is advice for the UI only; every sensitive action rechecks eligibility on the server.
   */
  async navigation(u: AuthUser, q: { market?: unknown; city?: unknown; district?: unknown; build?: unknown }, now = new Date()) {
    const w = this.where(q, true);
    const build = q.build === undefined || q.build === '' ? 0 : Number(q.build);
    let decision: NavDecision; let configVersion = 0; let areas: ReturnType<PassportV3G2Service['cardsFrom']> = [];
    try {
      const a = await this.areaStates(u.sub, w);
      configVersion = a.configVersion;
      const audience: DiscoverAudience = a.states.some((s) => s.audience === 'INVITED') ? 'INVITED' : 'PUBLIC';
      decision = resolveNavigation({ areas: a.states.map((s) => s.visibility), audience, discoverTabEnabled: a.tabEnabled, buildSupportsDiscover: Number.isFinite(build) && build >= minDiscoverBuild(), configTrusted: true });
      areas = this.cardsFrom(a.states);
    } catch {
      decision = resolveNavigation({ areas: [], audience: 'PUBLIC', discoverTabEnabled: false, buildSupportsDiscover: false, configTrusted: false });
    }
    const cs = await this.prisma.pv3G2CardState.findUnique({ where: { sub_market: { sub: u.sub, market: w.market } } }).catch(() => null);
    const show = shouldShowCard(decision.homeCard, cs ? { dismissCount: cs.dismissCount, lastDismissedAt: cs.lastDismissedAt, lastShownKind: (cs.lastShownKind as CardKind | null) } : null, now);
    return { ...decision, homeCard: show ? decision.homeCard : null, homeCardDismissible: true, areas, configVersion, cacheMaxAgeSec: CONFIG_MAX_AGE_SEC, evaluatedAt: now.toISOString(), safeDefault: decision.discoverReason === 'CONFIG_UNTRUSTED' };
  }

  private cardsFrom(states: { area: Area; visibility: Visibility; audience: DiscoverAudience }[]) {
    return states.filter((s) => patientVisible(s.visibility)).map((s) => describeArea(s.area, s.visibility, s.audience));
  }

  async dismissCard(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    for (const k of Object.keys(b)) if (!['market', 'kind'].includes(k)) throw badRequest('FIELD_NOT_ALLOWED', `Field ${k} is not accepted`);
    if (typeof b.market !== 'string' || !MARKET.test(b.market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code');
    if (!['COMING_SOON', 'WAITLIST', 'INVITED', 'DISCOVER_OPEN'].includes(String(b.kind))) throw badRequest('KIND_INVALID', 'kind is not a card kind');
    const market = b.market.toUpperCase(); const kind = b.kind as CardKind;
    const cur = await this.prisma.pv3G2CardState.findUnique({ where: { sub_market: { sub: u.sub, market } } });
    const n = afterDismiss(kind, cur ? { dismissCount: cur.dismissCount, lastDismissedAt: cur.lastDismissedAt, lastShownKind: cur.lastShownKind as CardKind | null } : null, now);
    await this.prisma.pv3G2CardState.upsert({ where: { sub_market: { sub: u.sub, market } }, create: { sub: u.sub, market, ...n }, update: n });
    return { dismissed: true as const, dismissCount: n.dismissCount };
  }

  // ───────────── s06 coming soon ─────────────
  private view(r: { id: string; area: string; kind: string; status: string; interests: string[]; marketingConsent: boolean; city: string; district: string; market: string; joinedAt: Date; noticeVersion: string }, v: Visibility | null, aud: DiscoverAudience) {
    const status = currentStatus({ status: r.status as Status, kind: r.kind as Kind }, v, aud);
    return { id: r.id, market: r.market, city: r.city, district: r.district || null, area: r.area, kind: r.kind, status, interests: r.interests, marketingConsent: r.marketingConsent, noticeVersion: r.noticeVersion, joinedAt: r.joinedAt.toISOString(), actions: ALLOWED_ACTIONS[status], marketplaceParticipation: false as const };
  }

  /** The person's list of areas for a place plus their own subscriptions. Both come from one evaluation so the page can never disagree with itself. */
  async overview(u: AuthUser, q: { market?: unknown; city?: unknown; district?: unknown }) {
    const w = this.where(q, true);
    const a = await this.areaStates(u.sub, w);
    const mine = await this.prisma.pv3G2Subscription.findMany({ where: { sub: u.sub, market: w.market }, orderBy: { createdAt: 'asc' } });
    const vis = new Map(a.states.map((s) => [s.area, s]));
    return {
      noticeVersion: NOTICE_VERSION, kinds: KINDS, broadInterests: BROAD_INTERESTS, areas: this.cardsFrom(a.states),
      subscriptions: mine.map((r) => this.view(r, vis.get(r.area as Area)?.visibility ?? null, vis.get(r.area as Area)?.audience ?? 'PUBLIC')),
      configVersion: a.configVersion,
    };
  }

  private async assertGeography(w: Where) {
    if (!(await this.prisma.marketGeography.count({ where: { market: w.market, level: 'CITY', key: w.city, active: true } }))) throw badRequest('CITY_UNKNOWN', 'This city is not offered for this market');
    if (w.district && !(await this.prisma.marketGeography.count({ where: { market: w.market, level: 'DISTRICT', key: w.district, parentKey: w.city, active: true } }))) throw badRequest('AREA_UNKNOWN', 'This area is not part of the city');
  }

  /** Join or update the one record for this scope. A repeat request changes that record and never makes a second one. */
  async join(u: AuthUser, body: Record<string, unknown>, now = new Date()) {
    const v = validateJoin(body ?? {});
    if (!v.ok) throw badRequest(v.code, `Invalid request${v.field ? `: ${v.field}` : ''}`, v.field ? { field: v.field } : undefined);
    const x = v.value; const w: Where = { market: x.market, city: x.city, district: x.district };
    await this.assertGeography(w);
    const st = await this.settings(w);
    const vis = await this.visibility(w, x.area, st.teaserFor(x.area));
    const aud = await this.audience(u.sub, w, x.area);
    const d = decideJoin(vis, aud, x.kind, u.emailVerified === true);
    if (!d.allowed) throw conflict(d.reason, d.reason === 'AREA_NOT_JOINABLE' ? 'This service cannot be joined here right now' : 'That option is not offered for this service right now');
    const key = scopeKey({ ...w, area: x.area });
    const cur = await this.prisma.pv3G2Subscription.findUnique({ where: { sub_scopeKey: { sub: u.sub, scopeKey: key } } });
    // Explicit, deliberate joining clears a person-level suppression the person created themself: consent is theirs to give again.
    await this.prisma.pv3G2Suppression.deleteMany({ where: { sub: u.sub, reason: 'SELF_WITHDRAW_ALL' } });
    const kind: Kind = cur && cur.status !== 'WITHDRAWN' && cur.kind === 'EARLY_ACCESS' ? 'EARLY_ACCESS' : x.kind;
    const keepStatus = cur && cur.status !== 'WITHDRAWN' && (cur.status === 'INVITED' || cur.status === 'JOINED') ? cur.status : d.status!;
    const data = { kind, status: keepStatus, interests: x.interests, marketingConsent: x.marketingConsent, noticeVersion: x.noticeVersion, withdrawnAt: null, notifiedAt: cur && cur.status !== 'WITHDRAWN' ? cur.notifiedAt : null, verifiedAt: keepStatus === 'JOINED' ? (cur?.verifiedAt ?? now) : null };
    const row = cur
      ? await this.prisma.pv3G2Subscription.update({ where: { id: cur.id }, data: { ...data, ...(cur.status === 'WITHDRAWN' ? { joinedAt: now } : {}) } })
      : await this.prisma.pv3G2Subscription.create({ data: { sub: u.sub, market: w.market, city: w.city, district: w.district ?? '', area: x.area, scopeKey: key, ...data } }).catch(async (e: { code?: string }) => {
        if (e.code !== 'P2002') throw e; // concurrent duplicate request: return the one record
        return this.prisma.pv3G2Subscription.update({ where: { sub_scopeKey: { sub: u.sub, scopeKey: key } }, data });
      });
    return { ...this.view(row, vis, aud), created: !cur };
  }

  private async own(u: AuthUser, id: string) {
    const r = await this.prisma.pv3G2Subscription.findUnique({ where: { id } });
    if (!r || r.sub !== u.sub) throw notFound('SUBSCRIPTION_NOT_FOUND', 'Entry not found'); // someone else's id looks exactly like a missing one
    return r;
  }

  async edit(u: AuthUser, id: string, b: Record<string, unknown>) {
    const r = await this.own(u, id);
    if (r.status === 'WITHDRAWN') throw conflict('ENTRY_WITHDRAWN', 'This entry was withdrawn; join again to start over');
    for (const k of Object.keys(b)) if (!['interests', 'marketingConsent', 'kind', 'city', 'district'].includes(k)) throw badRequest('FIELD_NOT_ALLOWED', `Field ${k} cannot be edited`);
    const data: Record<string, unknown> = {};
    if (b.interests !== undefined) { if (!Array.isArray(b.interests) || b.interests.some((i) => !(BROAD_INTERESTS as readonly string[]).includes(String(i)))) throw badRequest('INTEREST_NOT_ALLOWED', 'Pick broad service types only'); data.interests = [...new Set(b.interests.map(String))]; }
    if (b.marketingConsent !== undefined) { if (typeof b.marketingConsent !== 'boolean') throw badRequest('MARKETING_FLAG_INVALID', 'marketingConsent must be true or false'); data.marketingConsent = b.marketingConsent; }
    if (b.kind !== undefined) { if (!(KINDS as readonly string[]).includes(String(b.kind))) throw badRequest('KIND_INVALID', 'kind is not valid'); data.kind = b.kind; if (b.kind !== r.kind) data.notifiedAt = null; }
    if (b.city !== undefined || b.district !== undefined) {
      const w = this.where({ market: r.market, city: b.city ?? r.city, district: b.district !== undefined ? b.district : r.district });
      await this.assertGeography(w);
      const key = scopeKey({ ...w, area: r.area as Area });
      if (key !== r.scopeKey) {
        if (await this.prisma.pv3G2Subscription.count({ where: { sub: u.sub, scopeKey: key } })) throw conflict('SCOPE_ALREADY_JOINED', 'You already have an entry for that place and service');
        Object.assign(data, { city: w.city, district: w.district ?? '', scopeKey: key, status: r.status === 'INVITED' ? 'JOINED' : r.status, notifiedAt: null, invitedAt: null }); // an invitation belongs to the place it was issued for
      }
    }
    const row = await this.prisma.pv3G2Subscription.update({ where: { id }, data });
    const w = { market: row.market, city: row.city, district: row.district || null };
    const st = await this.settings(w);
    return this.view(row, await this.visibility(w, row.area as Area, st.teaserFor(row.area)), await this.audience(u.sub, w, row.area as Area));
  }

  /** Immediate: the next delivery decision sees WITHDRAWN. Repeating the request answers the same. */
  async withdraw(u: AuthUser, id: string, now = new Date()) {
    const r = await this.own(u, id);
    if (r.status !== 'WITHDRAWN') await this.prisma.pv3G2Subscription.update({ where: { id }, data: { status: 'WITHDRAWN', withdrawnAt: now, marketingConsent: false } });
    return { id, status: 'WITHDRAWN' as const };
  }

  async withdrawAll(u: AuthUser, now = new Date()) {
    await this.prisma.pv3G2Suppression.upsert({ where: { sub: u.sub }, create: { sub: u.sub, reason: 'SELF_WITHDRAW_ALL' }, update: { reason: 'SELF_WITHDRAW_ALL' } });
    const n = await this.prisma.pv3G2Subscription.updateMany({ where: { sub: u.sub, status: { not: 'WITHDRAWN' } }, data: { status: 'WITHDRAWN', withdrawnAt: now, marketingConsent: false } });
    return { withdrawn: n.count, suppressed: true as const };
  }

  /** Pending verification becomes joined only when the token says the contact is verified now. */
  async verify(u: AuthUser, id: string, now = new Date()) {
    const r = await this.own(u, id);
    if (r.status !== 'PENDING_VERIFICATION') return { id, status: r.status };
    if (u.emailVerified !== true) throw conflict('VERIFICATION_REQUIRED', 'Verify your contact first');
    await this.prisma.pv3G2Subscription.update({ where: { id }, data: { status: 'JOINED', verifiedAt: now } });
    return { id, status: 'JOINED' as const };
  }

  // ───────────── Control Center ─────────────
  async setSetting(u: AuthUser, b: Record<string, unknown>) {
    for (const k of Object.keys(b)) if (!['market', 'city', 'district', 'service', 'teaser', 'discoverTab', 'reason'].includes(k)) throw badRequest('FIELD_NOT_ALLOWED', `Field ${k} is not accepted`);
    if (typeof b.market !== 'string' || !MARKET.test(b.market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code');
    const city = b.city == null || b.city === '' ? '' : String(b.city).trim().toLowerCase();
    if (city && !KEY.test(city)) throw badRequest('CITY_INVALID', 'city must be a catalogue key');
    const district = b.district == null || b.district === '' ? '' : String(b.district).trim().toLowerCase();
    if (district && (!city || !KEY.test(district))) throw badRequest('DISTRICT_INVALID', 'district needs a city and must be a catalogue key');
    const service = String(b.service ?? '');
    if (service !== '*' && !(AREAS as readonly string[]).includes(service)) throw badRequest('SERVICE_INVALID', 'service must be an area or *');
    if (typeof b.reason !== 'string' || b.reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
    const teaser = b.teaser === undefined ? undefined : String(b.teaser);
    if (teaser !== undefined && !(TEASER_SETTINGS as readonly string[]).includes(teaser)) throw badRequest('TEASER_INVALID', 'teaser must be HIDDEN, COMING_SOON, WAITLIST or MAINTENANCE');
    if (b.discoverTab !== undefined && typeof b.discoverTab !== 'boolean') throw badRequest('TAB_INVALID', 'discoverTab must be true or false');
    const market = b.market.toUpperCase();
    const where = { market_city_district_service: { market, city, district, service } };
    const cur = await this.prisma.pv3G2AreaSetting.findUnique({ where });
    const data = { ...(teaser !== undefined ? { teaser } : {}), ...(b.discoverTab !== undefined ? { discoverTab: b.discoverTab as boolean } : {}), reason: b.reason.trim().slice(0, 300), updatedBy: u.sub };
    const row = cur ? await this.prisma.pv3G2AreaSetting.update({ where, data: { ...data, version: { increment: 1 } } }) : await this.prisma.pv3G2AreaSetting.create({ data: { market, city, district, service, ...data } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'passport_v3_g2.setting.set', resource: 'pv3g2-setting', resourceId: row.id, metadata: { market, city, district, service, teaser: row.teaser, discoverTab: row.discoverTab, version: row.version, previous: cur ? { teaser: cur.teaser, discoverTab: cur.discoverTab } : null } as never } });
    return { id: row.id, market, city, district, service, teaser: row.teaser, discoverTab: row.discoverTab, version: row.version };
  }

  async listSettings(market: string) {
    if (!MARKET.test(market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code');
    return { settings: await this.prisma.pv3G2AreaSetting.findMany({ where: { market: market.toUpperCase() }, orderBy: [{ city: 'asc' }, { service: 'asc' }] }) };
  }

  /** Invitation: only for a scope that is invite-only or beta right now, only for people who asked for early access there. */
  async invite(u: AuthUser, b: { market?: unknown; city?: unknown; district?: unknown; area?: unknown; cap?: unknown }, now = new Date()) {
    const w = this.where(b); const area = String(b.area ?? '') as Area;
    if (!(AREAS as readonly string[]).includes(area)) throw badRequest('AREA_INVALID', 'area is not valid');
    const cap = Math.min(Math.max(Number(b.cap ?? 50) || 50, 1), 500);
    const st = await this.settings(w);
    const vis = await this.visibility(w, area, st.teaserFor(area));
    if (vis !== 'INVITE_ONLY' && vis !== 'BETA') throw conflict('SCOPE_NOT_INVITABLE', 'Invitations are issued only while the scope is invite-only or beta');
    const key = scopeKey({ ...w, area });
    const rows = await this.prisma.pv3G2Subscription.findMany({ where: { scopeKey: key, status: 'JOINED', kind: 'EARLY_ACCESS' }, orderBy: { joinedAt: 'asc' }, take: cap });
    const sup = new Set((await this.prisma.pv3G2Suppression.findMany({ where: { sub: { in: rows.map((r) => r.sub) } } })).map((s) => s.sub));
    const ids = rows.filter((r) => !sup.has(r.sub)).map((r) => r.id);
    if (ids.length) await this.prisma.pv3G2Subscription.updateMany({ where: { id: { in: ids } }, data: { status: 'INVITED', invitedAt: now } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'passport_v3_g2.invite', resource: 'pv3g2-scope', resourceId: key, metadata: { invited: ids.length, skippedSuppressed: rows.length - ids.length } as never } });
    return { scopeKey: key, invited: ids.length, skippedSuppressed: rows.length - ids.length };
  }

  /**
   * Delivery decision for a one-time notice or a marketing message. Everything that can change (withdrawal, suppression, verification, place, eligibility) is read NOW, not when the
   * campaign was planned. With `deliver` the messages go to the TEST SINK only and only in an isolated test or local environment; there is no real sender in this module.
   */
  async dispatch(u: AuthUser, b: { market?: unknown; city?: unknown; district?: unknown; area?: unknown; kind?: unknown; purpose?: unknown; cap?: unknown; deliver?: unknown }, now = new Date()) {
    const w = this.where(b); const area = String(b.area ?? '') as Area;
    if (!(AREAS as readonly string[]).includes(area)) throw badRequest('AREA_INVALID', 'area is not valid');
    const purpose = b.purpose === 'MARKETING' ? 'MARKETING' : 'ONE_TIME_NOTICE';
    const kind = b.kind === undefined ? 'ANY' : String(b.kind);
    if (kind !== 'ANY' && !(KINDS as readonly string[]).includes(kind)) throw badRequest('KIND_INVALID', 'kind is not valid');
    if (b.deliver === true && !simulationAllowed()) throw forbidden('TEST_SINK_ONLY_IN_TEST', 'Delivery to the test sink is allowed only in an isolated test environment');
    const key = scopeKey({ ...w, area });
    // Candidates: everyone who ever joined this market and area, so a person who moved away or withdrew is judged on current state rather than skipped silently.
    const rows = await this.prisma.pv3G2Subscription.findMany({ where: { market: w.market, area }, orderBy: { joinedAt: 'asc' }, take: 20000 });
    const sup = new Set((await this.prisma.pv3G2Suppression.findMany({})).map((s) => s.sub));
    const st = await this.settings(w);
    const vis = await this.visibility(w, area, st.teaserFor(area));
    const facts: DispatchFact[] = rows.map((r) => ({ id: r.id, sub: r.sub, scopeKey: r.scopeKey, kind: r.kind as Kind, status: r.status as Status, marketingConsent: r.marketingConsent, noticeVersion: r.noticeVersion, notifiedAt: r.notifiedAt }));
    const invitedNow = new Set(rows.filter((r) => r.status === 'INVITED').map((r) => r.id));
    const decisions = decideDispatch({ scopeKey: key, kind: kind as Kind | 'ANY', purpose, cap: Math.min(Math.max(Number(b.cap ?? 500) || 500, 1), 5000) }, facts, sup, () => vis, (r) => (invitedNow.has(r.id) ? 'INVITED' : 'PUBLIC'));
    const send = decisions.filter((d) => d.decision === 'WOULD_SEND');
    let delivered = 0;
    if (b.deliver === true && send.length) {
      await this.prisma.pv3G2TestSinkMessage.createMany({ data: send.map((d) => ({ subscriptionId: d.id, sub: rows.find((r) => r.id === d.id)!.sub, scopeKey: key, purpose })) });
      if (purpose === 'ONE_TIME_NOTICE') await this.prisma.pv3G2Subscription.updateMany({ where: { id: { in: send.map((d) => d.id) } }, data: { notifiedAt: now } });
      delivered = send.length;
    }
    const byReason: Record<string, number> = {};
    for (const d of decisions) if (d.reason) byReason[d.reason] = (byReason[d.reason] ?? 0) + 1;
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'passport_v3_g2.dispatch', resource: 'pv3g2-scope', resourceId: key, metadata: { purpose, wouldSend: send.length, delivered, sink: 'TEST', liveOutreach: false, byReason } as never } });
    return { scopeKey: key, evaluatedAt: now.toISOString(), visibilityNow: vis, wouldSend: send.length, suppressed: decisions.length - send.length, byReason, deliveredToTestSink: delivered, liveOutreach: false as const };
  }

  /** K-suppressed counts per scope and status: no person-level data. */
  async stats(market: string) {
    if (!MARKET.test(market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code');
    const K = 5;
    const rows = await this.prisma.pv3G2Subscription.groupBy({ by: ['city', 'area', 'kind', 'status'], where: { market: market.toUpperCase() }, _count: { _all: true } });
    return { suppressionK: K, rows: rows.map((r) => ({ city: r.city, area: r.area, kind: r.kind, status: r.status, count: r._count._all >= K ? r._count._all : null, suppressed: r._count._all < K })) };
  }
}
