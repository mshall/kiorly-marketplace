import {
  CURRENT_TERMS_VERSION, PUBLISH_THRESHOLD, READINESS_FORMULA_VERSION, READINESS_WEIGHTS, canMove, computeReadiness, diffListing, hasMaterialChange, publicProjection, rubricUsable, snapshotHash, staleWarnings, validateFields,
  type ListingFacts, type ListingFields,
} from './listing-core';

const full: ListingFields = {
  displayName: 'Al Noor Clinic', bio: 'Family medicine and paediatrics in Nasr City.', languages: ['ar', 'en'], accessibility: ['step-free'], publicContact: { phone: '+20 2 2345 6789' },
  services: [{ code: 'CONSULT', name: 'Consultation', priceMinor: 40000, currency: 'EGP' }], paymentMethods: ['CARD', 'CASH'], insurance: [],
  schedules: [{ weekday: 1, from: '09:00', to: '17:00' }], media: [{ key: 'm1', kind: 'PHOTO', rightsConfirmed: true, approved: true }],
  clinicians: [{ ref: 'c1', name: 'Dr A', specialty: 'Paediatrics' }], location: { city: 'Cairo', district: 'Nasr City', lat: 30.05, lng: 31.33 },
  cancellationPolicy: { text: 'Free until 24 hours before', freeUntilHours: 24 },
};
const okFacts: ListingFacts = { verification: 'VERIFIED', license: 'VALID', termsAcceptedVersion: CURRENT_TERMS_VERSION, consent: { at: '2026-12-17T10:00:00Z', by: 'org:a', listingVersion: 1 }, safetyHold: false, liveCapacityDays: 5, operationalIntegration: true, calendarFresh: true };

