import { randomBytes } from 'node:crypto';
import { assertProductionSecrets, insecureProductionSecrets, KIORLY_DEV_SECRET_DEFAULTS, PROFILE_SCOPED_SECRETS } from '@kiorly/platform/common/security';

/**
 * Q-773 (C2, Q-372 R7): the BC production boot-guard names the Marketplace service owns unconditionally. Names only, never values.
 * Derived from code readers and the workspace per-service owner map (`allowedIn` and `marketplace.env.template`):
 * - FIELD_ENCRYPTION_KEY: `cfg().fieldKey` readers (passport-scale / passport-v2 / passport-v3 support and derived keys).
 * - KIORLY_CLIENT_SECRET: `cfg().kiorlyClientSecret` readers (`referral-identity.service.ts`, `feedback.service.ts`).
 * - KIORLY_WEBHOOK_SECRET: `cfg().kiorlyWebhookSecret` readers (`growth-secrets.ts`, `owner-inbox-receiver.ts`, `partner-auth.ts`).
 * - KIORLY_RECORD_SHARE_HMAC_SECRET: `cfg().recordShareSecret` readers (`records.service.ts`, `lab-orders.service.ts`).
 * - RX_VERIFY_HMAC_SECRET: `cfg().rxVerifySecret` in `records/rx.ts` plus `assertRxSecret` in `service-bootstrap.ts`.
 * - WHATSAPP_WEBHOOK_SECRET: `cfg().whatsappWebhookSecret` in `channels.controller.ts` (and messaging provider config).
 * PSP_FAKE_WEBHOOK_SECRET is NOT in this unconditional list because `marketplace.env.template` and owner-map `allowedIn` assign it to
 * `platform` only (Pay owner), so real-payment deployments do not receive it. However Marketplace mounts `PayModule` (`app.module.ts`)
 * and BC `FakePspAdapter` reads `cfg().pspFakeSecret` on non-real payment modes — so `assertMarketplaceProductionSecrets` below keeps the
 * legacy `PROFILE_SCOPED_SECRETS` conditional requirement for that mode, and in real payment mode refuses explicit published/placeholder values or fills a random per-process value when unset so `FakePspAdapter` on SIMULATED accounts cannot be satisfied by the published default (Q-773 review B1 fixes). Secret values are never logged.
 */
export const MARKETPLACE_OWNED_SECRETS: readonly string[] = Object.freeze([
  'FIELD_ENCRYPTION_KEY',
  'KIORLY_CLIENT_SECRET',
  'KIORLY_RECORD_SHARE_HMAC_SECRET',
  'KIORLY_WEBHOOK_SECRET',
  'RX_VERIFY_HMAC_SECRET',
  'WHATSAPP_WEBHOOK_SECRET',
]);

/** Boot secret check of the Marketplace service: scoped `ownedSecrets` plus legacy conditional fake-PSP secret check for non-real payment modes. */
export function assertMarketplaceProductionSecrets(env: Record<string, string | undefined> = process.env): void {
  assertProductionSecrets(env, { ownedSecrets: MARKETPLACE_OWNED_SECRETS });
  if (env.NODE_ENV !== 'production') return;
  if (PROFILE_SCOPED_SECRETS.PSP_FAKE_WEBHOOK_SECRET(env)) {
    const bad = insecureProductionSecrets(env, { PSP_FAKE_WEBHOOK_SECRET: KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET });
    if (bad.length) throw new Error('Refusing to start outside local development with missing or published dev secrets: PSP_FAKE_WEBHOOK_SECRET (set a real value for non-real payment mode)');
    return;
  }
  // Real payment mode: BC FakePspAdapter is still selected for SIMULATED accounts and reads cfg().pspFakeSecret (lazy).
  // Refuse an explicitly supplied published/placeholder value; if unset/blank, give it a random per-process value before the module graph and HTTP server start.
  if (env.PSP_FAKE_WEBHOOK_SECRET?.trim()) {
    const bad = insecureProductionSecrets(env, { PSP_FAKE_WEBHOOK_SECRET: KIORLY_DEV_SECRET_DEFAULTS.PSP_FAKE_WEBHOOK_SECRET });
    if (bad.length) throw new Error('Refusing to start outside local development with missing or published dev secrets: PSP_FAKE_WEBHOOK_SECRET (use a real value or leave it unset in real payment mode)');
  } else {
    env.PSP_FAKE_WEBHOOK_SECRET = randomBytes(32).toString('hex');
  }
}
