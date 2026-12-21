import { createCtx, TestCtx } from './harness';
import { LAB_CLINIC_RELAY } from '@kiorly/platform/common/ports/lab-clinic-relay.port';
import { OPS_BOOKINGS, OPS_CATALOG, OPS_CLINIC_CIRCUITS, OPS_SAFETY_CONSOLE, OPS_TRUST } from '@kiorly/platform/common/ports/ops-zone.port';
import { PRODUCT_PLANS_READ } from '@kiorly/platform/common/ports/product-plans.port';
import { PROVIDER_ACQUISITION_READ } from '@kiorly/platform/common/ports/provider-acquisition.port';
import { GROWTH_REVENUE } from '@kiorly/platform/common/ports/growth-revenue.port';
import { CLINIC_LINK } from '@kiorly/platform/common/clinic-link';
import { VERSIONED_CONFIG } from '@kiorly/platform/common/ports/versioned-config.port';
import { AVAILABILITY_DECISIONS } from '@kiorly/platform/common/ports/availability.port';
import { VISIT_OUTCOME_REGISTRAR } from '@kiorly/platform/common/ports/visit-outcome.port';
import { PROVIDER_REGISTRY } from '@kiorly/platform/common/ports/provider-registry.port';
import { RECORDS_RELAY } from '@kiorly/platform/common/ports/records-relay.port';
import { CROSS_PRODUCT_EVENTS } from '@kiorly/platform/common/ports/cross-product-events.port';

/** Service separation R3: every port a shared module depends on has an in-process adapter bound by its zone, with the methods the port declares. */
describe('service ports: adapters are bound and honour the port shape', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  const shape: Array<[string, unknown, string[]]> = [
    ['LAB_CLINIC_RELAY', LAB_CLINIC_RELAY, ['forwardToClinic', 'notePerformingLab']],
    ['OPS_BOOKINGS', OPS_BOOKINGS, ['opsList', 'opsTimeline', 'reconcileNightly', 'liquidity']],
    ['OPS_CATALOG', OPS_CATALOG, ['opsList', 'syncOnce', 'homeGateMetric']],
    ['OPS_TRUST', OPS_TRUST, ['queue', 'resolve', 'complaints', 'resolveComplaint']],
    ['OPS_CLINIC_CIRCUITS', OPS_CLINIC_CIRCUITS, ['circuitStates']],
    ['PRODUCT_PLANS_READ', PRODUCT_PLANS_READ, ['configured', 'overview']],
    ['PROVIDER_ACQUISITION_READ', PROVIDER_ACQUISITION_READ, ['readForProvider360']],
    ['GROWTH_REVENUE', GROWTH_REVENUE, ['recordFromEvent']],
    ['CLINIC_LINK', CLINIC_LINK, ['request', 'depositPaid', 'depositLinkPaid', 'recordPayout', 'recordCommissionCollection', 'recordCommissionRate', 'referralLink', 'referralLinks', 'staffPhoneMatch', 'syncReviews', 'upsertRecordShareConsents']],
    ['VERSIONED_CONFIG', VERSIONED_CONFIG, ['resolve', 'createDraft', 'submit', 'approve', 'reject', 'activateDue', 'get']],
    ['AVAILABILITY_DECISIONS', AVAILABILITY_DECISIONS, ['publicDecision']],
    ['VISIT_OUTCOME_REGISTRAR', VISIT_OUTCOME_REGISTRAR, ['onVisitOutcome']],
    ['PROVIDER_REGISTRY', PROVIDER_REGISTRY, ['registerPractitioner', 'registerFacility', 'setStatus', 'linkAccount', 'requestAffiliation', 'affiliationsFor', 'decideAffiliation', 'grantPrivilege', 'endAffiliation', 'check', 'assertEligible']],
    ['RECORDS_RELAY', RECORDS_RELAY, ['prescriptionForOrder', 'storeLabResult']],
    ['CROSS_PRODUCT_EVENTS', CROSS_PRODUCT_EVENTS, ['onKiorlyEvent']],
  ];
  it.each(shape)('%s is bound with its methods', (_n, token, methods) => {
    const impl = c.get<any>(token as any);
    expect(impl).toBeTruthy();
    for (const m of methods) expect(typeof impl[m]).toBe('function');
  });
  it('OPS_SAFETY_CONSOLE is bound (the home-visit gate reports the console as live)', () => { expect(c.get<any>(OPS_SAFETY_CONSOLE as any)).toBeTruthy(); });
});
