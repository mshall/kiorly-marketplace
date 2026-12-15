import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { inboxRunner } from '@kiorly/engines';
import { WebhookInboxStore } from './webhook-inbox.store';
import { validateEvent } from '@kiorly/contracts';
import { cfg } from '../common/config';
import { ApiError } from '../common/errors';
import { verifyWebhook } from '../common/hmac';
import { BookingService } from '../booking/booking-public';
import { CarePlanService, SafetyService } from '../homecare/homecare-public';
import { CatalogService } from '../catalog/catalog-public';
import { EngagementService } from '../engagement/engagement-public';
import { LabService, NurseLabRelayService } from '../lab/lab-public';
import { ImagingService } from '../imaging/imaging-public';
import { LabIdentityService, WalletService } from '../diagnostics/diagnostics-public';
import { PharmacyService } from '../pharmacy/pharmacy-public';
import { PartnerRegistry } from '../partners/partners-public';
import { WaitlistService } from '../waitlist/waitlist-public';
import { RecordsService } from '../records/records-public';
import { RxClarificationService, RxRelayService } from '../rx-relay/rx-relay-public';
import { clarificationRelayEnabled } from '../common/erx-flags';
import { HandoffService, RecallService } from '../continuity/continuity-public';
import { isPatientIdentityEvent, patientIdentityReceiptPayload } from './patient-identity-events';
import { PrismaService } from '../prisma/prisma.service';
import { IdentityLinkEventsService } from '../patient/patient-public';
import { CommsService } from '../comms/comms-public';
import { CommissionClaimsService } from '../commissions/commissions-public';
import { TrustService } from '../trust/trust-public';
import { PublicSiteCache } from '../public-site/public-site-public';
import { WidgetRegistrationService } from '../widget/widget-public';
import { VerificationUpdateService } from '../partner-onboarding/partner-onboarding-public';
import { CROSS_PRODUCT_EVENTS, GROWTH_REVENUE, LINK_REGISTRY, type CrossProductEventPort, type GrowthRevenuePort, type LinkRegistryPort } from '../growth/growth-ports-public';
import { SEO_TRIGGER, type SeoTriggerPort } from '../growth/seo-automation/seo-automation-public';
import { VERTICAL_EVENT_TYPES, VerticalEventsService } from '../verticals/verticals-public';
import { B2bReferralService, PromotionProjectionService, PromotionReviewService, SponsoredDiscountService } from '../growth/growth-public';

const BOOKING_EVENTS = new Set(['APPOINTMENT_CONFIRMED', 'RESCHEDULED', 'APPOINTMENT_RESCHEDULED', 'CANCELLED_BY_CLINIC', 'CANCELLED_BY_PATIENT', 'CHECKED_IN', 'CHECK_IN_REVERTED', 'COMPLETED', 'NO_SHOW', 'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT', 'HOME_VISIT_ASSIGNED', 'HOME_VISIT_EN_ROUTE', 'HOME_VISIT_ABORTED_UNSAFE']);

/** Kiorly → Kiorly webhooks: HMAC-verified, de-duplicated on eventId, drive the KX-03 §05 transitions. */
/** The only event types the signed `radiology` webhook source may send (R-P0-10). */
export const RADIOLOGY_SOURCE_EVENTS: ReadonlySet<string> = new Set(['RadiologyReportReleased', 'RadiologyCriticalFindingEscalated', 'CommunicationRequested', ...VERTICAL_EVENT_TYPES]); // wave 2 (contracts 1.59.0): the six vertical events too
/** Kiorly Dental (wave 2, contracts 1.59.0): a signed Dental source may send only the vertical events. */
export const DENTAL_SOURCE_EVENTS: ReadonlySet<string> = new Set([...VERTICAL_EVENT_TYPES]);

