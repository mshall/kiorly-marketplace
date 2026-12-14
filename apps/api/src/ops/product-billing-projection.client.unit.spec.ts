import { describe, expect, it } from '@jest/globals';
import {
  pickOrgSubscriptionProjection,
  productBillingIngressCatalogue,
  readProductBillingCredential,
  verticalForProductKind,
} from './product-billing-projection.client';

describe('FINAL-022 product billing-projection client scaffold', () => {
  it('returns null credentials when env unset (renewals stay UNAVAILABLE)', () => {
    expect(readProductBillingCredential('clinic', {})).toBeNull();
    expect(readProductBillingCredential('pharmacy', { KX_PHARMACY_BILLING_BASE_URL: 'https://x' })).toBeNull();
  });

  it('accepts configured clinic credentials', () => {
    const c = readProductBillingCredential('clinic', {
      KX_CLINIC_BILLING_BASE_URL: 'https://clinic.example/api',
      KX_CLINIC_BILLING_CLIENT_KEY: 'plans-admin-key',
      KX_CLINIC_BILLING_CLIENT_SECRET: 's'.repeat(24),
    });
    expect(c?.baseUrl).toBe('https://clinic.example/api');
    expect(verticalForProductKind('clinic')).toBe('CLINIC');
  });

  it('picks authoritative org rows; ignores wrong schema', () => {
    const snap = {
      subscriptions: [
        {
          schema: 'kiorly.billing-subscription-projection.v1',
          canonicalOrgId: 'org_a',
          subscriptionId: 'sub_1',
          subscriptionStatus: 'ACTIVE',
          product: 'Kiorly Clinic',
          vertical: 'CLINIC',
          country: 'EG',
          currency: 'EGP',
          planVersion: 'PRO:v1',
          contractualTerms: 'PRO/MONTHLY',
          contractedRecurringMinor: 10000,
          billingInterval: 'MONTHLY',
          effectiveAt: null,
          trialEndsAt: null,
          renewalAt: '2027-01-01T00:00:00.000Z',
          discounts: null,
          addOns: null,
          invoiceRefs: null,
          cancelExpandContract: null,
          revenueKind: 'contracted_authoritative',
          authority: 'authoritative',
          sourceFreshness: 'request_time',
          reasonCode: null,
          limitation: 'test',
          asOf: '2026-12-14T00:00:00.000Z',
        },
      ],
    };
    expect(pickOrgSubscriptionProjection(snap, 'org_a')?.renewalAt).toBe('2027-01-01T00:00:00.000Z');
    expect(pickOrgSubscriptionProjection(snap, 'missing')).toBeNull();
    expect(pickOrgSubscriptionProjection({ subscriptions: [{ schema: 'other' }] }, 'org_a')).toBeNull();
  });

  it('documents clinic/pharmacy/lab ingress without fabricating readiness', () => {
    const cat = productBillingIngressCatalogue();
    expect(cat.map((c) => c.kind)).toEqual(['clinic', 'pharmacy', 'lab']);
    expect(cat.every((c) => c.status === 'BUILT_CLIENT_SCAFFOLD')).toBe(true);
  });
});
