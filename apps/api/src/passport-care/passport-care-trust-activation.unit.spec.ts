import { disclosureFlags, metricAllowed, moveReview, publicMetrics, responseViolations, reviewEligibility, summarize, MIN_DENOMINATOR, type Observation } from './trust-core';
import { MARKETPLACE_TERMS_VERSION, decideActivation, mayReceivePromotion, mayShowCompetitor, mayUseMarketplace, originOfNewBooking, planPrefill, standing } from './activation-core';

const now = new Date('2026-12-17T12:00:00Z');
const obs = (metric: Observation['metric'], oks: boolean[], daysAgo = 1): Observation[] => oks.map((ok) => ({ metric, ok, occurredAt: new Date(now.getTime() - daysAgo * 86_400_000) }));

describe('s18 trust indicators', () => {
  it('rate = numerator / denominator with the window; below the minimum denominator no rate is shown (1 of 1 is not 100 %)', () => {
    const data = [...obs('SLOT_RELIABILITY', [...Array(9).fill(true), false]), ...obs('WAIT_ACCURACY', [true])];
    const m = summarize(data, now);
    const slot = m.find((x) => x.metric === 'SLOT_RELIABILITY')!;
    expect(slot).toMatchObject({ numerator: 9, denominator: 10, rate: 90, display: 'VALUE' });
    expect(slot.windowTo).toBe(now.toISOString());
    expect(m.find((x) => x.metric === 'WAIT_ACCURACY')).toMatchObject({ numerator: 1, denominator: 1, rate: null, display: 'INSUFFICIENT_DATA' });
    expect(MIN_DENOMINATOR).toBe(10);
  });
  it('observations outside the window are not counted', () => {
    const m = summarize([...obs('RESPONSE', Array(10).fill(true), 200), ...obs('RESPONSE', [true], 5)], now, { windowDays: 90 });
    expect(m.find((x) => x.metric === 'RESPONSE')).toMatchObject({ denominator: 1 });
  });
  it('indicators are INTERNAL by default; public only when opted in and with enough data', () => {
    const data = [...obs('SLOT_RELIABILITY', Array(10).fill(true)), ...obs('RESPONSE', Array(10).fill(true))];
    expect(publicMetrics(summarize(data, now))).toEqual([]);
    expect(publicMetrics(summarize(data, now, { publicMetrics: ['SLOT_RELIABILITY'] })).map((x) => x.metric)).toEqual(['SLOT_RELIABILITY']);
    expect(publicMetrics(summarize(obs('SLOT_RELIABILITY', [true, true]), now, { publicMetrics: ['SLOT_RELIABILITY'] }))).toEqual([]);
  });
  it('nine operational metrics only; clinical-quality inference is refused', () => {
    for (const m of ['WAIT_ACCURACY', 'PROVIDER_CANCELLATION', 'TURNAROUND', 'RESPONSE', 'COMPLETENESS', 'CREDENTIALS', 'FRESHNESS', 'COMPLAINT_RESOLUTION', 'SLOT_RELIABILITY']) expect(metricAllowed(m)).toBe(true);
    for (const m of ['CLINICAL_OUTCOME', 'MORTALITY', 'QUALITY_OF_CARE', 'WHATEVER']) expect(metricAllowed(m)).toBe(false);
  });
});

