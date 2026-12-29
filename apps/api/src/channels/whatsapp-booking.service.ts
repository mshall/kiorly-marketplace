import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { PatientProfileReads } from '../common/patient-profile-reads';
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ChannelConversation } from '@kiorly/prisma-client';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError } from '@kiorly/platform/common/errors';
import { AssistantRouter } from '../assistant/assistant-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { patientMarketSignal } from '../common/patient-market-signal';
import { MarketService } from '@kiorly/platform/market/market-public';
import { InboundMessage, MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { CommsSuppressionAdmin } from '../common/ports/comms-suppression-admin';
import { GROWTH_FACTS, type GrowthFactsPort } from '../growth/growth-ports-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { detectEmergency, mapSymptomToSpecialties, normalizeText, SPECIALTY_CODES, SpecialtyCode } from '@kiorly/platform/safety/safety-public';
import { copy, Lang, T } from './whatsapp-copy';
import { legacyLocale } from '@kiorly/platform/common/locales';
import { AsyncLocalStorage } from 'node:async_hooks';
import { NonRetryableOutboxError, OutboxService, registerOutboxRetryPolicy } from '@kiorly/platform/outbox/outbox-public';
import { DirectSendService, directKey, isTerminalDirectSend } from '../common/ports/direct-send.service';
import { NotificationPreferenceWrites, preferenceWriteUnavailable } from '../common/ports/notification-preference-writes';

type State = 'IDLE' | 'CHOOSE_SPECIALTY' | 'CHOOSE_DOCTOR' | 'CHOOSE_SLOT' | 'OFFER_WAITLIST' | 'CONFIRM';
interface Ctx {
  specialties?: SpecialtyCode[];
  doctors?: { id: string; typeId: string; name: string }[];
  providerId?: string; typeId?: string; doctor?: string;
  slots?: { startsAt: string; endsAt: string }[];
  bookingId?: string; startsAt?: string;
}
const SHOWN_SPECIALTIES: SpecialtyCode[] = SPECIALTY_CODES.slice(0, 6) as unknown as SpecialtyCode[];
const YES = new Set(['yes', 'y', 'ok', 'confirm', 'نعم', 'ايوه', 'ايوا', 'تمام', 'اكد', 'تأكيد', 'تاكيد', '1']);
const NO = new Set(['no', 'n', 'لا', 'مش عايز']);
const CANCEL = new Set(['0', 'cancel', 'reset', 'menu', 'الغاء', 'إلغاء', 'قائمه', 'قائمة']);
const STOP = new Set(['stop', 'unsubscribe', 'وقف', 'ايقاف', 'إيقاف', 'الغاء الاشتراك', 'ايقاف الرسائل', 'وقف الرسائل']); // normalised forms; a bare 'الغاء' keeps its old meaning (cancel the booking conversation)
/** A STOP opt-out the comms owner did not confirm, kept in the outbox and replayed with the same nonce. The default 8 attempts last only minutes; 300 at a 300 s cap last about a day, then the row is DEAD for ops replay. */
export const STOP_OPT_OUT_EVENT = 'channels.stop_opt_out';
registerOutboxRetryPolicy(STOP_OPT_OUT_EVENT, { attemptCap: 300, backoffCapMs: 300_000 });
/**
 * B1 (kimi 1608Z): a STOP whose suppression write (address-keyed row, cross-account) was not confirmed by the comms owner gets its OWN durable outbox row. The
 * hub stores the inbound before this handler and drops a same-providerRef redelivery, so the sender's retry never comes back here; the two STOP legs
 * (suppression row / preference opt-out) are queued and replayed independently. The payload carries ONLY the keyed address hash and market - never the raw phone;
 * the handler calls addSuppression by hash with a fresh idempotency key per attempt (idempotent upsert). Same ~1 day budget as the opt-out leg.
 */
export const STOP_SUPPRESSION_EVENT = 'channels.stop_suppression';
registerOutboxRetryPolicy(STOP_SUPPRESSION_EVENT, { attemptCap: 300, backoffCapMs: 300_000 });
const norm = (s?: string) => normalizeText(s ?? '').replace(/[.!؟?,،]/g, '').trim();

/**
 * KXM-BK-11 WhatsApp booking channel (KIORLY_WHATSAPP source). A conversation state machine over the messaging adapter; every
 * booking step goes through the SAME ServiceHandles['booking'] (holds, Idempotency-Key confirm, deposits) as the marketplace app.
 * MODE=mock: inbound arrives via POST /dev/messaging/inbound; replies land in the dev outbox. No real Meta calls.
 */
@Injectable()
export class WhatsAppBookingService implements OnModuleInit {
  private readonly log = new Logger(WhatsAppBookingService.name);
  constructor(
    private readonly prisma: PrismaService, private readonly hub: MessagingHub, private readonly flags: FlagsService, private readonly patients: PatientService, @Inject(SVC.catalog) private readonly catalog: ServiceHandles['catalog'],
    @Inject(SVC.booking) private readonly booking: ServiceHandles['booking'], @Inject(SVC.waitlist) private readonly waitlist: ServiceHandles['waitlist'], private readonly markets: MarketService, private readonly suppression: CommsSuppressionAdmin,
    private readonly profiles: PatientProfileReads,
    private readonly direct: DirectSendService,
    @Optional() @Inject(GROWTH_FACTS) private readonly growthFacts?: GrowthFactsPort, @Optional() private readonly assistant?: AssistantRouter,
    @Optional() private readonly preferenceWrites?: NotificationPreferenceWrites,
    @Optional() private readonly outbox?: OutboxService,
  ) {}

  onModuleInit() {
    this.hub.onInbound('WHATSAPP', (m) => this.handle(m));
    this.outbox?.register(STOP_OPT_OUT_EVENT, async ({ payload }) => {
      if (!this.preferenceWrites) throw preferenceWriteUnavailable('PORT_NOT_WIRED');
      await this.preferenceWrites.optOut(payload.sub, 'WHATSAPP', payload.nonce);
    });
    // B1: independent replay of the failed suppression leg. Only a keyed hash + market are accepted from the row; a stray/malformed payload is never retried.
    this.outbox?.register(STOP_SUPPRESSION_EVENT, async ({ payload }) => {
      const p = payload as { addressHash?: unknown; market?: unknown } | null;
      if (!p || typeof p.addressHash !== 'string' || !/^[A-Za-z0-9_-]{32,64}$/.test(p.addressHash) || typeof p.market !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.market)) throw new NonRetryableOutboxError('STOP_SUPPRESSION_PAYLOAD');
      await this.suppression.addByHash({ addressHash: p.addressHash, market: p.market, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound' });
    });
  }

  /**
   * C10 S3a: the opt-out is an owner command (comms owner). The hub stores the inbound BEFORE this handler runs and drops a redelivery with the same
   * provider ref, so the sender's retry never comes back here: an unconfirmed opt-out is queued in the outbox and replayed with the same key (nonce = inbound log id).
   */
  private async optOutAtOwner(sub: string) {
    // no turn id (called outside `handle`) would make every opt-out share one key: fail closed instead of a constant nonce
    const nonce = this.currentTurn()?.id;
    if (!nonce || nonce === 'nolog') throw preferenceWriteUnavailable('NO_TURN_ID'); // 'nolog' = the inbound carried neither a log id nor a provider ref
    try {
      if (!this.preferenceWrites) throw preferenceWriteUnavailable('PORT_NOT_WIRED');
      await this.preferenceWrites.optOut(sub, 'WHATSAPP', nonce);
    } catch (e) {
      // a failed enqueue must not stop the consent withdrawal and hold release that follow; the owner error is still the one raised
      await this.outbox?.enqueue(this.prisma, { type: STOP_OPT_OUT_EVENT, aggregateType: 'ChannelOptOut', aggregateId: sub, payload: { sub, nonce }, dedupeKey: `stop-opt-out:${sub}:${nonce}` })
        .catch(() => this.log.error('STOP opt-out not confirmed and not queued'));
      throw e;
    }
  }

  /** Per inbound: log id plus a reply ordinal. The rendered body is not part of the key. A retry of the same inbound reuses the same ordinals. */
  private readonly turns = new AsyncLocalStorage<{ id: string; n: number; held?: string; confirmed?: boolean; optOut?: boolean }>();
  /** One phone finishes its turn, machine reply, and fallback commit before the next inbound from that phone starts. */
  private readonly phoneTail = new Map<string, Promise<void>>();

  /** Prototype-only test harnesses construct no instance fields. A missing store means this call is outside `handle`. */
  private currentTurn() { return this.turns?.getStore(); }

  private async reply(c: ChannelConversation, id: string, body: string, sub?: string) {
    const msg = { channel: 'WHATSAPP' as const, sub: sub ?? c.sub ?? undefined, to: c.phone, templateId: T(id), locale: c.locale, body, conversational: true };
    const turn = this.currentTurn();
    const ordinal = turn ? String(++turn.n) : '0';
    const event = turn?.id ?? 'nolog';
    const sent = await this.direct.send({ site: 'WA_BOOKING_REPLY', key: directKey('wa-book', c.id, event, id, ordinal), queue: false, msg });
    // LOCAL keeps today's ignore-the-result behaviour. REMOTE must not mark the inbound DONE when the owner did not send.
    if (!this.direct.isRemote('WA_BOOKING_REPLY') || sent.ok) return;
    const code = sent.error ?? 'OWNER_UNAVAILABLE';
    // A terminal refusal will not succeed on relay retry. Do not turn it into 503 forever, and never fall back to a local send.
    // Every other failed code, including one this release does not name, stays retryable so `fail()` never replaces the reply.
    if (isTerminalDirectSend(sent)) return;
    throw new ApiError(503, code, 'Owner unavailable');
  }
  private async save(c: ChannelConversation, state: State, ctx: Ctx) {
    return this.prisma.channelConversation.update({ where: { id: c.id }, data: { state, context: ctx as object } });
  }

  async handle(m: InboundMessage & { logId: string }) {
    const phone = m.from;
    const prev = this.phoneTail.get(phone) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const tail = prev.then(() => mine, () => mine);
    this.phoneTail.set(phone, tail);
    await prev.then(() => undefined, () => undefined);
    try {
      return await this.handleClaimed(m);
    } finally {
      release();
      if (this.phoneTail.get(phone) === tail) this.phoneTail.delete(phone);
    }
  }

  private async handleClaimed(m: InboundMessage & { logId: string }) {
    const event = m.logId || m.providerRef || 'nolog';
    const inbound = { phone: m.from, text: m.text, buttonPayload: m.buttonPayload, logId: m.logId, providerRef: m.providerRef };
    return this.turns.run({ id: event, n: 0 }, async () => {
      try {
        await this.handleTurn(m);
        // A DETERMINISTIC fallback releases the assistant marker before the machine runs. Record it only after the machine reply is accepted.
        await this.assistant?.commitDeterministicFallback(m.from, inbound);
      } catch (e) {
        await this.assistant?.abandonDeterministicFallback(m.from, inbound);
        throw e;
      }
    });
  }

  private async handleTurn(m: InboundMessage & { logId: string }) {
    const phone = m.from;
    const text = norm(m.buttonPayload ?? m.text);
    const now = new Date();
    const known = await this.prisma.channelConversation.findUnique({ where: { channel_phone: { channel: 'WHATSAPP', phone } }, select: { id: true } });
    let conv = await this.prisma.channelConversation.upsert({ where: { channel_phone: { channel: 'WHATSAPP', phone } }, create: { phone, lastInboundAt: now, locale: /[؀-ۿ]/.test(m.text ?? '') ? 'ar' : 'en' }, update: {} });
    if (!known) await this.growthFacts?.recordFact({ name: 'WhatsAppConversationStarted', naturalKey: conv.id, props: { platform: 'whatsapp' } }).catch(() => undefined); // GRW-P1-J: one per new conversation, no phone
    const profile = await this.prisma.patientProfile.findFirst({ where: { phone, deletedAt: null } });
    const lang: Lang = profile ? legacyLocale(profile.preferredLocale) : /[؀-ۿ]/.test(m.text ?? '') ? 'ar' : (conv.locale as Lang);
    conv = await this.prisma.channelConversation.update({ where: { id: conv.id }, data: { lastInboundAt: now, locale: lang, sub: profile?.sub ?? null } });
    // a stale session never resumes mid-flow: free the hold and start over
    let state = conv.state as State; let ctx = (conv.context ?? {}) as Ctx;
    if (state !== 'IDLE' && conv.expiresAt && conv.expiresAt < now) { await this.releaseHeld(conv.sub, ctx); state = 'IDLE'; ctx = {}; }
    conv = await this.prisma.channelConversation.update({ where: { id: conv.id }, data: { expiresAt: new Date(now.getTime() + cfg().whatsappSessionMinutes * 60_000) } });
    const snapState = state; const snapCtx = ctx;

    try {
    // 0) GRW-P2-D: the assistant front stage. It runs BEFORE the machine so its own holds are freed by the same safety step, but it answers only when the locked flag, consent, budgets and rate allow; STOP and every
    //    miss, model failure or error return DETERMINISTIC and the machine below answers exactly as before. Emergency language is checked again inside the assistant before any model call.
    if (this.assistant) {
      const market0 = profile?.market ?? 'EG';
      if ((await this.assistant.route({ phone, text: m.text, buttonPayload: m.buttonPayload, logId: m.logId, providerRef: m.providerRef }, { id: conv.id, phone, locale: conv.locale, sub: conv.sub, state }, profile ? { sub: profile.sub, market: market0, preferredLocale: profile.preferredLocale } : null)) === 'HANDLED') return;
    }
    // 1) SAFETY FIRST (never a flag): emergency language interrupts everything and blocks booking (KXM-DS-06)
    const em = detectEmergency(m.text);
    if (em.emergency) {
      await this.releaseHeld(conv.sub, ctx);
      await this.save(conv, 'IDLE', {});
      await this.catalog.track('emergency_guidance_shown', { code: em.categories[0] });
      return this.reply(conv, 'emergency', copy.emergency(lang));
    }
    // 1b) channel opt-out (STOP / إلغاء الاشتراك) works even when WhatsApp booking is switched OFF: it is a legal opt-out, never a feature (GRW-P1-I)
    if (STOP.has(text)) {
      const stopTurn = this.currentTurn(); if (stopTurn) stopTurn.optOut = true; // a STOP turn is never rolled back to the pre-turn state
      // The suppression row and the preference opt-out are two separate owner commands (IR 1457Z non-blocking note): hold the FIRST owner error until the
      // local effects (marketing-consent withdrawal, hold release) are done, so a failed suppression write never skips them; no "stopped" reply until both
      // confirmed and the turn is not rolled back. Each failed leg is queued in the outbox INDEPENDENTLY and replayed by its own handler: the hub stores the
      // inbound before this handler and drops a same-ref redelivery, so a sender retry never comes back here (kimi 1608Z B1).
      let unconfirmed: { error: unknown } | undefined;
      const stopMarket = profile?.market ?? 'EG';
      try { await this.suppression.add({ address: phone, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound', market: stopMarket }); }
      catch (error) {
        unconfirmed = { error };
        // Durable retry for the suppression leg: payload = keyed address hash + market ONLY (never the raw phone); dedupeKey per inbound nonce (log id/provider ref).
        const nonce = this.currentTurn()?.id ?? 'nolog';
        const addressHash = this.suppression.addressHashOf(phone);
        await this.outbox?.enqueue(this.prisma, { type: STOP_SUPPRESSION_EVENT, aggregateType: 'CommunicationSuppression', aggregateId: addressHash, payload: { addressHash, market: stopMarket }, dedupeKey: `stop-suppression:${addressHash}:${nonce}` })
          .catch(() => this.log.error('STOP suppression not confirmed and not queued'));
      }
      if (profile) {
        try { await this.optOutAtOwner(profile.sub); } catch (error) { unconfirmed = unconfirmed ?? { error }; }
        if (await this.patients.hasConsent(profile.sub, 'MARKETING_WHATSAPP')) await this.patients.setConsent(profile.sub, 'MARKETING_WHATSAPP', false, { source: 'whatsapp', evidence: 'stop_keyword' });
      }
      await this.releaseHeld(conv.sub, ctx); await this.save(conv, 'IDLE', {});
      if (unconfirmed) throw unconfirmed.error; // the typed 503: never answered as stopped while the owner has not confirmed
      return this.reply(conv, 'stopped', copy.stopped(lang));
    }
    // 2) flag OFF (kiorly.whatsapp_booking, market scope): reply with the app link only
    const market = profile?.market ?? 'EG';
    if (!(await this.flags.isEnabled('kiorly.whatsapp_booking', { market })) || !(await this.marketLive(market))) return this.reply(conv, 'app_link', copy.appLink(lang));
    // 4) identity: booking needs an existing Kiorly profile (consent + identity live in the app)
    if (!profile) return this.reply(conv, 'not_registered', copy.notRegistered(lang));
    if (CANCEL.has(text)) { await this.releaseHeld(profile.sub, ctx); await this.save(conv, 'IDLE', {}); return this.reply(conv, 'cancelled', copy.cancelled(lang), profile.sub); }

    try {
      switch (state) {
        case 'IDLE': return await this.start(conv, profile.sub, lang, m.text ?? '');
        case 'CHOOSE_SPECIALTY': return await this.onSpecialty(conv, profile.sub, lang, ctx, text, m.text ?? '');
        case 'CHOOSE_DOCTOR': return await this.onDoctor(conv, profile.sub, lang, ctx, text);
        case 'CHOOSE_SLOT': return await this.onSlot(conv, profile.sub, lang, ctx, text);
        case 'OFFER_WAITLIST': return await this.onWaitlist(conv, profile.sub, lang, ctx, text);
        case 'CONFIRM': return await this.onConfirm(conv, profile.sub, lang, ctx, text);
      }
    } catch (e) {
      if (isRetryableRemoteSend(e)) throw e;
      return this.fail(conv, profile.sub, lang, ctx, e);
    }
    } catch (e) {
      // A remote send failure must leave the marker un-DONE. Restore the pre-turn state and release a hold this turn created but did not confirm, so the retry replays the same step.
      if (isRetryableRemoteSend(e) && !this.currentTurn()?.optOut) {
        await this.rollbackTurn(conv, profile?.sub ?? conv.sub, snapState, snapCtx);
        throw e;
      }
      throw e;
    }
  }

  private async marketLive(market: string) { try { await this.markets.assertLive(market); return true; } catch { return false; } }

  private async releaseHeld(sub: string | null, ctx: Ctx) {
    if (sub && ctx.bookingId) await this.booking.release(sub, ctx.bookingId).catch(() => undefined);
  }

  // ───────────── steps ─────────────

  private async start(c: ChannelConversation, sub: string, lang: Lang, raw: string) {
    const mapped = mapSymptomToSpecialties(raw);
    if (mapped.length) return this.showDoctors(c, sub, lang, {}, mapped[0]);
    await this.save(c, 'CHOOSE_SPECIALTY', { specialties: SHOWN_SPECIALTIES });
    return this.reply(c, 'choose_specialty', copy.chooseSpecialty(lang, SHOWN_SPECIALTIES), sub);
  }

  private async onSpecialty(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, text: string, raw: string) {
    const idx = /^\d+$/.test(text) ? Number(text) - 1 : -1;
    const code = idx >= 0 ? ctx.specialties?.[idx] : mapSymptomToSpecialties(raw)[0];
    if (!code) return this.reply(c, 'invalid', copy.invalid(lang), sub);
    return this.showDoctors(c, sub, lang, ctx, code);
  }

  private async showDoctors(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, specialty: SpecialtyCode) {
    const res: any = await this.catalog.search({ specialty, sort: 'earliest', pageSize: 3 });
    const items = (res.items ?? []).filter((i: any) => i.bookable && i.defaultTypeId).slice(0, 3);
    if (!items.length) { await this.save(c, 'CHOOSE_SPECIALTY', { specialties: ctx.specialties ?? SHOWN_SPECIALTIES }); return this.reply(c, 'no_doctors', copy.noDoctors(lang), sub); }
    const doctors = items.map((i: any) => ({ id: i.id, typeId: i.defaultTypeId, name: (lang === 'ar' ? i.nameAr : i.nameEn) ?? i.nameEn ?? i.nameAr, fee: i.minFeeMinor, currency: i.currency }));
    await this.save(c, 'CHOOSE_DOCTOR', { doctors: doctors.map(({ id, typeId, name }: any) => ({ id, typeId, name })) });
    return this.reply(c, 'choose_doctor', copy.chooseDoctor(lang, doctors), sub);
  }

  private async onDoctor(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, text: string) {
    const d = /^\d+$/.test(text) ? ctx.doctors?.[Number(text) - 1] : undefined;
    if (!d) return this.reply(c, 'invalid', copy.invalid(lang), sub);
    return this.showSlots(c, sub, lang, { providerId: d.id, typeId: d.typeId, doctor: d.name });
  }

  private async showSlots(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, slotsOverride?: { startsAt: string; endsAt: string }[]) {
    const row = await this.catalog.getRow(ctx.providerId!);
    const now = new Date();
    const slots = (slotsOverride?.length ? slotsOverride : await this.catalog.slots(row, ctx.typeId!, now, new Date(now.getTime() + 7 * 86400_000))).slice(0, 5);
    if (!slots.length) { await this.save(c, 'OFFER_WAITLIST', ctx); return this.reply(c, 'no_slots', copy.noSlots(lang), sub); }
    await this.save(c, 'CHOOSE_SLOT', { ...ctx, slots });
    return this.reply(c, 'choose_slot', copy.chooseSlot(lang, slots), sub);
  }

  private async onWaitlist(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, text: string) {
    if (!YES.has(text)) return this.reply(c, 'invalid', copy.invalid(lang), sub);
    await this.waitlist.join(sub, { providerId: ctx.providerId!, typeId: ctx.typeId! });
    await this.save(c, 'IDLE', {});
    return this.reply(c, 'waitlisted', copy.waitlisted(lang), sub);
  }

  private async onSlot(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, text: string) {
    const s = /^\d+$/.test(text) ? ctx.slots?.[Number(text) - 1] : undefined;
    if (!s) return this.reply(c, 'invalid', copy.invalid(lang), sub);
    const b = await this.booking.createIntent(sub, { providerId: ctx.providerId!, typeId: ctx.typeId!, startsAt: s.startsAt, endsAt: s.endsAt, channel: 'WHATSAPP' }, {}, await patientMarketSignal(this.profiles, sub)); // 5-minute hold (BK-02); the owner states the patient market (AH-C2 F2)
    const turn = this.currentTurn(); if (turn) turn.held = b.id;
    await this.save(c, 'CONFIRM', { ...ctx, bookingId: b.id, startsAt: s.startsAt });
    return this.reply(c, 'held_confirm', copy.heldConfirm(lang, ctx.doctor ?? '', s.startsAt), sub);
  }

  private async onConfirm(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, text: string) {
    if (NO.has(text)) { await this.releaseHeld(sub, ctx); await this.save(c, 'IDLE', {}); return this.reply(c, 'cancelled', copy.cancelled(lang), sub); }
    if (!YES.has(text)) return this.reply(c, 'invalid', copy.invalid(lang), sub);
    const b = await this.booking.confirm(sub, ctx.bookingId!, { marketplaceConsent: true }); // idempotent: Idempotency-Key = booking id (BK-03/05)
    const turn = this.currentTurn(); if (turn) turn.confirmed = true;
    await this.save(c, 'IDLE', {});
    await this.reply(c, 'confirmed', copy.confirmed(lang, ctx.doctor ?? '', ctx.startsAt ?? b.startsAt.toString(), b.status === 'PENDING_CLINIC'), sub);
    if (b.depositStatus === 'REQUIRED' && (await this.flags.isEnabled('kiorly.pay_deposits', { market: 'EG' }))) {
      const d = await this.booking.depositCheckout(sub, b.id);
      await this.reply(c, 'deposit', copy.deposit(lang, d.checkoutUrl ?? ''), sub);
    }
  }

  private async fail(c: ChannelConversation, sub: string, lang: Lang, ctx: Ctx, e: unknown) {
    const body = e instanceof ApiError ? (e.getResponse() as Record<string, any>) : {};
    const code = body.code as string | undefined;
    const alts = (body.alternatives ?? []) as { startsAt: string; endsAt: string }[];
    if ((code === 'SLOT_TAKEN' || code === 'HOLD_EXPIRED') && ctx.providerId) {
      await this.reply(c, 'slot_taken', code === 'HOLD_EXPIRED' ? copy.holdExpired(lang) : copy.slotTaken(lang), sub);
      if (alts.length) { await this.save(c, 'CHOOSE_SLOT', { ...ctx, bookingId: undefined, slots: alts.slice(0, 3) }); return this.reply(c, 'choose_slot', copy.chooseSlot(lang, alts.slice(0, 3)), sub); }
      return this.showSlots(c, sub, lang, { ...ctx, bookingId: undefined });
    }
    if (code === 'CLINIC_SYSTEM_BUSY') return this.reply(c, 'busy', copy.busy(lang), sub);
    await this.releaseHeld(sub, ctx);
    await this.save(c, 'IDLE', {});
    return this.reply(c, 'generic', copy.generic(lang), sub);
  }

  private async rollbackTurn(c: ChannelConversation, sub: string | null, state: State, ctx: Ctx) {
    const turn = this.currentTurn();
    if (turn?.held && !turn.confirmed) await this.releaseHeld(sub, { bookingId: turn.held });
    await this.save(c, state, ctx);
  }

  conversation(phone: string) { return this.prisma.channelConversation.findUnique({ where: { channel_phone: { channel: 'WHATSAPP', phone } } }); }
}

/** `reply` throws 503 only for a retryable remote send. Any such 503 must roll the turn back; `CLINIC_SYSTEM_BUSY` is a booking refusal and still goes through `fail()`. */
function isRetryableRemoteSend(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.getStatus() !== 503) return false;
  const body = e.getResponse();
  const code = typeof body === 'object' && body && 'code' in body ? String((body as { code?: unknown }).code ?? '') : '';
  return code !== 'CLINIC_SYSTEM_BUSY';
}
