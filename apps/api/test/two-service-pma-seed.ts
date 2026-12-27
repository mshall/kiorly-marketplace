/**
 * Default Provider Market Availability (PMA) policy set for the two-service harness (D-AR U4 AH-C3 slice 2).
 *
 * The real Provider denies standalone (CLINIC_LINK) bookings with 503 MARKET_NOT_OPEN while no ProviderAvailabilityPolicySet row exists
 * (UNKNOWN_FAIL_CLOSED, flag provider.market_availability_policy default ON). `resetProviderDb()` truncates every provider table, so it must put back what the
 * Provider's own integration harness seeds (`seedDefaultPmaPolicies` in the provider repo `apps/api/test/pma-fixtures.ts`, spec 7.4): a committed policy set
 * (setVersion 1, emergencyEpoch 0) and ACTIVE ENABLE rows per test country and product, for the three non-marketplace modes only.
 * No Marketplace-mode row is ever seeded. Synthetic data, private test database only.
 */
import type { Client } from 'pg';

/** Same list as `PROVIDER_AVAILABILITY_PRODUCTS` in kiorly-contracts (the vendored 2.0.0 package of this repo does not export it yet). */
export const PMA_SEED_PRODUCTS = ['CLINIC', 'NURSE', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY', 'PROVIDER_SITE', 'BUSINESS_MOBILE'] as const;
export const PMA_SEED_COUNTRIES = ['EG', 'SA'] as const;
export const PMA_SEED_MODES = ['INTERNAL_TESTING', 'PROVIDER_ONBOARDING', 'STANDALONE_BUSINESS_OPERATION'] as const;
export const PMA_SEED_EFFECTIVE_FROM = '2026-01-01T00:00:00.000Z';

export interface PmaSeedRow {
  id: string; policyId: string; version: number; setVersion: number; scope: Record<string, string>; level: 'COUNTRY' | 'PRODUCT';
  dimension: 'COUNTRY_ENABLEMENT' | 'PRODUCT_AVAILABILITY'; modes: string[]; operationClasses: string[]; effect: 'ENABLE';
  effectiveFrom: string; status: 'ACTIVE'; reasonCode: 'COUNTRY_NOT_ENABLED' | 'PRODUCT_NOT_AVAILABLE'; authorRef: 'TEST_FIXTURE';
}

const base = { version: 1, setVersion: 1, modes: [...PMA_SEED_MODES], operationClasses: [] as string[], effect: 'ENABLE' as const, effectiveFrom: PMA_SEED_EFFECTIVE_FROM, status: 'ACTIVE' as const, authorRef: 'TEST_FIXTURE' as const };

/** Mirrors the provider's `defaultPmaPolicies()`: per country one COUNTRY row, per country and product one PRODUCT row. */
export function defaultPmaSeedRows(): PmaSeedRow[] {
  const out: PmaSeedRow[] = [];
  for (const country of PMA_SEED_COUNTRIES) {
    const cid = `seed:${country}:country`;
    out.push({ ...base, id: cid, policyId: cid, scope: { country }, level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', reasonCode: 'COUNTRY_NOT_ENABLED' });
    for (const product of PMA_SEED_PRODUCTS) {
      const pid = `seed:${country}:product:${product}`;
      out.push({ ...base, id: pid, policyId: pid, scope: { country, product }, level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', reasonCode: 'PRODUCT_NOT_AVAILABLE' });
    }
  }
  return out;
}

/** Inserts the default set into an (already truncated) provider database. Column names are those of migration 20271218900001_provider_availability_policy. */
export async function seedProviderPmaDefaults(cl: Pick<Client, 'query'>): Promise<void> {
  await cl.query('INSERT INTO "ProviderAvailabilityPolicySet" ("id", "setVersion", "emergencyEpoch", "updatedAt") VALUES ($1, 1, 0, now()) ON CONFLICT ("id") DO UPDATE SET "setVersion" = 1, "emergencyEpoch" = 0, "updatedAt" = now()', ['singleton']);
  for (const r of defaultPmaSeedRows()) {
    await cl.query(
      `INSERT INTO "ProviderAvailabilityPolicy" ("id", "policyId", "version", "setVersion", "scope", "level", "dimension", "modes", "operationClasses", "effect", "params", "effectiveFrom", "effectiveTo", "status", "reasonCode", "authorRef", "approverRef", "approvalRef", "createdAt")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::text[], $9::text[], $10, NULL, $11::timestamp, NULL, $12, $13, $14, NULL, NULL, $11::timestamp)
       ON CONFLICT ("policyId", "version") DO NOTHING`,
      [r.id, r.policyId, r.version, r.setVersion, JSON.stringify(r.scope), r.level, r.dimension, r.modes, r.operationClasses, r.effect, r.effectiveFrom, r.status, r.reasonCode, r.authorRef],
    );
  }
}
