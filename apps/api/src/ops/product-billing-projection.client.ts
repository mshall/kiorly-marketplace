/**
 * FINAL-022 / FINAL-017 — signed product billing-projection client (Clinic / Pharmacy / Lab).
 *
 * Follow-up after OPS-03 (#220) + FIN-01 (#215). Does **not** invent zeros or dates:
 * when base URLs / credentials are unset, returns null so renewals keep UNAVAILABLE.
 * Products expose `GET /marketplace/v1/billing-subscriptions?market=…` (FINAL-017).
 */

import type { BillingSubscriptionProjection, BillingVertical } from './billing-read-contracts';

export type ProductBillingKind = 'clinic' | 'pharmacy' | 'lab';

const VERTICAL_OF: Record<ProductBillingKind, BillingVertical> = {
  clinic: 'CLINIC',
  pharmacy: 'PHARMACY',
  lab: 'LAB',
};

export function productBillingEnvKeys(kind: ProductBillingKind): {
  baseUrl: string;
  clientKey: string;
  clientSecret: string;
} {
  const prefix =
    kind === 'clinic'
      ? 'KX_CLINIC_BILLING'
      : kind === 'pharmacy'
        ? 'KX_PHARMACY_BILLING'
        : 'KX_LAB_BILLING';
  return {
    baseUrl: `${prefix}_BASE_URL`,
    clientKey: `${prefix}_CLIENT_KEY`,
    clientSecret: `${prefix}_CLIENT_SECRET`,
  };
}

export function readProductBillingCredential(
  kind: ProductBillingKind,
  env: NodeJS.ProcessEnv = process.env,
): { baseUrl: string; clientKey: string; clientSecret: string } | null {
  const keys = productBillingEnvKeys(kind);
  const baseUrl = (env[keys.baseUrl] ?? '').trim().replace(/\/$/, '');
  const clientKey = (env[keys.clientKey] ?? '').trim();
  const clientSecret = (env[keys.clientSecret] ?? '').trim();
  if (!baseUrl || clientKey.length < 8 || clientSecret.length < 24) return null;
  return { baseUrl, clientKey, clientSecret };
}

/** Pick the first subscription row for a canonical org from a product snapshot JSON. */
export function pickOrgSubscriptionProjection(
  snapshot: unknown,
  canonicalOrgId: string,
  verticalHint?: BillingVertical,
): BillingSubscriptionProjection | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const subs = (snapshot as { subscriptions?: unknown }).subscriptions;
  if (!Array.isArray(subs)) return null;
  const want = canonicalOrgId.trim();
  for (const row of subs) {
    if (!row || typeof row !== 'object') continue;
    const r = row as BillingSubscriptionProjection;
    if (r.schema !== 'kiorly.billing-subscription-projection.v1') continue;
    if (r.canonicalOrgId !== want && (r as { subscriptionId?: string }).subscriptionId !== want) continue;
    if (verticalHint && r.vertical !== verticalHint && !(verticalHint === 'CLINIC' && r.vertical === 'NURSING')) {
      continue;
    }
    return r;
  }
  return null;
}

export function verticalForProductKind(kind: ProductBillingKind): BillingVertical {
  return VERTICAL_OF[kind];
}

/**
 * Documented ingress map for ops / NEEDS_HUMAN. Credentials stay env-only.
 */
export function productBillingIngressCatalogue(): Array<{
  kind: ProductBillingKind;
  vertical: BillingVertical;
  path: string;
  env: ReturnType<typeof productBillingEnvKeys>;
  status: 'BUILT_CLIENT_SCAFFOLD';
  limitation: string;
}> {
  return (['clinic', 'pharmacy', 'lab'] as const).map((kind) => ({
    kind,
    vertical: VERTICAL_OF[kind],
    path: '/marketplace/v1/billing-subscriptions',
    env: productBillingEnvKeys(kind),
    status: 'BUILT_CLIENT_SCAFFOLD',
    limitation:
      'HMAC fetch wiring lands with founder-provided product URLs/secrets. Until set, renewals keep FIN-01 UNAVAILABLE dates (never invent).',
  }));
}
