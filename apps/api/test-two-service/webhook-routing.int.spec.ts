import { createCtx, TestCtx } from '../test/harness';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';

/** Service separation R3: the shared webhook receiver imports no zone module; every event type the former switch routed is now registered by its zone (contract test of the routing port). */
describe('webhook routing port: every zone registers its routes', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  /** The registry covers 77 event types: each has ONE owner. The marketplace registers its own; the provider registers the other 54 (asserted in the provider repo: test/webhook-routing.int.spec.ts, which also keeps the restricted-source allow-lists). */
  const MARKETPLACE_OWNED = [
    'CorporateLeadReferred',
    'LabReportCorrected',
    'LabReportRevoked',
    'LabStructuredResultsShared',
    'PRESCRIPTION_SHARED',
    'PROVIDER_PROMOTION_UPDATED',
    'PrescriptionCancelled',
    'PrescriptionClarificationAnswered',
    'PrescriptionClarificationRequested',
    'PrescriptionIssued',
    'PrescriptionSuperseded',
    'RECORD_SHARE_REVOKED',
    'REVIEW_INVITATION_ELIGIBLE',
    'REVIEW_REPLY_POSTED',
    'RecallInstructionIssued',
    'ReferralLinkCreated',
    'ReferralLinkRevoked',
    'ResultReviewed',
    'SponsoredDiscountDebited',
    'SponsoredDiscountReleased',
    'SponsoredDiscountReserved',
    'SponsoredDiscountReversed',
    'VISIT_SUMMARY_SHARED',
  ];
  const PROVIDER_OWNED = [
    'APPOINTMENT_CONFIRMED',
    'APPOINTMENT_RESCHEDULED',
    'AssessmentScored',
    'CANCELLED_BY_CLINIC',
    'CANCELLED_BY_PATIENT',
    'CARE_PLAN_CONFIRMED',
    'CARE_PLAN_ENDED',
    'CHECKED_IN',
    'CHECK_IN_REVERTED',
    'COMMISSION_CHARGE_CREATED',
    'COMMISSION_CHARGE_REVERSED',
    'COMMISSION_CHARGE_STATUS_CHANGED',
    'COMPLETED',
    'CommunicationRequested',
    'DispenseCompleted',
    'FormSubmitted',
    'HOME_VISIT_ABORTED_UNSAFE',
    'HOME_VISIT_ASSIGNED',
    'HOME_VISIT_EN_ROUTE',
    'InsuranceClaimStateChanged',
    'LISTING_STATUS_CHANGED',
    'LabCriticalAcknowledged',
    'LabCriticalEscalated',
    'LabOrderCancelled',
    'LabOrderIssued',
    'LabOrderPlaced',
    'LabOrderStatusChanged',
    'LabOrderSuperseded',
    'LabResultReleased',
    'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT',
    'NO_SHOW',
    'OrderOutForDelivery',
    'OrderReady',
    'OrderRejected',
    'PROVIDER_PROFILE_UPDATED',
    'PatientConsentGranted',
    'PatientConsentRevoked',
    'PatientIdentityMerged',
    'ProviderVerificationUpdateRequested',
    'RESCHEDULED',
    'RadiologyCriticalFindingEscalated',
    'RadiologyReferralCancelled',
    'RadiologyReferralIssued',
    'RadiologyReferralSuperseded',
    'RadiologyReportReleased',
    'SAFETY_ALERT_RAISED',
    'SLOTS_CHANGED',
    'SerialDispensed',
    'VerticalBookingHeld',
    'VerticalBookingHoldResolved',
    'VerticalVisitOutcome',
    'WAITLIST_OFFER',
    'WAITLIST_OFFER_CREATED',
    'WAITLIST_OFFER_EXPIRED',
  ];

  it('every marketplace-owned event type has a handler here', () => {
    const reg = c.get(WebhookRouteRegistry);
    expect(MARKETPLACE_OWNED.filter((t) => !reg.has(t))).toEqual([]);
  });
  it('only events of shared-package modules (commission, communication, patient consent and identity) are registered by BOTH services; every other provider-owned event is the provider\'s alone', () => {
    const reg = c.get(WebhookRouteRegistry);
    expect(PROVIDER_OWNED.filter((t) => reg.has(t)).sort()).toEqual(['COMMISSION_CHARGE_CREATED', 'COMMISSION_CHARGE_REVERSED', 'COMMISSION_CHARGE_STATUS_CHANGED', 'CommunicationRequested', 'PatientConsentGranted', 'PatientConsentRevoked', 'PatientIdentityMerged']);
  });
  it('an unknown event type is acknowledged and ignored', async () => {
    const r = await c.webhook('SOME_FUTURE_EVENT', {}, { eventId: 'ev_future_1' });
    expect(r.status).toBe(200); expect(r.body.status).toBe('IGNORED');
  });
});
