import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { validateEvent } from '@kiorly/contracts';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError } from '@kiorly/platform/common/errors';
import { verifyWebhook } from '@kiorly/platform/common/hmac';
import { CROSS_PRODUCT_EVENTS, type CrossProductEventPort } from '@kiorly/platform/common/ports/cross-product-events.port';
import { WebhookRouteRegistry, type WebhookRouteCtx, type WebhookRouteEnvelope } from '@kiorly/platform/common/ports/webhook-routes';
import { redactWebhookEnvelope } from '@kiorly/platform/common/webhook-redaction';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Q-139 group 3 (default OFF behind `SEPARATION_WEBHOOK_RECEIVER_OWNER_INBOX`): Marketplace-owned public signed receiver.
 *
 * The platform `WebhooksService` (vendored, unchanged) writes three PLATFORM tables on the Marketplace business process: `WebhookReceipt` (dedupe + receipt),
 * `InboundEventInbox` (the DLQ store, only with KX_INBOUND_DLQ_ENABLED=true) and `AuditLog` (dead-letter audit). Those tables are not in the Marketplace database,
 * so a signed delivery answers 500 on the owned-only probe (group 3: webhook-kiorly-commission-charge / -referral-link / -review-invitation).
 *
 * This receiver keeps the same public contract (HMAC gate, envelope validation, contract-schema warn, patient-identity redaction, `WebhookRouteRegistry` dispatch,
 * `{status}` answer, retry semantics) but deduplicates and records the delivery in `InboxEvent` — the replicated-kernel inbox table every database has — so the
 * receiver writes NO PLATFORM table. Routing stays LOCAL: the zone handlers (growth/trust/commissions/records/...) run on the Marketplace process as before.
 *
 * Not moved by this slice (documented honestly in the PR):
 *  - the DLQ path (`KX_INBOUND_DLQ_ENABLED=true`, store `InboundEventInbox` PLATFORM, replay audit in `AuditLog`): the flag combination is refused at module
 *    registration (fail closed), so this receiver never silently splits dead letters;
 *  - the zone handlers' own audit writes: `AUDIT_OUTBOX_MODE=outbox` (P12-19 PR C) turns them into the local replicated-kernel `OutboxEvent` (existing switch);
 *  - group 9 (ops queue-board read): needs a backend-components owner op, untouched here.
 */
export const OWNER_INBOX_RECEIVER_CONSUMER = 'marketplace.webhooks.owner-inbox';
/** Sentinel stored in InboxEvent.sourceDb: the row was written by the Marketplace-owned receiver (not replayed from a source outbox). */
export const OWNER_INBOX_RECEIVER_SOURCE_DB = 'MARKETPLACE';

/**
 * Patient identity events from the Clinic (contracts 1.21.0): kept minimal in the receipt, and an envelope that fails its contract keeps ids only.
 * Mirrors `@kiorly/platform/webhooks/patient-identity-events` verbatim; that helper has no `*-public` façade yet, and the module-boundary lint
 * forbids importing the platform webhooks internals from a Marketplace module. Follow-up (backend-components): expose a public webhooks façade and
 * import it here instead of this local copy.
 */
export const PATIENT_IDENTITY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'PatientRegistrationStarted', 'PatientRegistrationCompleted', 'PatientRegistrationFailed',
  'PatientIdentityCreated', 'PatientIdentityVerified', 'PatientIdentityMatched', 'PatientIdentityConflictDetected', 'PatientIdentityMerged',
  'PatientProfileUpdated', 'PatientRecordLinked', 'PatientConsentGranted', 'PatientConsentRevoked', 'PatientRelationshipCreated', 'PatientMigrationCompleted',
]);
const isPatientIdentityEvent = (type: unknown): boolean => typeof type === 'string' && PATIENT_IDENTITY_EVENT_TYPES.has(type);
function patientIdentityReceiptPayload(env: { type: string; [k: string]: unknown }): { valid: boolean; payload: unknown; errors?: string[] } {
  const v = validateEvent(env.type, env);
  if (v.valid) return { valid: true, payload: env };
  return { valid: false, errors: ((v as { errors?: string[] }).errors ?? []).slice(0, 2), payload: { eventId: env.eventId, type: env.type, aggregateType: env.aggregateType, data: '[REDACTED: failed contract validation]' } };
}