describe('s18 reviews', () => {
  const base = { visitStatus: 'COMPLETED', visitPatientSub: 'p1', reviewerSub: 'p1', completedAt: new Date('2026-12-10T00:00:00Z'), now, existingReviewOnVisit: false, kind: 'PUBLIC' as const, explicitPublicConsent: true };
  it('only the patient of a completed visit may review, once, within the window, with explicit public consent', () => {
    expect(reviewEligibility(base)).toEqual({ ok: true });
    expect(reviewEligibility({ ...base, reviewerSub: 'p2' })).toEqual({ ok: false, code: 'NOT_YOUR_VISIT' });
    expect(reviewEligibility({ ...base, visitStatus: 'CANCELLED' })).toEqual({ ok: false, code: 'VISIT_CANCELED' });
    expect(reviewEligibility({ ...base, visitStatus: 'CONFIRMED', completedAt: null })).toEqual({ ok: false, code: 'VISIT_NOT_COMPLETED' });
    expect(reviewEligibility({ ...base, existingReviewOnVisit: true })).toEqual({ ok: false, code: 'DUPLICATE_REVIEW' });
    expect(reviewEligibility({ ...base, explicitPublicConsent: false })).toEqual({ ok: false, code: 'PUBLIC_CONSENT_REQUIRED' });
    expect(reviewEligibility({ ...base, completedAt: new Date('2026-10-01T00:00:00Z') })).toEqual({ ok: false, code: 'REVIEW_WINDOW_CLOSED' });
    expect(reviewEligibility({ ...base, kind: 'PRIVATE', explicitPublicConsent: false })).toEqual({ ok: true });
  });
  it('accidental disclosure screen catches phone, e-mail, national id, clinical detail and named staff', () => {
    expect(disclosureFlags('Call me on 0100 123 4567 or a@b.co')).toEqual(['PHONE', 'EMAIL']);
    expect(disclosureFlags('I was diagnosed with something and had surgery')).toContain('CLINICAL_DETAIL');
    expect(disclosureFlags('ID 29801011234567')).toContain('NATIONAL_ID');
    expect(disclosureFlags('Dr Hassan was kind')).toContain('NAMED_PERSON');
    expect(disclosureFlags('Quick and friendly service, clean waiting room')).toEqual([]);
  });
  it('provider response may not confirm a patient relationship or carry clinical or identifying detail', () => {
    expect(responseViolations('Thank you for the feedback, we are working on waiting times.')).toEqual([]);
    expect(responseViolations('We are sorry about your visit last week')).toContain('CONFIRMS_PATIENT_RELATIONSHIP');
    expect(responseViolations('The test result was positive, call 01001234567')).toEqual(expect.arrayContaining(['PHONE']));
    expect(responseViolations('x'.repeat(601))).toContain('TOO_LONG');
  });
  it('private feedback can never be published, not even by moderation; public reviews follow moderation, appeal and withdrawal', () => {
    expect(moveReview('PRIVATE', 'PUBLISHED', 'PRIVATE')).toEqual({ ok: false, code: 'PRIVATE_FEEDBACK_NEVER_PUBLISHED' });
    expect(moveReview('PENDING_MODERATION', 'PUBLISHED', 'PUBLIC')).toEqual({ ok: true });
    expect(moveReview('REJECTED', 'APPEALED', 'PUBLIC')).toEqual({ ok: true });
    expect(moveReview('APPEALED', 'PUBLISHED', 'PUBLIC')).toEqual({ ok: true });
    expect(moveReview('PUBLISHED', 'WITHDRAWN', 'PUBLIC')).toEqual({ ok: true });
    expect(moveReview('WITHDRAWN', 'PUBLISHED', 'PUBLIC')).toMatchObject({ ok: false });
  });
});

