import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { Prisma } from '@kiorly/prisma-client';
import { ApiError, badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { addressHash, ipHashOf, randomToken } from '@kiorly/platform/common/privacy-hash';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { MarketService } from '@kiorly/platform/market/market-public';
import { decideAvailability, defaultMode, publicDecision, type AvailabilityDecision, type AvailabilityMode, type DecisionInput } from './availability.decision';
import { assertCanApprove, buildPause, buildResume, buildRollback, inForce, PolicyError, upcoming, validateDraft, type NewVersion, type PolicyVersion } from './availability.policy';
import { CONSENT_TEXT_VERSION, LAUNCH_NOTICE_PROPOSED, MARKETING_TEXT_VERSION, cleanInterest, InterestError, type InterestInput } from './launch-interest';
import { MessagingHub, channelMode } from '@kiorly/platform/messaging/messaging-public';
import { DirectSendService, directKey, type DirectSendMessage } from '../common/ports/direct-send.service';
import { Optional } from '@nestjs/common';

type DecisionInputFacts = DecisionInput;
export interface DecideOptions {
  careTypeEnabled?: boolean; districtCovered?: boolean; userEligible?: boolean; forTransaction?: boolean; at?: Date;
  /** Raw facts the service resolves itself, so every channel feeds the same inputs: care type code, home district, and whether a deposit is required. */
  careType?: string; district?: string; depositRequired?: boolean;
  /** Coverage is checked only for an at-home request; a clinic visit uses the district only to find the policy scope. */
  homeVisit?: boolean;
}
const CARE_FLAG: Record<string, string> = { PHYSIOTHERAPY: 'kiorly.category.physiotherapy', HOME_NURSING: 'kiorly.category.nursing' };

const rethrow = (e: unknown): never => {
  if (e instanceof PolicyError) throw badRequest(e.code, e.message);
  if (e instanceof InterestError) throw badRequest(e.code, e.message);
  throw e;
};
const toVersion = (r: { id: string; scopeId: string; version: number; mode: string; paused: boolean; status: string; effectiveFrom: Date | null; note: string; rollbackOf: string | null; emergency: boolean; createdBy: string; approvedBy: string | null; createdAt: Date }): PolicyVersion => ({ ...r, mode: r.mode as AvailabilityMode, status: r.status as PolicyVersion['status'] });

/** Composition root of the availability decision: it gathers the facts and hands them to the pure rules. */
@Injectable()
export class AvailabilityService {
  private readonly limiter: RateLimiter;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly markets: MarketService, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads, @Optional() private readonly hub?: MessagingHub, @Optional() private readonly direct?: DirectSendService) {
    this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never);
  }

  private async history(market: string): Promise<PolicyVersion[]> {
    return (await this.prisma.availabilityPolicyVersion.findMany({ where: { scopeId: market }, orderBy: { version: 'asc' } })).map(toVersion);
  }

  /** The single decision for a market. `at` previews a moment (draft preview and scheduled changes); omitted = now. */
  async decide(market: string, o: DecideOptions = {}): Promise<AvailabilityDecision> {
    const cc = market.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) throw badRequest('INVALID_MARKET', 'market must be a two-letter country code');
    const at = o.at ?? new Date();
    const dKey = o.district ? o.district.trim().toLowerCase().replace(/[\s_]+/g, '-').toUpperCase() : null; // same slug form as common/district
    const [marketPolicy, districtPolicy, marketLive, marketplaceEnabled] = await Promise.all([
      this.history(cc).then((h) => inForce(h, at)),
      dKey && /^[A-Z0-9_-]{2,40}$/.test(dKey) ? this.history(`${cc}:${dKey}`).then((h) => inForce(h, at)) : Promise.resolve(null),
      this.markets.isLive(cc).catch(() => undefined),
      this.flags.isEnabled('kiorly.marketplace', { market: cc }).catch(() => undefined),
    ]);
    // One district can be opened (or paused) on its own while the market stays in prelaunch: a district version of the policy (scope "EG:MAADI") overrides the market's for people in that district.
    // It can never open a market whose own switch is off (marketLive stays authoritative in the decision).
    const policy = districtPolicy ?? marketPolicy;
    const facts = await this.facts(cc, o);
    return decideAvailability({ mode: policy?.mode ?? defaultMode(marketLive), paused: !!(districtPolicy?.paused || marketPolicy?.paused), marketLive, marketplaceEnabled, userEligible: o.userEligible, forTransaction: o.forTransaction, ...facts });
  }

  /** Care category, supply, district coverage and payment readiness: resolved here so search, booking, mobile, SEO and provider channels all feed the same inputs. Only asked when the caller names them. */
  private async facts(cc: string, o: DecideOptions): Promise<Pick<DecisionInputFacts, 'careTypeEnabled' | 'inventoryAvailable' | 'districtCovered' | 'paymentsReady'>> {
    const key = o.careType ? CARE_FLAG[o.careType] : undefined;
    const careTypeEnabled = o.careTypeEnabled ?? (key ? await this.flags.isEnabled(key, { market: cc }).catch(() => undefined) : o.careType ? true : undefined);
    let inventoryAvailable: boolean | undefined;
    let districtCovered = o.districtCovered;
    if (o.careType) {
      const where = { status: 'LIVE', market: cc, careType: o.careType } as const;
      inventoryAvailable = (await this.providerReads.count({ where, take: 1 } as never).catch(() => 1)) > 0;
      if (o.homeVisit && o.district && districtCovered === undefined) districtCovered = (await this.providerReads.count({ where: { ...where, serviceLocations: { has: 'HOME' }, coverageDistricts: { has: o.district } } }).catch(() => 1)) > 0;
    }
    const paymentsReady = o.depositRequired ? await this.flags.isEnabled('kiorly.pay_deposits', { market: cc }).catch(() => undefined) : undefined;
    return { careTypeEnabled, inventoryAvailable, districtCovered, paymentsReady };
  }

  async publicDecision(market: string, o: DecideOptions = {}) {
    return { market: market.trim().toUpperCase(), ...publicDecision(await this.decide(market, o)) };
  }

  /** The submission-time gate: the same decision, applied again when a patient tries to hold or confirm. Fails closed with a localisable code. */
  async assertBookingOpen(market: string, o: Omit<DecideOptions, 'forTransaction'> = {}): Promise<void> {
    await this.flags.assertEnabled('kiorly.marketplace', { market: market.trim().toUpperCase() }); // a switched-off flag keeps its own contract (403 FEATURE_DISABLED {key, scope})
    const d = await this.decide(market, { ...o, forTransaction: false });
    if (!d.bookingOpen) throw forbidden(d.state === 'PAUSED' ? 'BOOKING_PAUSED' : 'BOOKING_NOT_OPEN', 'New bookings are not open for this market right now', { state: d.state, cta: d.cta });
  }

  // ───────────── operations: readiness, history, draft, approve, rollback, pause ─────────────

  /** Readiness view for operations: why a capability is blocked (internal reason codes), what is in force and what is scheduled. Not a public endpoint. */
  async readiness(market: string) {
    const cc = market.trim().toUpperCase();
    const h = await this.history(cc);
    const now = new Date();
    const [scopeMarket, scopeDistrict] = cc.split(':');
    const decision = await this.decide(scopeMarket!, { at: now, ...(scopeDistrict ? { district: scopeDistrict } : {}) });
    const paymentsOn = await this.flags.isEnabled('kiorly.pay_deposits', { market: scopeMarket! }).catch(() => undefined);
    // Three separate answers, so a blocked capability says which one is blocked and why. Independent software access (clinic tools) never depends on marketplace acquisition.
    const capabilities = [
      { key: 'product_access', ready: true, reasons: [] as string[], note: 'Independent software access for clinics does not depend on marketplace acquisition' },
      { key: 'marketplace_availability', ready: decision.bookingOpen, reasons: decision.reasons, note: 'New patient bookings through the marketplace' },
      { key: 'payment_readiness', ready: paymentsOn === true, reasons: paymentsOn === true ? [] : [paymentsOn === undefined ? 'PAYMENT_FLAG_UNKNOWN' : 'DEPOSITS_OFF'], note: 'Deposits and online payment; bookings without a deposit are unaffected' },
    ];
    return { market: cc, decision, capabilities, inForce: inForce(h, now), upcoming: upcoming(h, now), history: [...h].reverse(), asOf: now.toISOString() };
  }

  async preview(market: string, at: Date) { return this.decide(market, { at }); }

  private async insert(cc: string, v: NewVersion, actor: string): Promise<PolicyVersion> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const last = await this.prisma.availabilityPolicyVersion.findFirst({ where: { scopeId: cc }, orderBy: { version: 'desc' }, select: { version: true } });
      try {
        const row = await this.prisma.availabilityPolicyVersion.create({ data: { scopeId: cc, version: (last?.version ?? 0) + 1, mode: v.mode, paused: v.paused, status: v.status, effectiveFrom: v.effectiveFrom, note: v.note, rollbackOf: v.rollbackOf, emergency: v.emergency, createdBy: actor, approvedBy: v.approvedBy, approvedAt: v.status === 'APPROVED' ? new Date() : null } });
        await this.audit(actor, v.emergency ? 'availability.pause' : v.rollbackOf ? 'availability.rollback' : `availability.${v.status.toLowerCase()}`, cc, { version: row.version, mode: v.mode, paused: v.paused, status: v.status, effectiveFrom: v.effectiveFrom, emergency: v.emergency, rollbackOf: v.rollbackOf });
        return toVersion(row);
      } catch (e) { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e; } // two admins raced for the same number: retry with the next one
    }
    throw conflict('VERSION_CONFLICT', 'Another change was recorded at the same time; try again');
  }
  private async audit(actor: string, action: string, cc: string, metadata: Record<string, unknown>) {
    await this.prisma.auditLog.create({ data: { actor, action, resource: 'AvailabilityPolicy', resourceId: cc, metadata: JSON.parse(JSON.stringify(metadata)) } });
  }

  async createDraft(actor: string, market: string, b: { mode: string; effectiveFrom?: string; note: string }) {
    const cc = market.toUpperCase();
    try {
      const effectiveFrom = b.effectiveFrom ? new Date(b.effectiveFrom) : null;
      validateDraft({ mode: b.mode, effectiveFrom, note: b.note }, new Date());
      return await this.insert(cc, { mode: b.mode as AvailabilityMode, paused: false, status: 'DRAFT', effectiveFrom, note: b.note.trim(), rollbackOf: null, emergency: false, approvedBy: null }, actor);
    } catch (e) { return rethrow(e); }
  }
  async decideDraft(actor: string, market: string, version: number, approve: boolean, note?: string) {
    const cc = market.toUpperCase();
    const row = await this.prisma.availabilityPolicyVersion.findUnique({ where: { scopeId_version: { scopeId: cc, version } } });
    if (!row) throw notFound('VERSION_NOT_FOUND', 'No such version');
    try { assertCanApprove(toVersion(row), actor); } catch (e) { return rethrow(e); }
    const claimed = await this.prisma.availabilityPolicyVersion.updateMany({ where: { id: row.id, status: 'DRAFT' }, data: { status: approve ? 'APPROVED' : 'REJECTED', approvedBy: actor, approvedAt: new Date() } });
    if (claimed.count !== 1) throw conflict('NOT_A_DRAFT', 'This version was already decided');
    await this.audit(actor, approve ? 'availability.approve' : 'availability.reject', cc, { version, note });
    return toVersion((await this.prisma.availabilityPolicyVersion.findUnique({ where: { id: row.id } }))!);
  }
  async rollback(actor: string, market: string, toVersion_: number, note: string) {
    const cc = market.toUpperCase();
    const h = await this.history(cc);
    try { return await this.insert(cc, buildRollback(h, inForce(h, new Date()), toVersion_, actor, note), actor); } catch (e) { return rethrow(e); }
  }
  async pause(actor: string, market: string, note: string) {
    const cc = market.toUpperCase();
    try { return await this.insert(cc, buildPause(inForce(await this.history(cc), new Date()), actor, note, defaultMode(await this.markets.isLive(cc).catch(() => undefined))), actor); } catch (e) { return rethrow(e); } // with no policy yet, the pause keeps the mode the market flag implies, so the later resume restores exactly that
  }
  async resume(actor: string, market: string, note: string) {
    const cc = market.toUpperCase();
    try { return await this.insert(cc, buildResume(inForce(await this.history(cc), new Date()), note), actor); } catch (e) { return rethrow(e); }
  }

  // ───────────── launch interest (consented, no medical data) ─────────────

  async registerInterest(input: InterestInput, ip?: string) {
    const ipKey = ipHashOf(ip); // daily-rotating keyed hash: the address itself is never stored
    const lim = await this.limiter.hit(`launch-interest:${ipKey}`, 8, 3_600_000);
    if (!lim.ok) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: lim.retryAfterSec });
    let c;
    try { c = cleanInterest(input); } catch (e) { return rethrow(e); }
    const contactHash = addressHash(c.contact);
    const where = { market_service_kind_contactHash: { market: c.market, service: c.service, kind: c.kind, contactHash } };
    const existing = await this.prisma.launchInterest.findUnique({ where });
    if (existing) { // idempotent: the same person signing up again changes nothing (and a withdrawn sign-up becomes active again only through a fresh consent)
      if (existing.withdrawnAt) await this.prisma.launchInterest.update({ where: { id: existing.id }, data: { withdrawnAt: null, consentedAt: new Date(), consentText: CONSENT_TEXT_VERSION, district: c.district ?? existing.district } });
      // the answer has the same shape as a first sign-up but never carries the stored token: someone who only knows this number must not be able to withdraw the real person's consent
      return { status: 'REGISTERED' as const, withdrawToken: randomToken(24) };
    }
    const withdrawToken = randomToken(24);
    await this.prisma.launchInterest.create({ data: { ...(c.marketing ? { marketingConsentedAt: new Date(), marketingConsentText: MARKETING_TEXT_VERSION } : {}), market: c.market, service: c.service, district: c.district, kind: c.kind, contactKind: c.contactKind, contactEnc: encryptField(c.contact), contactHash, locale: c.locale, consentText: CONSENT_TEXT_VERSION, withdrawToken } });
    return { status: 'REGISTERED' as const, withdrawToken };
  }
  async withdrawInterest(token: string) {
    if (typeof token !== 'string' || token.length < 16) throw badRequest('INVALID_TOKEN', 'Invalid withdrawal token');
    const r = await this.prisma.launchInterest.updateMany({ where: { withdrawToken: token, withdrawnAt: null }, data: { withdrawnAt: new Date() } });
    return { status: r.count ? ('WITHDRAWN' as const) : ('ALREADY_WITHDRAWN' as const) };
  }
  /** Ops: how many people are waiting, per market, service and district. Counts only, never contacts. */
  async interestCounts(market: string) {
    const rows = await this.prisma.launchInterest.groupBy({ by: ['service', 'district', 'kind'], where: { market: market.toUpperCase(), withdrawnAt: null }, _count: { _all: true } });
    return rows.map((r) => ({ service: r.service, district: r.district, kind: r.kind, waiting: r._count._all }));
  }
  /**
   * The launch sender: tells the people who asked, once, that their market is open. Goes through the platform MessagingHub (the only sender: consent, suppression, quiet hours, STOP).
   * Refuses unless the one decision says booking is open. Transactional by default (the notice is what they asked for); MARKETING reaches only people who ticked the separate marketing consent.
   * dryRun (default) counts without sending. Wording is PROPOSED until the founder and counsel approve it.
   */
  /** Launch notices are operational test traffic: no real SMS/e-mail unless every outbound channel is mock (same rule as lifecycle test-send). */
  private assertLaunchNoticeSandbox() {
    for (const ch of ['SMS', 'EMAIL'] as const) {
      const mode = this.hub?.channelMode(ch) ?? channelMode(ch);
      if (mode !== 'mock') throw conflict('LAUNCH_NOTICE_MOCK_ONLY', 'Launch notices with dryRun:false require SMS and EMAIL in mock mode (sandbox only)');
    }
  }

  async sendLaunchNotices(actor: string, market: string, o: { service?: string; dryRun?: boolean; messageClass?: 'TRANSACTIONAL' | 'MARKETING' } = {}) {
    const cc = market.trim().toUpperCase();
    const service = o.service && o.service !== 'any' ? o.service : undefined;
    const klass = o.messageClass ?? 'TRANSACTIONAL';
    const decision = await this.decide(cc);
    if (!decision.bookingOpen || decision.state !== 'LIVE') throw conflict('MARKET_NOT_OPEN', 'Launch notices are sent only after the market is open (state LIVE)', { state: decision.state });
    const rows = await this.prisma.launchInterest.findMany({
      where: { market: cc, kind: 'LAUNCH', withdrawnAt: null, notifiedAt: null, ...(service ? { OR: [{ service }, { service: 'any' }] } : {}), ...(klass === 'MARKETING' ? { marketingConsentedAt: { not: null } } : {}) },
      orderBy: { createdAt: 'asc' }, take: 500,
    });
    const dryRun = o.dryRun !== false;
    if (dryRun || !this.hub) return { dryRun: true, wouldSend: rows.length, messageClass: klass, hubAvailable: !!this.hub, wording: 'PROPOSED' as const };
    // P12-02-5a site 2: `DirectSendService` (PR 646). LOCAL = today's hub call with the exact object built below, unchanged; REMOTE = notify.sendDirect (AVAILABILITY_NOTICE, one explicit target per row).
    // Without an injected helper (a unit that builds the class by hand) the helper is built around the same hub; with the remote flag on and no PortClients it is a typed refusal, never a hub call.
    const sender = this.direct ?? new DirectSendService(this.hub);
    // F-2 (class F, parked, not decided here): a MARKETING launch notice never crosses the owner port and is never downgraded to TRANSACTIONAL. Refused before the loop; LOCAL and the dry run are unchanged.
    if (sender.isRemote('AVAILABILITY_NOTICE') && klass === 'MARKETING') throw conflict('LAUNCH_NOTICE_MARKETING_NOT_REMOTE', 'Marketing launch notices are not sent through the owner port; only transactional launch notices can cross');
    this.assertLaunchNoticeSandbox();
    let sent = 0; let failed = 0; let queued = 0;
    for (const r of rows) {
      const to = decryptField(r.contactEnc);
      const locale = r.locale === 'en' ? 'en' : 'ar';
      const msg: DirectSendMessage = { channel: r.contactKind === 'EMAIL' ? 'EMAIL' : 'SMS', to, templateId: 'launch_notice_v1_proposed', locale, body: LAUNCH_NOTICE_PROPOSED[locale], subject: 'Kiorly', market: cc, messageClass: klass };
      // The key is built from the business row id, never from the contact or the body: one key per launch-interest row, deterministic across re-runs; tier notice (22 h).
      const res = await sender.send({ site: 'AVAILABILITY_NOTICE', key: directKey('launch-notice', r.id), msg }).catch(() => ({ ok: false }));
      // queued (owner unreachable, durable): not sent yet and not failed; notifiedAt stays null so a re-run re-enqueues the same keys and the owner dedupes/replays by key.
      if ((res as { queued?: boolean }).queued === true) { queued++; continue; }
      if ((res as { ok?: boolean }).ok === false) { failed++; continue; }
      await this.prisma.launchInterest.update({ where: { id: r.id }, data: { notifiedAt: new Date() } });
      sent++;
    }
    await this.audit(actor, 'availability.launch_notices', cc, { service: service ?? 'any', messageClass: klass, sent, failed, ...(queued ? { queued } : {}) });
    return { dryRun: false, sent, failed, ...(queued ? { queued } : {}), messageClass: klass, wording: 'PROPOSED' as const };
  }

  /** For the single communication layer at launch: decrypts only for an authorised sender job. Not exposed over HTTP. */
  async contactsFor(market: string, service: string): Promise<{ id: string; contact: string; kind: string; locale: string }[]> {
    const rows = await this.prisma.launchInterest.findMany({ where: { market: market.toUpperCase(), withdrawnAt: null, OR: [{ service }, { service: 'any' }] } });
    return rows.map((r) => ({ id: r.id, contact: decryptField(r.contactEnc), kind: r.contactKind, locale: r.locale }));
  }
}