@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly log = new Logger('webhooks');
  /** G-P1-05: the shared E46 inbox runner over Postgres (InboundEventInbox). Used only while KX_INBOUND_DLQ_ENABLED is on. */
  private runner!: inboxRunner.InboxRunner<undefined>;
  static readonly CONSUMER = 'kiorex.webhooks';
  constructor(private readonly prisma: PrismaService, private readonly commissionClaims: CommissionClaimsService, private readonly booking: BookingService, private readonly catalog: CatalogService, private readonly engagement: EngagementService, private readonly trust: TrustService, private readonly records: RecordsService, private readonly rxRelay: RxRelayService, private readonly waitlist: WaitlistService, private readonly pharmacy: PharmacyService, private readonly lab: LabService, private readonly imaging: ImagingService, private readonly wallet: WalletService, private readonly partners: PartnerRegistry, private readonly safety: SafetyService, private readonly carePlans: CarePlanService, private readonly nurseLab: NurseLabRelayService, private readonly publicSite: PublicSiteCache, private readonly widgets: WidgetRegistrationService, @Inject(GROWTH_REVENUE) private readonly revenue: GrowthRevenuePort, @Inject(LINK_REGISTRY) private readonly linkRegistry: LinkRegistryPort, private readonly verificationUpdates: VerificationUpdateService, private readonly promotionProjection: PromotionProjectionService, private readonly promotionReviews: PromotionReviewService, private readonly sponsoredDiscounts: SponsoredDiscountService, private readonly corporateLeads: B2bReferralService, private readonly identityLinks: IdentityLinkEventsService, private readonly labIdentity: LabIdentityService, private readonly comms: CommsService, @Optional() @Inject(CROSS_PRODUCT_EVENTS) private readonly crossProduct?: CrossProductEventPort, @Optional() @Inject(SEO_TRIGGER) private readonly seoTrigger?: SeoTriggerPort, @Optional() private readonly verticalEvents?: VerticalEventsService, @Optional() private readonly rxClarify?: RxClarificationService, @Optional() private readonly handoff?: HandoffService, @Optional() private readonly recall?: RecallService) {}

  onModuleInit() {
    this.runner = new inboxRunner.InboxRunner(new WebhookInboxStore(this.prisma));
    // operator replay re-applies a dead-lettered envelope through the same route (every effect is idempotent by its natural key)
    this.runner.register(WebhooksService.CONSUMER, async (_scope, payload) => {
      const { env, ctx } = payload as { env: any; ctx: { registrationId: string | null; source?: string; identityValid?: boolean } };
      const outcome = await this.route(env, ctx);
      await this.finishReceipt(env.eventId, outcome);
      return outcome;
    });
  }

  /** The sender scope of an inbound event: a replay names it and can only touch that sender's dead letters. */
  static scopeOf(source: string, registrationId: string | null) { return source === 'kiorly' ? 'kiorly' : `${source}:${registrationId ?? 'unregistered'}`; }

  private async finishReceipt(eventId: string, outcome: string) {
    await this.prisma.webhookReceipt.update({ where: { eventId }, data: { status: outcome === 'IGNORED' || outcome === 'UNKNOWN_BOOKING' || outcome === 'SCOPE_MISMATCH' ? 'IGNORED' : 'PROCESSED', processedAt: new Date(), error: outcome === 'UNKNOWN_BOOKING' ? 'no matching Kiorly booking or linked patient' : outcome === 'SCOPE_MISMATCH' ? 'waitlist offer outside the entry scope' : null } });
  }

  /** G-P1-05: the route under the shared inbox runner. Transient failure: the receipt is dropped and the sender retries (attempts counted); after
   *  KX_INBOUND_MAX_ATTEMPTS, or a permanent (4xx) rejection, the event is dead-lettered and answered 200 DEAD_LETTERED so the sender stops. */
  private async receiveViaInbox(env: any, eventId: string, ctx: { registrationId: string | null; source: 'kiorly' | 'pharmacy' | 'lab' | 'radiology' | 'dental'; identityValid: boolean }) {
    const scope = WebhooksService.scopeOf(ctx.source, ctx.registrationId);
    const r = await this.runner.run({ orgId: scope, consumer: WebhooksService.CONSUMER, eventId, eventType: env.type, payload: { env, ctx } }, () => this.route(env, ctx), {
      retry: { maxAttempts: Math.max(1, cfg().inboundMaxAttempts), baseMs: 0, capMs: 0, random: () => 0 }, // the sender's own retry cadence paces attempts; the runner counts them
      permanent: (e) => e instanceof ApiError && e.getStatus() < 500, onPermanent: 'dead',
      onDead: async (e, info) => { await this.prisma.auditLog.create({ data: { actor: 'system:webhooks', action: 'webhook.dead_lettered', resource: 'InboundEventInbox', resourceId: e.eventId, metadata: { scope, type: e.eventType, attempts: info.attempts, permanent: info.permanent } } }); },
    });
    if (r.outcome === 'APPLIED' || r.outcome === 'DUPLICATE_IGNORED') {
      const outcome = (r.value as string | undefined) ?? 'IGNORED';
      if (ctx.source === 'kiorly' && (outcome === 'APPLIED' || outcome === 'IGNORED')) await this.crossProduct?.onKiorlyEvent({ type: env.type, data: env.data }).catch(() => undefined);
      await this.finishReceipt(eventId, outcome);
      return { status: outcome };
    }
    if (r.outcome === 'DEAD_LETTERED') {
      await this.prisma.webhookReceipt.update({ where: { eventId }, data: { status: 'DEAD', processedAt: new Date(), error: 'dead-lettered: operator replay required' } });
      return { status: 'DEAD_LETTERED' };
    }
    await this.prisma.webhookReceipt.delete({ where: { eventId } }).catch(() => undefined); // RETRY_SCHEDULED / NOT_DUE: the sender re-delivers
    throw new ApiError(500, 'WEBHOOK_PROCESSING_FAILED', 'processing failed; retry', { retryable: true });
  }

  /** G-P1-05 ops: dead letters of one sender scope (ids, type, attempts, error; never the envelope). */
  async inbox(q: { scope?: string; state?: string; take?: number }) {
    const rows = await this.prisma.inboundEventInbox.findMany({ where: { consumer: WebhooksService.CONSUMER, ...(q.scope ? { orgId: q.scope } : {}), state: q.state ?? 'DEAD' }, orderBy: { updatedAt: 'desc' }, take: Math.min(q.take ?? 50, 200), select: { eventId: true, eventType: true, orgId: true, state: true, attempts: true, lastError: true, updatedAt: true } });
    return rows.map((r) => ({ eventId: r.eventId, type: r.eventType, scope: r.orgId, state: r.state, attempts: r.attempts, lastError: r.lastError, updatedAt: r.updatedAt.toISOString() }));
  }

  /** G-P1-05 ops: controlled replay. The operator names the sender scope and the event ids; only DEAD rows of that scope are reset and re-applied. Audited with the reason. */
  async replay(actor: string, b: { scope: string; eventIds: string[]; reason: string }) {
    const r = await this.runner.replayAndApply(b.scope, WebhooksService.CONSUMER, b.eventIds);
    await this.prisma.auditLog.create({ data: { actor, action: 'webhook.replay', resource: 'InboundEventInbox', resourceId: b.scope, metadata: { eventIds: b.eventIds, reason: b.reason.slice(0, 300), reset: r.reset, results: r.results } as any } });
    return r;
  }

  /** `source` selects the shared secret: kiorly (Clinic) | pharmacy | lab | radiology (registered RADIOLOGY client key, report events only). Same signature scheme (`sha256=HMAC(ts.rawBody)`) and eventId de-duplication for all. */
  async receive(raw: string, h: { signature?: string; timestamp?: string; eventIdHeader?: string; clientKey?: string }, source: 'kiorly' | 'pharmacy' | 'lab' | 'radiology' | 'dental' = 'kiorly') {
    // Partners sign with a PER-PARTNER secret selected by X-Kiorly-Client-Key (PartnerRegistry); Kiorly Clinic keeps the single global secret.
    const auth = source === 'kiorly' ? { secret: cfg().kiorlyWebhookSecret, registrationId: null as string | null } : await this.partners.webhookAuth(source === 'pharmacy' ? 'PHARMACY' : source === 'radiology' ? 'RADIOLOGY' : source === 'dental' ? 'DENTAL' : 'LAB', h.clientKey);
    const secret = auth?.secret; const registrationId = auth?.registrationId ?? null; // the registration whose secret verified this event: it may only touch its own orders / bookings
    if (!secret || !verifyWebhook(secret, h.signature, raw, h.timestamp)) throw new ApiError(401, 'INVALID_SIGNATURE', 'Webhook signature rejected');
    let env: any;
    try { env = JSON.parse(raw); } catch { throw new ApiError(400, 'INVALID_JSON', 'Body is not JSON'); }
    // A signed sender is trusted, but a malformed envelope (null, array, numeric eventId, object type, 5 kB id) must be a 400 the sender can see, not a TypeError / Prisma
    // validation error that answers 500 and is retried forever (poison message).
    if (!env || typeof env !== 'object' || Array.isArray(env)) throw new ApiError(400, 'INVALID_ENVELOPE', 'Body must be a JSON object');
    const eventId: string = env.eventId ?? h.eventIdHeader;
    if (typeof eventId !== 'string' || !eventId || eventId.length > 200 || typeof env.type !== 'string' || !env.type || env.type.length > 120) throw new ApiError(400, 'INVALID_ENVELOPE', 'eventId and type required (strings)');
    if (env.data !== undefined && env.data !== null && (typeof env.data !== 'object' || Array.isArray(env.data))) throw new ApiError(400, 'INVALID_ENVELOPE', 'data must be an object');
    if (env.aggregateId !== undefined && env.aggregateId !== null && (typeof env.aggregateId !== 'string' || env.aggregateId.length > 200)) throw new ApiError(400, 'INVALID_ENVELOPE', 'aggregateId must be a string');
    if (source === 'radiology' && !RADIOLOGY_SOURCE_EVENTS.has(env.type)) throw new ApiError(403, 'EVENT_NOT_PERMITTED', 'This source may only send radiology report events'); // a signed radiology product can never speak for the Clinic, Lab or Pharmacy
    if (source === 'dental' && !DENTAL_SOURCE_EVENTS.has(env.type)) throw new ApiError(403, 'EVENT_NOT_PERMITTED', 'This source may only send the vertical events');
    let receiptPayload: unknown = null; let identityValid = false;
    if (isPatientIdentityEvent(env.type)) { // contracts 1.21.0 patient identity events: validated against the contract (also in production), kept minimal, no business behaviour
      const p = patientIdentityReceiptPayload(env);
      if (!p.valid) this.log.warn(`event ${env.type} failed contract schema: ${p.errors?.join('; ')}`);
      receiptPayload = p.payload; identityValid = p.valid;
    } else if (!cfg().isProd) {
      const v = validateEvent(env.type, env); // schema drift is logged, never rejected (forward compatible)
      if (!v.valid) this.log.warn(`event ${env.type} failed contract schema: ${(v as any).errors?.slice(0, 2).join('; ')}`);
    }
    // dedupe on eventId (insert-or-ignore is the lock)
    const inserted = await this.prisma.webhookReceipt.createMany({ data: [{ eventId, source, type: env.type, aggregateId: env.aggregateId, payload: (receiptPayload ?? RecordsService.redactEnvelope(env)) as any }], skipDuplicates: true });
    if (!inserted.count) return { status: 'DUPLICATE' };
    if (cfg().inboundDlqEnabled) return this.receiveViaInbox(env, eventId, { registrationId, source, identityValid });
    try {
      const outcome = await this.route(env, { registrationId, source, identityValid });
      if (source === 'kiorly' && (outcome === 'APPLIED' || outcome === 'IGNORED')) await this.crossProduct?.onKiorlyEvent({ type: env.type, data: env.data }).catch(() => undefined); // GRW-P4-A: type and ids only; never fails the webhook
      await this.finishReceipt(eventId, outcome);
      return { status: outcome };
    } catch (e) {
      // allow Kiorly's retry to re-deliver: drop the receipt so the next attempt is processed
      await this.prisma.webhookReceipt.delete({ where: { eventId } }).catch(() => undefined);
      throw new ApiError(500, 'WEBHOOK_PROCESSING_FAILED', (e as Error).message);
    }
  }

  private async route(env: { type: string; aggregateId?: string; data?: Record<string, any> }, ctx: { registrationId: string | null; source?: string; identityValid?: boolean }): Promise<string> {
    const data = env.data ?? {};
    const type = env.type;
    if (BOOKING_EVENTS.has(type)) return this.booking.applyEvent({ type, aggregateId: env.aggregateId, data });
    if (type.toLowerCase().startsWith('telehealth.')) return this.booking.applyTelehealthEvent({ type, aggregateId: env.aggregateId, data }); // Clinic-owned P2P visit; unknown subtypes are ignored inside
    if (VERTICAL_EVENT_TYPES.has(type)) return this.verticalEvents ? this.verticalEvents.apply(type, data, { source: ctx.source ?? 'kiorly', registrationId: ctx.registrationId }) : 'IGNORED'; // wave 2 (contracts 1.59.0): receipts only, recorded either way
    switch (type) {
      case 'SLOTS_CHANGED': // aggregateId = clinicianId
        this.catalog.invalidateSlots(data.clinicianId ?? env.aggregateId);
        await this.waitlist.onSlotsChanged(data.clinicianId ?? env.aggregateId); // BK-12: fill freed capacity from the waitlist
        return 'APPLIED';
      case 'PROVIDER_PROFILE_UPDATED':
      case 'LISTING_STATUS_CHANGED': // reindex; PAUSED listings are hidden by the sync (status column)
        if (type === 'PROVIDER_PROFILE_UPDATED') await this.widgets.upsertFromProfile(data).catch((e: Error) => this.log.warn(`widget registration sync failed: ${e.message}`)); // GRW-P1-G: the Clinic allow-list (widgetOrigins) -> WidgetRegistration
        this.catalog.invalidateSlots(data.clinicianId);
        await this.catalog.syncOnce();
        await this.publicSite.onListingChanged([data.listingId, data.clinicianId, data.clinicId, env.aggregateId]).catch((e) => this.log.warn(`public site purge failed: ${(e as Error).message}`)); // GRW-P1-E: pages and sitemaps within 15 min
        this.seoTrigger?.request(type === 'PROVIDER_PROFILE_UPDATED' ? 'profile-updated' : 'listing-status'); // GRW-P3-F: re-run the quality gate (coalesced, non-throwing, no-op while growth.seo_automation is OFF)
        return 'APPLIED';
      case 'SAFETY_ALERT_RAISED': return this.safety.onAlertRaised(data, (env as any).eventId); // KXMOP12 (60 s SLO)
      case 'CARE_PLAN_CONFIRMED': return this.carePlans.onConfirmed(data);
      case 'CARE_PLAN_ENDED': return this.carePlans.onEnded(data);
      case 'CARE_PLAN_SUGGESTED': return 'IGNORED'; // contracts 1.13.0: a prompt only; the cross-product consumer (after this route) offers the patient's own home-visit card, nothing else changes
      case 'ReferralIssued': case 'MedicationOrderShared': return 'IGNORED'; // Kiorly-to-Kiorly via patient consent; Kiorly marketplace does not relay these yet
      case 'REVIEW_INVITATION_ELIGIBLE': return this.trust.onInvitationEligible(data);
      case 'REVIEW_REPLY_POSTED': return this.trust.onReply(data);
      case 'VISIT_SUMMARY_SHARED':
      case 'PRESCRIPTION_SHARED':
      case 'RECORD_SHARE_REVOKED': { // KX-11 record shares: consent-based, signed, content never logged
        const o = await this.records.onKiorlyEvent({ type, aggregateId: env.aggregateId, eventId: (env as any).eventId, data });
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'PrescriptionIssued': { // eRx relay: forwarded to the pharmacy this prescription is bound to (an explicit choice); with none bound it is recorded and parked, never broadcast
        const r = await this.rxRelay.onClinicEvent(env);
        return r.status === 'ROUTED' ? 'APPLIED' : 'IGNORED';
      }
      case 'PrescriptionCancelled': // contracts 1.16.0 (eRx P2-4): the issuing Clinic withdrew the prescription; the vault copy is marked and every token dies. Always applies.
      case 'PrescriptionSuperseded': {
        const o = await this.records.onRxLifecycle(type, data);
        await this.rxRelay.onClinicEvent(env); // eRx relay: the same fact, forwarded to the bound pharmacy (vault effect and relay are independent; either is idempotent on the event id)
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'ResultReviewed': case 'RecallInstructionIssued': { // Depth Master 06.07 / 06.08 (contracts 1.87.0): the Clinic (or Lab) tells the continuity queue; while kiorly.continuity is OFF the event is acknowledged and ignored
        if (ctx.source !== 'kiorly' && ctx.source !== 'lab') return 'IGNORED';
        if (type === 'RecallInstructionIssued' && ctx.source !== 'kiorly') return 'IGNORED'; // only the Clinic gives a recall approval
        try { return await (type === 'ResultReviewed' ? this.handoff?.onResultReviewed(env as any) : this.recall?.onRecallInstruction(env as any)) ?? 'IGNORED'; }
        catch (e) { if ((e as { code?: string })?.code === 'FEATURE_DISABLED') return 'IGNORED'; throw e; }
      }
      case 'PrescriptionClarificationRequested': // Depth Master 06.06: only a signed PHARMACY may ask; relayed to the issuing Clinic (ERX_CLARIFICATION_RELAY, default OFF)
        if (ctx.source !== 'pharmacy' || !this.rxClarify) return 'IGNORED';
        return this.rxClarify.onPharmacyRequest(env as { eventId?: unknown; data?: unknown }, ctx.registrationId);
      case 'PrescriptionClarificationAnswered': { // Depth Master 06.06: only the signed Clinic may answer; forwarded to the bound pharmacy through the normal relay path
        if (ctx.source !== 'kiorly' || !clarificationRelayEnabled()) return 'IGNORED';
        const r = await this.rxRelay.onClinicEvent(env);
        return r.status === 'ROUTED' ? 'APPLIED' : 'IGNORED';
      }
      case 'LabOrderPlaced': { // KNLAB01: Kiorly Nurse (edition of Kiorly Clinic) hands a collected sample to a lab; Kiorly marketplace relays it (Clinic-edition hand-offs are acknowledged and ignored)
        const o = await this.nurseLab.onOrderPlaced({ ...(data as any), orderId: data.orderId ?? (env as any).aggregateId });
        return o === 'APPLIED' || o === 'REFUSED' ? 'APPLIED' : 'IGNORED';
      }
      case 'LabResultReleased': {
        const nurse = await this.nurseLab.onResultReleased({ orderId: data.orderId, reportId: data.reportId, reportVersion: data.reportVersion, signedAt: data.signedAt, secureLink: data.secureLink }, ctx);
        const o = await this.lab.onResultReleased({ patientRef: data.patientRef, reportId: data.reportId, orderId: data.orderId, labId: data.labId, reportVersion: data.reportVersion, signedAt: data.signedAt, secureLink: data.secureLink, channels: data.channels }, ctx); // vault link for a linked Kiorly patient (consented channel only)
        await this.lab.forwardToClinic(type, data, (env as any).eventId); // contracts 1.18.0: a Clinic-issued order's doctor hears about it (the Kiorly subject never travels)
        if (nurse === 'APPLIED') return 'APPLIED';
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'LabStructuredResultsShared': { // contracts 1.17.0: the only lab event with values; stored encrypted in the vault under consent and the wallet flag (ADR-076)
        // G-P1-07: with kiorex.lab_identity_events ON, a merged Lab id resolves to its survivor and a result never reaches an account other than the order's (held instead)
        const o = await this.labIdentity.onStructuredResults({ ...data, orderId: data.orderId ?? (env as any).aggregateId }, ctx.registrationId ?? null);
        if (o === 'APPLIED' && data.performingLab?.labId && data.orderId) await this.lab.notePerformingLab(String(data.orderId), String(data.performingLab.labId));
        await this.lab.forwardToClinic(type, data, (env as any).eventId);
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'LabReportRevoked': { // contracts 1.17.0: withdraw every vault copy of that report version (always applies; no values or free text travel)
        const o = await this.wallet.onReportRevoked(data);
        await this.lab.forwardToClinic(type, data, (env as any).eventId); // the doctor's copy is withdrawn too
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'LabReportCorrected': { // G-P0-01 / G-XP-02: a corrected version (new report id, higher version) of an order: older wallet copies stop being current; the ordering Clinic hears it (ids and version only)
        const o = await this.wallet.onReportCorrected(data);
        const f = await this.lab.forwardToClinic(type, data, (env as any).eventId);
        return o === 'APPLIED' || f === 'APPLIED' ? 'APPLIED' : 'IGNORED';
      }
      case 'LabOrderStatusChanged': {
        const nurse = await this.nurseLab.onStatusChanged({ orderId: data.orderId, sourceRef: data.sourceRef, nextStatus: data.nextStatus }, ctx);
        if (nurse !== 'UNKNOWN_ORDER') return nurse; // a Nurse hand-off: never also a Kiorly booking
        const o = await this.lab.onStatusChanged({ orderId: data.orderId, sourceRef: data.sourceRef, nextStatus: data.nextStatus }, ctx);
        await this.lab.forwardToClinic(type, data, (env as any).eventId); // sourceRef becomes the Clinic's order id on the way
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNKNOWN_ORDER' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'LabCriticalEscalated': { // contracts 1.17.0: a critical result passed its acknowledgement deadline; the ordering doctor is told through the Clinic (ids and level only, never values)
        const o = await this.lab.forwardToClinic(type, data, (env as any).eventId);
        return o === 'APPLIED' ? 'APPLIED' : 'IGNORED';
      }
      case 'LabCriticalAcknowledged': { // contracts 1.18.0: the doctor acknowledged in the Clinic; the lab that raised the alert is told so it stops escalating
        const o = await this.lab.relayCriticalAck(env as any);
        return o === 'APPLIED' ? 'APPLIED' : 'IGNORED';
      }
      case 'RadiologyReferralIssued': case 'RadiologyReferralCancelled': case 'RadiologyReferralSuperseded': { // contracts 1.19.0: a Clinic-issued electronic radiology referral, kept for its LINKED patient
        const o = await this.imaging.onReferralEvent(type, env as any);
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'RadiologyReportReleased': { // contracts 1.19.0: ids and sealed hash only. Only from the signed `radiology` source (a Clinic-signed forgery is not routed)
        if (ctx.source !== 'radiology') return 'IGNORED';
        const o = await this.imaging.onReportReleased(env as any, ctx.registrationId);
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNKNOWN_BOOKING' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'RadiologyCriticalFindingEscalated': // contracts 1.19.0: audit fact only; the escalation chain lives in the radiology product
        if (ctx.source !== 'radiology') return 'IGNORED';
        return (await this.imaging.onCriticalEscalated(env as any, ctx.registrationId)) === 'APPLIED' ? 'APPLIED' : 'IGNORED';
      case 'LabOrderIssued': case 'LabOrderCancelled': case 'LabOrderSuperseded': { // contracts 1.17.0: a Clinic-issued electronic order, kept for its LINKED patient and handed to the lab the patient picks
        const o = await this.lab.onClinicOrderEvent(type, env as any);
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'OrderReady':
      case 'OrderOutForDelivery': // 1.8.0, additive: READY -> OUT_FOR_DELIVERY (DELIVERY orders)
      case 'DispenseCompleted':
      case 'OrderRejected': { // Kiorly Pharmacy (kiorly-contracts v2-draft); pharmacist sign-off enforced in the module
        const o = await this.pharmacy.onPartnerEvent(type, data, ctx);
        return o === 'APPLIED' ? 'APPLIED' : o === 'UNKNOWN_ORDER' ? 'UNKNOWN_BOOKING' : 'IGNORED';
      }
      case 'COMMISSION_CHARGE_STATUS_CHANGED': // COM-1 (additive): confirmation, dispute and waiver of a charge; mirrored into the commission claim ledger only
        return (await this.commissionClaims.applyEvent(type, data, { tenantId: (env as any).tenantId, occurredAt: (env as any).occurredAt })) === 'IGNORED' ? 'IGNORED' : 'APPLIED';
      case 'COMMISSION_CHARGE_CREATED':
      case 'COMMISSION_CHARGE_REVERSED': // reporting only: Kiorly decides attendance/commission (KX-09 §06)
        await this.prisma.auditLog.create({ data: { actor: 'kiorly', action: `finance.${type.toLowerCase()}`, resource: 'Appointment', resourceId: env.aggregateId, metadata: data as any } });
        await this.commissionClaims.applyEvent(type, data, { tenantId: (env as any).tenantId, occurredAt: (env as any).occurredAt }).catch((e) => this.log.warn(`commission claim not recorded: ${(e as Error).message}`)); // COM-1
        await this.revenue.recordFromEvent(type, data, (env as any).occurredAt); // GRW-P1-J: Kiorly revenue facts (charges only, never booking value)
        return 'APPLIED';
      case 'ReferralLinkCreated': // link registry (contracts 1.11.0): code -> organisation mapping from the Clinic, known before the first signed token
        return (await this.linkRegistry.registerFromEvent({ ...data, orgRef: data.orgRef ?? data.tenantId ?? (env as any).tenantId })) === 'IGNORED' ? 'IGNORED' : 'APPLIED';
      case 'ReferralLinkRevoked': // link registry: a revoked code stops deciding PROVIDER_LED for new bookings (removal only; written decisions are append-only)
        return (await this.linkRegistry.revokeFromEvent({ ...data, orgRef: data.orgRef ?? data.tenantId ?? (env as any).tenantId })) === 'IGNORED' ? 'IGNORED' : 'APPLIED';
      case 'ProviderVerificationUpdateRequested': // GRW-P2-C: a provider asks ops to update a verified field; queued for ops, the value stays in the Clinic
        return this.verificationUpdates.onRequested(data);
      case 'PROVIDER_PROMOTION_UPDATED': { // GRW-P2-S: the Clinic's promotion changed; Kiorly keeps the public projection and opens the review when it reaches IN_REVIEW
        const o = await this.promotionProjection.applyUpdated({ ...data, orgRef: data.orgRef ?? (env as any).tenantId });
        if (o === 'APPLIED' && data.status === 'IN_REVIEW') await this.promotionReviews.openReviews(String(data.promotionId), Number(data.version)).catch(() => undefined);
        return o;
      }
      case 'SponsoredDiscountReserved': case 'SponsoredDiscountDebited': case 'SponsoredDiscountReleased': case 'SponsoredDiscountReversed': // GRW-P2-S: the booking line follows the Clinic's budget ledger
        return this.sponsoredDiscounts.applyClinicEvent(type, data);
      case 'CorporateLeadReferred': // GRW-P4-C: a provider referred a company; stored as an enterprise lead (company data only, no reward, works with growth.corporate OFF)
        return this.corporateLeads.ingestFromClinic({ ...data, orgRef: data.orgRef ?? (env as any).tenantId });
      // G-P1-07 (contracts 1.21.0): only an event that matched its contract is acted on (an off-contract one is acknowledged, its data never stored or used).
      case 'PatientIdentityMerged': // link awareness: the merged patient's Kiorly links follow the survivor (never across two Kiorly accounts)
        if (!ctx.identityValid) return 'IGNORED';
        return ctx.source === 'lab' ? this.labIdentity.onMerged(env as any, ctx.registrationId ?? null) : this.identityLinks.onMerged(env as any); // a Lab merge: recorded for survivor resolution (G-P1-07, flag OFF)
      case 'PatientConsentRevoked': case 'PatientConsentGranted': { // consent awareness: MARKETPLACE_SHARING switches every relay of the link off and on
        if (!ctx.identityValid) return 'IGNORED';
        const link = await this.identityLinks.onConsent(type, env as any);
        if (type === 'PatientConsentGranted') return link; // a grant re-opens the link only; nothing purged comes back (the Clinic shares again)
        // G-P0-02: a withdrawal also stops what the consent covered on Kiorly: viewer tokens (MARKETPLACE_SHARING), the scope's vault copies (RECORD_SHARE_<scope>),
        // live radiology referrals (RECORD_SHARE_RADIOLOGY_REFERRALS). DATA_PROCESSING, AI_PROCESSING and MESSAGING_<purpose> govern the Clinic's own processing and
        // sending (the Clinic checks them before it asks the hub to send): no Kiorly state depends on them, so they are acknowledged only.
        const purpose = String(data.purposeCode ?? ''); const clinics = await this.identityLinks.clinicsOfTenant((env as any).tenantId ?? data.tenantId);
        const more = purpose === 'RECORD_SHARE_RADIOLOGY_REFERRALS' ? await this.imaging.onClinicConsentRevoked(String(data.patientId ?? ''), clinics, String(data.consentId ?? ''))
          : purpose === 'MARKETPLACE_SHARING' || purpose.startsWith('RECORD_SHARE_') ? await this.records.onClinicConsentRevoked(String(data.patientId ?? ''), purpose, clinics) : 'IGNORED';
        return link === 'APPLIED' || more === 'APPLIED' ? 'APPLIED' : more;
      }
      // The other 11 identity events are ACK_ONLY, each for the reason in KIOREX_IDENTITY_DISPOSITION (patient-identity-events.ts, ADR-102): they fall to the default below,
      // acknowledged and stored minimal by patientIdentityReceiptPayload. The Passport keeps its own consented registration; Kiorly never mirrors Clinic identity details.
      case 'CommunicationRequested': { // ADR-101 step 6: a product's outbox asks the hub to send; only a contract-valid event from a signed product source is acted on
        const v = validateEvent(type, env);
        if (!v.valid) { this.log.warn(`CommunicationRequested failed contract schema: ${((v as { errors?: string[] }).errors ?? []).slice(0, 2).join('; ')}`); return 'IGNORED'; }
        const product = ({ kiorly: 'kiorly-clinic', pharmacy: 'kiorly-pharmacy', lab: 'kiorly-lab', radiology: 'kiorly-radiology' } as Record<string, string>)[ctx.source ?? 'kiorly'];
        return product ? this.comms.requestFromEvent(product, data) : 'IGNORED';
      }
      case 'WAITLIST_OFFER': // G-P0-03: a Clinic FS-03 offer for a Kiorly-sourced entry (KIORLY_WAITLIST_OFFERS_INBOUND, default off = acknowledged and ignored)
      case 'WAITLIST_OFFER_CREATED': // GRW-GC-2: same payload as WAITLIST_OFFER; deduped on the Clinic offerId, so whichever arrives first creates the offer and notifies once
        return this.waitlist.onClinicOffer(env as any);
      case 'WAITLIST_OFFER_EXPIRED': // the offer lapsed or was withdrawn: the open offer is closed and the patient keeps waiting
        return this.waitlist.onClinicOfferExpired(env as any);
      default:
        return 'IGNORED'; // unknown / v2 events: acknowledge for forward compatibility
    }
  }
}
