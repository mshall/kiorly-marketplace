import { DynamicModule, Module } from '@nestjs/common';
import { OWNER_INBOX_RECEIVER_CONSUMER, OwnerInboxWebhookReceiver } from './owner-inbox-receiver';
import { OwnerInboxWebhookController } from './owner-inbox-webhook.controller';

export { OWNER_INBOX_RECEIVER_CONSUMER, OwnerInboxWebhookReceiver } from './owner-inbox-receiver';
export type { OwnerInboxPrisma, OwnerInboxReceiverHeaders, OwnerInboxReceiverSource } from './owner-inbox-receiver';

/**
 * Q-139 group 3 switch (default OFF): when explicitly `true` the Marketplace mounts its own public signed receiver
 * (`OwnerInboxWebhookController` + `OwnerInboxWebhookReceiver`) before the platform `WebhooksController`, persisting dedupe/receipt
 * state in the replicated-kernel `InboxEvent` table instead of the PLATFORM `WebhookReceipt` / `InboundEventInbox` / `AuditLog` tables.
 * Unset, false or any other value: the module is not added to AppModule at all and composition is byte-identical to main.
 */
export const OWNER_INBOX_RECEIVER_FLAG = 'SEPARATION_WEBHOOK_RECEIVER_OWNER_INBOX';
/** The platform DLQ store (`InboundEventInbox`, PLATFORM) is not moved by this slice; combining the two flags is refused at registration. */
export const OWNER_INBOX_DLQ_FLAG = 'KX_INBOUND_DLQ_ENABLED';

export const ownerInboxReceiverEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  String(env[OWNER_INBOX_RECEIVER_FLAG] ?? '').trim().toLowerCase() === 'true';

const dlqEnabled = (env: Record<string, string | undefined>): boolean =>
  String(env[OWNER_INBOX_DLQ_FLAG] ?? '').trim().toLowerCase() === 'true';

/** Fail-closed refusal message, or null when the flag combination is acceptable. Pure, so a unit test can pin it without booting Nest. */
export const ownerInboxReceiverRefusal = (env: Record<string, string | undefined> = process.env): string | null =>
  ownerInboxReceiverEnabled(env) && dlqEnabled(env)
    ? `${OWNER_INBOX_RECEIVER_FLAG}=true is refused while ${OWNER_INBOX_DLQ_FLAG}=true: the DLQ store InboundEventInbox is a PLATFORM table and is not moved by the owner-inbox receiver`
    : null;

@Module({})
export class WebhooksOwnerModule {
  /** Flag OFF -> no controller, no provider: the platform WebhooksModule keeps all 5 public receivers unchanged. Flag ON + DLQ ON -> throw at registration (fail closed). */
  static register(env: Record<string, string | undefined> = process.env): DynamicModule {
    const refusal = ownerInboxReceiverRefusal(env);
    if (refusal) throw new Error(refusal);
    const enabled = ownerInboxReceiverEnabled(env);
    return {
      module: WebhooksOwnerModule,
      controllers: enabled ? [OwnerInboxWebhookController] : [],
      providers: enabled ? [OwnerInboxWebhookReceiver] : [],
    };
  }
}

/**
 * The single AppModule hook: `[]` while the flag is OFF (zero graph change), otherwise the module registering the owner-inbox receiver.
 * Spread as the FIRST import so its controller's routes are registered before the platform `WebhooksController` when the flag is on.
 */
export const webhooksOwnerInboxImports = (env: Record<string, string | undefined> = process.env): DynamicModule[] => {
  const refusal = ownerInboxReceiverRefusal(env);
  if (refusal) throw new Error(refusal);
  return ownerInboxReceiverEnabled(env) ? [WebhooksOwnerModule.register(env)] : [];
};
