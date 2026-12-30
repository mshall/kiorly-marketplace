import { assertProductionSecrets } from '@kiorly/platform/common/security';

/**
 * Q-773 (C2, Q-372 R7): the BC production boot-guard names the Marketplace service owns and reads at runtime. Names only, never values.
 * Derived from code readers and the workspace per-service owner map (`allowedIn` and `marketplace.env.template`):
 * - FIELD_ENCRYPTION_KEY: `cfg().fieldKey` readers (passport-scale / passport-v2 / passport-v3 support and derived keys).
 * - KIORLY_CLIENT_SECRET: `cfg().kiorlyClientSecret` readers (`referral-identity.service.ts`, `feedback.service.ts`).
 * - KIORLY_WEBHOOK_SECRET: `cfg().kiorlyWebhookSecret` readers (`growth-secrets.ts`, `owner-inbox-receiver.ts`, `partner-auth.ts`).
 * - KIORLY_RECORD_SHARE_HMAC_SECRET: `cfg().recordShareSecret` readers (`records.service.ts`, `lab-orders.service.ts`).
 * - RX_VERIFY_HMAC_SECRET: `cfg().rxVerifySecret` in `records/rx.ts` plus `assertRxSecret` in `service-bootstrap.ts`.
 * - WHATSAPP_WEBHOOK_SECRET: `cfg().whatsappWebhookSecret` in `channels.controller.ts` (and messaging provider config).
 * Deliberately NOT owned here: `PSP_FAKE_WEBHOOK_SECRET` (owner `platform`, `allowedIn` = `["platform"]` only, 0 Marketplace readers, absent from marketplace.env.template).
 */
export const MARKETPLACE_OWNED_SECRETS: readonly string[] = Object.freeze([
  'FIELD_ENCRYPTION_KEY',
  'KIORLY_CLIENT_SECRET',
  'KIORLY_RECORD_SHARE_HMAC_SECRET',
  'KIORLY_WEBHOOK_SECRET',
  'RX_VERIFY_HMAC_SECRET',
  'WHATSAPP_WEBHOOK_SECRET',
]);

/** Boot secret check of the Marketplace service: BC `assertProductionSecrets` with this service's explicit `ownedSecrets` list. */
export function assertMarketplaceProductionSecrets(env: Record<string, string | undefined> = process.env): void {
  assertProductionSecrets(env, { ownedSecrets: MARKETPLACE_OWNED_SECRETS });
}