describe('s09 readiness formula', () => {
  it('weights are 15/20/15/10/15/5/5/10/5 and sum to 100; the formula is versioned', () => {
    expect(Object.values(READINESS_WEIGHTS)).toEqual([15, 20, 15, 10, 15, 5, 5, 10, 5]);
    expect(Object.values(READINESS_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect(READINESS_FORMULA_VERSION).toBe('readiness-v1');
  });
  it('a complete, verified listing scores 100 with every contribution earned and can publish', () => {
    const r = computeReadiness(full, okFacts, { listingVersion: 1 });
    expect(r.score).toBe(100);
    expect(r.contributions.map((c) => c.earned)).toEqual([15, 20, 15, 10, 15, 5, 5, 10, 5]);
    expect(r.canPublish).toBe(true);
    expect(r.blockedBy).toEqual([]);
  });
  it('explains missing data with a fix per failed check and partial credit by hand-calculated amounts', () => {
    // profile 5 checks: remove bio and contact -> 3/5 of 15 = 9. servicePricing 4 checks: no payment methods -> 3/4 of 15 = 11.25. policies: text only -> 1/2 of 5 = 2.5
    const f: ListingFields = { ...full, bio: 'short', publicContact: {}, paymentMethods: [], cancellationPolicy: { text: 'x' } };
    const r = computeReadiness(f, okFacts, { listingVersion: 1 });
    const get = (k: string) => r.contributions.find((c) => c.key === k)!;
    expect(get('profile').earned).toBe(9);
    expect(get('profile').missing).toEqual(['bio', 'publicContact']);
    expect(get('servicePricing').earned).toBe(11.25);
    expect(get('policies').earned).toBe(2.5);
    expect(get('profile').checks.filter((c) => !c.ok).every((c) => c.fix.length > 0)).toBe(true);
    expect(r.score).toBe(Math.round(100 - 6 - 3.75 - 2.5));
  });
  it('hard gates hold even at a score of 100: unverified, no licence, old terms, no consent, safety hold', () => {
    expect(computeReadiness(full, okFacts, { listingVersion: 1 }).score).toBe(100);
    const cases: [Partial<ListingFacts>, string][] = [
      [{ verification: 'PENDING' }, 'verification'], [{ license: 'EXPIRED' }, 'license'], [{ termsAcceptedVersion: 'old-terms' }, 'terms'],
      [{ consent: null }, 'consent'], [{ safetyHold: true }, 'operationalSafety'], [{ consent: { at: 'x', by: 'y', listingVersion: 0 } }, 'consent'],
    ];
    for (const [over, gate] of cases) {
      const r = computeReadiness(full, { ...okFacts, ...over }, { listingVersion: 1 });
      expect(r.blockedBy).toContain(gate);
      expect(r.canPublish).toBe(false);
    }
  });
  it('unknown facts fail closed', () => {
    const r = computeReadiness(full, { ...okFacts, verification: 'UNKNOWN', license: 'UNKNOWN' }, { listingVersion: 1 });
    expect(r.gates.verification).toBe(false);
    expect(r.gates.license).toBe(false);
  });
  it('below the threshold cannot publish even with every gate open', () => {
    const r = computeReadiness({ displayName: 'x' }, okFacts, { listingVersion: 1 });
    expect(r.score).toBeLessThan(PUBLISH_THRESHOLD);
    expect(r.gates).toEqual({ verification: true, license: true, terms: true, consent: true, operationalSafety: true });
    expect(r.canPublish).toBe(false);
    expect(r.blockedBy).toEqual(['score']);
  });
  it('an alternate rubric needs an approver and can never exclude verification or policies', () => {
    const lab = { id: 'lab-no-clinicians', approvedBy: 'ops1', approvedAt: '2026-12-17', notApplicable: ['clinicians' as const, 'media' as const] };
    expect(rubricUsable(lab)).toBe(true);
    expect(rubricUsable({ ...lab, approvedBy: '' })).toBe(false);
    expect(rubricUsable({ ...lab, notApplicable: ['verification' as never] })).toBe(false);
    expect(rubricUsable({ ...lab, notApplicable: ['policies' as never] })).toBe(false);
    const noClin: ListingFields = { ...full, clinicians: [], media: [] };
    const std = computeReadiness(noClin, okFacts, { listingVersion: 1 });
    const alt = computeReadiness(noClin, okFacts, { listingVersion: 1, rubric: lab });
    expect(std.score).toBe(85); // 100 - 10 - 5
    expect(alt.score).toBe(100); // not applicable weight (15) is removed from the denominator
    expect(alt.rubric).toBe('lab-no-clinicians');
    expect(computeReadiness(noClin, okFacts, { listingVersion: 1, rubric: { ...lab, approvedBy: '' } }).score).toBe(85); // an unapproved rubric is ignored
  });
});

describe('s09 validation, diff, material change, publication allow-list', () => {
  it('field errors name the path and a code', () => {
    const e = validateFields({ ...full, services: [{ code: 'x', name: '', priceMinor: -1, currency: 'egp' }], schedules: [{ weekday: 9, from: '18:00', to: '09:00' }], location: { lat: 99 }, publicContact: { phone: 'abc' } });
    const has = (p: string, c: string) => e.some((x) => x.path === p && x.code === c);
    expect(has('services[0].name', 'REQUIRED')).toBe(true);
    expect(has('services[0].priceMinor', 'INVALID_AMOUNT')).toBe(true);
    expect(has('services[0].currency', 'INVALID_CURRENCY')).toBe(true);
    expect(has('schedules[0].weekday', 'INVALID_WEEKDAY')).toBe(true);
    expect(has('schedules[0]', 'INVALID_WINDOW')).toBe(true);
    expect(has('location.lat', 'OUT_OF_RANGE')).toBe(true);
    expect(has('publicContact.phone', 'INVALID_FORMAT')).toBe(true);
  });
  it('original licence documents and numbers cannot be part of a listing', () => {
    const e = validateFields({ ...full, licenseDocument: 'file://x.pdf', licenseNumber: '123' } as ListingFields);
    expect(e.filter((x) => x.code === 'NOT_PUBLISHABLE_FIELD').map((x) => x.path).sort()).toEqual(['licenseDocument', 'licenseNumber']);
    const proj = publicProjection({ ...full, licenseDocument: 'file://x.pdf' } as ListingFields);
    expect(JSON.stringify(proj)).not.toContain('licenseDocument');
  });
  it('media without confirmed rights or approval never reaches the projection', () => {
    const p = publicProjection({ ...full, media: [{ key: 'ok', kind: 'PHOTO', rightsConfirmed: true, approved: true }, { key: 'norights', kind: 'PHOTO', rightsConfirmed: false, approved: false }, { key: 'unapproved', kind: 'PHOTO', rightsConfirmed: true, approved: false }] }) as { media: { key: string }[] };
    expect(p.media.map((m) => m.key)).toEqual(['ok']);
  });
  it('diff against the source lists changed fields and flags the material ones; a bio edit is not material, a price edit is', () => {
    const d = diffListing(full, { ...full, bio: 'A different description of the clinic.', services: [{ code: 'CONSULT', name: 'Consultation', priceMinor: 45000, currency: 'EGP' }] });
    expect(d.map((x) => [x.field, x.material])).toEqual([['bio', false], ['services', true]]);
    expect(hasMaterialChange(full, { ...full, bio: 'Edited bio that is long enough.' })).toBe(false);
    expect(hasMaterialChange(full, { ...full, cancellationPolicy: { text: 'No cancellation', freeUntilHours: 0 } })).toBe(true);
    expect(diffListing(full, JSON.parse(JSON.stringify(full)))).toEqual([]);
  });
  it('stale warnings: source changed, calendar stale, listing old', () => {
    const now = new Date('2026-12-17T00:00:00Z');
    const w = staleWarnings({ draftSourceHash: snapshotHash(full), currentSourceHash: snapshotHash({ ...full, bio: 'x' }), updatedAt: new Date('2026-10-01T00:00:00Z'), now, calendarFresh: false });
    expect(w.map((x) => x.code)).toEqual(['SOURCE_CHANGED', 'FACTS_OLD', 'LISTING_OLD']);
    expect(staleWarnings({ draftSourceHash: 'a', currentSourceHash: 'a', updatedAt: now, now, calendarFresh: true })).toEqual([]);
  });
  it('sponsored content carries its label', () => {
    expect((publicProjection(full, { sponsored: true }) as { sponsorship?: { label: string } }).sponsorship).toEqual({ label: 'SPONSORED' });
    expect('sponsorship' in publicProjection(full)).toBe(false);
  });
  it('lifecycle: no shortcut from DRAFT to PUBLISHED; paused returns to published or unpublishes', () => {
    expect(canMove('DRAFT', 'PUBLISHED')).toBe(false);
    expect(canMove('SUBMITTED', 'PUBLISHED')).toBe(false);
    expect(canMove('APPROVED', 'PUBLISHED')).toBe(true);
    expect(canMove('PUBLISHED', 'PAUSED')).toBe(true);
    expect(canMove('PAUSED', 'PUBLISHED')).toBe(true);
    expect(canMove('PUBLISHED', 'DRAFT')).toBe(false);
  });
});
