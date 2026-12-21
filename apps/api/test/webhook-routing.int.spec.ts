import { createCtx, TestCtx } from './harness';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';

/** Service separation R3: the shared webhook receiver imports no zone module; every event type the former switch routed is now registered by its zone (contract test of the routing port). */
describe('webhook routing port: every zone registers its routes', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  const GOLDEN = [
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
    'CorporateLeadReferred',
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
    'LabReportCorrected',
    'LabReportRevoked',
    'LabResultReleased',
    'LabStructuredResultsShared',
    'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT',
    'NO_SHOW',
    'OrderOutForDelivery',
    'OrderReady',
    'OrderRejected',
    'PRESCRIPTION_SHARED',
    'PROVIDER_PROFILE_UPDATED',
    'PROVIDER_PROMOTION_UPDATED',
    'PatientConsentGranted',
    'PatientConsentRevoked',
    'PatientIdentityMerged',
    'PrescriptionCancelled',
    'PrescriptionClarificationAnswered',
    'PrescriptionClarificationRequested',
    'PrescriptionIssued',
    'PrescriptionSuperseded',
    'ProviderVerificationUpdateRequested',
    'RECORD_SHARE_REVOKED',
    'RESCHEDULED',
    'REVIEW_INVITATION_ELIGIBLE',
    'REVIEW_REPLY_POSTED',
    'RadiologyCriticalFindingEscalated',
    'RadiologyReferralCancelled',
    'RadiologyReferralIssued',
    'RadiologyReferralSuperseded',
    'RadiologyReportReleased',
    'RecallInstructionIssued',
    'ReferralLinkCreated',
    'ReferralLinkRevoked',
    'ResultReviewed',
    'SAFETY_ALERT_RAISED',
    'SLOTS_CHANGED',
    'SerialDispensed',
    'SponsoredDiscountDebited',
    'SponsoredDiscountReleased',
    'SponsoredDiscountReserved',
    'SponsoredDiscountReversed',
    'VISIT_SUMMARY_SHARED',
    'VerticalBookingHeld',
    'VerticalBookingHoldResolved',
    'VerticalVisitOutcome',
    'WAITLIST_OFFER',
    'WAITLIST_OFFER_CREATED',
    'WAITLIST_OFFER_EXPIRED',
  ];

  // Stage 4: these event types are handled by the PROVIDER zone (booking, order, lab, radiology, vertical and waitlist events). The provider service registers them; the
  // marketplace must NOT register them (a handler on both sides would double-apply an event). The provider-side registration check is requested from kiorly-provider-services.
  const PROVIDER_EVENTS = [
    'APPOINTMENT_CONFIRMED',
    'APPOINTMENT_RESCHEDULED',
    'AssessmentScored',
    'CANCELLED_BY_CLINIC',
    'CANCELLED_BY_PATIENT',
    'CARE_PLAN_CONFIRMED',
    'CARE_PLAN_ENDED',
    'CHECKED_IN',
    'CHECK_IN_REVERTED',
    'COMPLETED',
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
  it('every event type of the former switch has exactly one owner: a marketplace handler here, or the provider zone (booking events, telehealth.*, vertical events included)', () => {
    const reg = c.get(WebhookRouteRegistry);
    const missing = GOLDEN.filter((t) => !reg.has(t) && !PROVIDER_EVENTS.includes(t));
    expect(missing).toEqual([]);
    expect(PROVIDER_EVENTS.filter((t) => reg.has(t))).toEqual([]);
    expect(PROVIDER_EVENTS.every((t) => GOLDEN.includes(t))).toBe(true);
  });
  it('the restricted sources keep their allow-lists (radiology: report events, communication requests, vertical events; dental: vertical events only)', () => {
    const reg = c.get(WebhookRouteRegistry);
    for (const t of ['RadiologyReportReleased', 'RadiologyCriticalFindingEscalated', 'CommunicationRequested', 'FormSubmitted']) expect(reg.sourcePermits('radiology', t)).toBe(true);
    expect(reg.sourcePermits('dental', 'FormSubmitted')).toBe(true);
    for (const t of ['CommunicationRequested', 'RadiologyReportReleased', 'APPOINTMENT_CONFIRMED']) expect(reg.sourcePermits('dental', t)).toBe(false);
    expect(reg.sourcePermits('radiology', 'APPOINTMENT_CONFIRMED')).toBe(false);
  });
  it('an unknown event type is acknowledged and ignored', async () => {
    const r = await c.webhook('SOME_FUTURE_EVENT', {}, { eventId: 'ev_future_1' });
    expect(r.status).toBe(200); expect(r.body.status).toBe('IGNORED');
  });
});