export type OwnerInboxReceiverSource = 'kiorly' | 'pharmacy' | 'lab' | 'radiology' | 'dental';
export interface OwnerInboxReceiverHeaders { signature?: string; timestamp?: string; eventIdHeader?: string; clientKey?: string }

/** The only Prisma surface this receiver is allowed to touch: the replicated-kernel `inboxEvent` delegate. */
export interface OwnerInboxPrisma {
  inboxEvent: {
    createMany(args: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }): Promise<{ count: number }>;
    update(args: { where: { consumer_eventId: { consumer: string; eventId: string } }; data: Record<string, unknown> }): Promise<unknown>;
    deleteMany(args: { where: { consumer: string; eventId: string } }): Promise<{ count: number }>;
  };
}

@Injectable()
export class OwnerInboxWebhookReceiver {
  private readonly log = new Logger('webhooks-owner');
  // Explicit injection tokens (review B3): `OwnerInboxPrisma` is an interface and `Pick<PartnerRegistry, ...>` is a type alias, so
  // emitDecoratorMetadata records both as `Object`; without @Inject the flag-ON Nest module cannot resolve them. The parameter types
  // stay structural so unit tests can pass a Prisma proxy / a webhookAuth stub, while real Nest DI binds the concrete classes.
  constructor(
    @Inject(PrismaService) private readonly prisma: OwnerInboxPrisma,
    @Inject(PartnerRegistry) private readonly partners: Pick<PartnerRegistry, 'webhookAuth'>,
    private readonly registry: WebhookRouteRegistry,
    @Optional() @Inject(CROSS_PRODUCT_EVENTS) private readonly crossProduct?: CrossProductEventPort,
  ) {}

  /** Same shape as the platform receiver (`WebhooksService.logRouteFailure`): class, numeric status, code only — never the body or envelope. */
  private logRouteFailure(type: string, eventId: string, e: unknown) {
    const x = e as { name?: string; status?: number; code?: string; getStatus?: () => number };
    this.log.warn(`route ${type} (event ${eventId}) failed: ${x?.name ?? typeof e}${typeof x?.getStatus === 'function' ? ` status=${x.getStatus()}` : x?.status !== undefined ? ` status=${x.status}` : ''}${typeof x?.code === 'string' ? ` code=${x.code}` : ''}`);
  }

  private async finishInbox(eventId: string) {
    await this.prisma.inboxEvent.update({
      where: { consumer_eventId: { consumer: OWNER_INBOX_RECEIVER_CONSUMER, eventId } },
      data: { status: 'PROCESSED', processedAt: new Date() },
    });
  }