describe('s25 activation without repeat registration', () => {
  const profile = { fullName: { value: 'Salma S', purposes: ['MARKETPLACE', 'CLINIC'] }, dateOfBirth: { value: '1990-01-01', purposes: ['CLINIC'] }, mobile: { value: '+201001234567', purposes: ['MARKETPLACE'] } };
  it('reuses fields already approved for the Marketplace and asks only for the rest (purpose limitation)', () => {
    const p = planPrefill(profile);
    expect(p.reused).toEqual(['fullName', 'mobile']);
    expect(p.missing).toEqual(['dateOfBirth']);
    expect(planPrefill({}).missing).toEqual(['fullName', 'dateOfBirth', 'mobile']);
  });
  const comms = { transactional: ['SMS' as const], promotional: [] };
  it('needs a verified session, the CURRENT terms, the missing fields and separate communication choices', () => {
    const prefill = planPrefill(profile);
    const ok = { sessionVerified: true, termsVersionAccepted: MARKETPLACE_TERMS_VERSION, supplied: { dateOfBirth: '1990-01-01' }, prefill, communications: comms };
    expect(decideActivation(ok)).toMatchObject({ ok: true });
    expect(decideActivation({ ...ok, sessionVerified: false })).toEqual({ ok: false, code: 'SESSION_NOT_VERIFIED' });
    expect(decideActivation({ ...ok, termsVersionAccepted: null })).toEqual({ ok: false, code: 'TERMS_NOT_ACCEPTED' });
    expect(decideActivation({ ...ok, termsVersionAccepted: 'old' })).toEqual({ ok: false, code: 'TERMS_OUTDATED' });
    expect(decideActivation({ ...ok, supplied: {} })).toEqual({ ok: false, code: 'MISSING_FIELDS', missing: ['dateOfBirth'] });
    expect(decideActivation({ ...ok, communications: null })).toEqual({ ok: false, code: 'COMMUNICATION_CHOICES_REQUIRED' });
    expect(decideActivation({ ...ok, supplied: { dateOfBirth: '1990-01-01', fullName: 'Someone Else' } })).toMatchObject({ ok: true, profile: { fullName: 'Salma S' } }); // an already-approved field is never overwritten by a new form value
  });
  it('terms upgrade and declined terms: marketplace use stops, nothing else; opt-out keeps local care', () => {
    expect(standing({ acceptedVersion: MARKETPLACE_TERMS_VERSION, declinedAt: null, optedOutAt: null })).toBe('ACTIVE');
    expect(standing({ acceptedVersion: 'old', declinedAt: null, optedOutAt: null })).toBe('TERMS_UPGRADE_REQUIRED');
    expect(standing({ acceptedVersion: null, declinedAt: new Date(), optedOutAt: null })).toBe('DECLINED');
    expect(standing({ acceptedVersion: MARKETPLACE_TERMS_VERSION, declinedAt: null, optedOutAt: new Date() })).toBe('OPTED_OUT');
    expect(standing({ acceptedVersion: null, declinedAt: null, optedOutAt: null })).toBe('NONE');
    for (const s of ['TERMS_UPGRADE_REQUIRED', 'DECLINED', 'OPTED_OUT', 'NONE'] as const) expect(mayUseMarketplace(s)).toBe(false);
    expect(mayUseMarketplace('ACTIVE')).toBe(true);
  });
  it('promotion needs an active standing AND the patient\'s own promotional choice for that channel', () => {
    expect(mayReceivePromotion('ACTIVE', { transactional: ['SMS'], promotional: [] }, 'SMS')).toBe(false);
    expect(mayReceivePromotion('ACTIVE', { transactional: [], promotional: ['EMAIL'] }, 'EMAIL')).toBe(true);
    expect(mayReceivePromotion('OPTED_OUT', { transactional: [], promotional: ['EMAIL'] }, 'EMAIL')).toBe(false);
  });
  it('a prior direct customer booking through a new channel keeps the direct history; per-event origins; no competitor on a provider page or confirmation', () => {
    const prior = [{ at: new Date(), origin: 'PROVIDER_ORIGINATED' as const, providerOrgId: 'clinicA' }];
    expect(originOfNewBooking(prior, 'clinicA', false)).toBe('PROVIDER_ORIGINATED');
    expect(originOfNewBooking(prior, 'clinicB', false)).toBe('PATIENT_INITIATED_CROSS_PROVIDER');
    expect(originOfNewBooking(prior, 'clinicA', true)).toBe('MARKETPLACE_ORIGINATED'); // this event only; the earlier ones are not rewritten
    expect(mayShowCompetitor('PROVIDER_PAGE')).toBe(false);
    expect(mayShowCompetitor('BOOKING_CONFIRMATION')).toBe(false);
    expect(mayShowCompetitor('PATIENT_COMPARISON')).toBe(true);
  });
});
