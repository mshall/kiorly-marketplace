import type { Dataset } from '../../tools/synthetic/src/types';
import type { BillingSubscriptionProjection } from '../../apps/api/src/ops/billing-read-contracts';

/** Projection rows (the signed-door contract) built from the synthetic subscriptions, the way a product billing system would report them. */
export function projectionRows(d: Dataset): BillingSubscriptionProjection[] {
  const org = new Map(d.orgs.map((o) => [o.id, o]));
  return d.subscriptions.map((s) => ({
    schema: 'kiorly.billing-subscription-projection.v1', canonicalOrgId: s.orgId, subscriptionId: s.id, subscriptionStatus: s.status, product: s.vertical.toLowerCase(), vertical: s.vertical,
    country: org.get(s.orgId)!.market, currency: s.currency, planVersion: s.plan, contractualTerms: null, contractedRecurringMinor: s.mrrMinor, billingInterval: s.interval,
    effectiveAt: s.startedAt, trialEndsAt: s.trialEndsAt, renewalAt: null, discounts: s.discountMonthlyMinor ? [{ code: 'SYN-DISC', amountMinor: s.discountMonthlyMinor, note: '' }] : null, addOns: null, invoiceRefs: null,
    cancelExpandContract: null, revenueKind: 'contracted_authoritative', authority: 'authoritative', sourceFreshness: 'request_time', reasonCode: null, limitation: 'synthetic', asOf: d.asOf,
  }));
}