  /** Same signature scheme and source selection as `WebhooksService.receive(raw, h, source)`. */
  async receive(raw: string, h: OwnerInboxReceiverHeaders, source: OwnerInboxReceiverSource = 'kiorly') {
    const auth = source === 'kiorly'
      ? { secret: cfg().kiorlyWebhookSecret, registrationId: null as string | null }
      : await this.partners.webhookAuth(source === 'pharmacy' ? 'PHARMACY' : source === 'radiology' ? 'RADIOLOGY' : source === 'dental' ? 'DENTAL' : 'LAB', h.clientKey);
    const secret = auth?.secret;
    const registrationId = auth?.registrationId ?? null;
    if (!secret || !verifyWebhook(secret, h.signature, raw, h.timestamp)) throw new ApiError(401, 'INVALID_SIGNATURE', 'Webhook signature rejected');
    let env: any;
    try { env = JSON.parse(raw); } catch { throw new ApiError(400, 'INVALID_JSON', 'Body is not JSON'); }
    // A signed sender is trusted, but a malformed envelope (null, array, numeric eventId, object type, 5 kB id) must be a 400, not a TypeError / Prisma validation error.
    if (!env || typeof env !== 'object' || Array.isArray(env)) throw new ApiError(400, 'INVALID_ENVELOPE', 'Body must be a JSON object');
    const eventId: string = env.eventId ?? h.eventIdHeader;
    if (typeof eventId !== 'string' || !eventId || eventId.length > 200 || typeof env.type !== 'string' || !env.type || env.type.length > 120) throw new ApiError(400, 'INVALID_ENVELOPE', 'eventId and type required (strings)');
    if (env.data !== undefined && env.data !== null && (typeof env.data !== 'object' || Array.isArray(env.data))) throw new ApiError(400, 'INVALID_ENVELOPE', 'data must be an object');
    if (env.aggregateId !== undefined && env.aggregateId !== null && (typeof env.aggregateId !== 'string' || env.aggregateId.length > 200)) throw new ApiError(400, 'INVALID_ENVELOPE', 'aggregateId must be a string');
    if (source === 'radiology' && !this.registry.sourcePermits(source, env.type)) throw new ApiError(403, 'EVENT_NOT_PERMITTED', 'This source may only send radiology report events');
    if (source === 'dental' && !this.registry.sourcePermits(source, env.type)) throw new ApiError(403, 'EVENT_NOT_PERMITTED', 'This source may only send the vertical events');
    let receiptPayload: unknown = null;
    let identityValid = false;
    if (isPatientIdentityEvent(env.type)) {
      const p = patientIdentityReceiptPayload(env);
      if (!p.valid) this.log.warn(`event ${env.type} failed contract schema: ${p.errors?.join('; ')}`);
      receiptPayload = p.payload;
      identityValid = p.valid;
    } else if (!cfg().isProd) {
      const v = validateEvent(env.type, env); // schema drift is logged, never rejected (forward compatible)
      if (!v.valid) this.log.warn(`event ${env.type} failed contract schema: ${(v as any).errors?.slice(0, 2).join('; ')}`);
    }
    // Dedupe on (consumer, eventId) through the replicated-kernel InboxEvent unique key: insert-or-ignore is the lock.
    const inserted = await this.prisma.inboxEvent.createMany({
      data: [{
        consumer: OWNER_INBOX_RECEIVER_CONSUMER,
        eventId,
        sourceDb: OWNER_INBOX_RECEIVER_SOURCE_DB,
        type: env.type,
        payload: { source, registrationId, identityValid, env: receiptPayload ?? redactWebhookEnvelope(env) } as any,
        status: 'RECEIVED',
      }],
      skipDuplicates: true,
    });
    if (!inserted.count) return { status: 'DUPLICATE' };
    const ctx: WebhookRouteCtx = { registrationId, source, identityValid };
    try {
      const outcome = await this.registry.route(env as WebhookRouteEnvelope, ctx);
      if (source === 'kiorly' && (outcome === 'APPLIED' || outcome === 'IGNORED')) await this.crossProduct?.onKiorlyEvent({ type: env.type, data: env.data }).catch(() => undefined);
      await this.finishInbox(eventId);
      return { status: outcome };
    } catch (e) {
      // allow the sender's retry to re-deliver: drop the inbox row so the next attempt is processed (same rule as the platform receiver)
      this.logRouteFailure(env.type, eventId, e);
      await this.prisma.inboxEvent.deleteMany({ where: { consumer: OWNER_INBOX_RECEIVER_CONSUMER, eventId } }).catch(() => undefined);
      throw new ApiError(500, 'WEBHOOK_PROCESSING_FAILED', (e as Error).message);
    }
  }
}
