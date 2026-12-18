import { busyProjection, commitmentConflict, duplicateDecisionError, duplicateScore, evaluateSite, type CredentialFact, type SiteFacts } from './provider-identity-core';

const at = new Date('2026-12-18T10:00:00Z');
const lic = (market: string, extra: Partial<CredentialFact> = {}): CredentialFact => ({ type: 'PROFESSIONAL_LICENCE', market, status: 'VERIFIED', effectiveFrom: new Date('2020-01-01'), expiresAt: new Date('2030-01-01'), scope: [], ...extra });
const site = (id: string, extra: Partial<SiteFacts> = {}): SiteFacts => ({ facilityId: id, facilityMarket: 'EG', facilityStatus: 'VERIFIED', role: 'EMPLOYEE', affiliation: { status: 'ACTIVE', validFrom: new Date('2025-01-01'), validTo: null }, publication: { status: 'GRANTED', market: 'EG', facilityId: id }, ...extra });

describe('s10 per-site evaluation', () => {
  it('owner at A, employee at B, contractor at C: an expired site credential at B stops B only', () => {
    const creds = [lic('EG'), { type: 'SPECIALTY_CERTIFICATE', market: 'EG', status: 'VERIFIED', effectiveFrom: new Date('2020-01-01'), expiresAt: new Date('2026-06-01'), scope: ['B'] } as CredentialFact];
    const a = evaluateSite(creds, site('A', { role: 'OWNER' }), at), b = evaluateSite(creds, site('B'), at), c = evaluateSite(creds, site('C', { role: 'CONTRACTOR' }), at);
    expect(a).toEqual({ bookable: true, publishable: true, reasons: [] });
    expect(c.bookable).toBe(true);
    expect(b.bookable).toBe(false);
    expect(b.reasons).toContain('SITE_CREDENTIAL_NOT_VALID:SPECIALTY_CERTIFICATE');
  });
  it('a licence valid in EG does not unlock a UAE site', () => {
    const d = evaluateSite([lic('EG')], site('U', { facilityMarket: 'AE', publication: { status: 'GRANTED', market: 'AE', facilityId: 'U' } }), at);
    expect(d.bookable).toBe(false);
    expect(d.reasons).toContain('LICENCE_MISSING_IN_MARKET');
  });
  it('an expired licence in the market blocks every site of that market', () => {
    const d = evaluateSite([lic('EG', { expiresAt: new Date('2026-01-01') })], site('A'), at);
    expect(d.reasons).toContain('LICENCE_NOT_VALID_IN_MARKET');
  });
  it('a disputed affiliation blocks that site only and a missing publication consent blocks publishing, not care', () => {
    const creds = [lic('EG')];
    expect(evaluateSite(creds, site('A', { affiliation: { status: 'DISPUTED', validFrom: new Date('2025-01-01'), validTo: null } }), at).reasons).toContain('AFFILIATION_DISPUTED');
    expect(evaluateSite(creds, site('B'), at).bookable).toBe(true);
    const noConsent = evaluateSite(creds, site('B', { publication: { status: 'WITHDRAWN', market: 'EG', facilityId: 'B' } }), at);
    expect(noConsent).toMatchObject({ bookable: true, publishable: false });
    expect(noConsent.reasons).toEqual(['PUBLICATION_CONSENT_MISSING']);
  });
  it('a consent granted for a different site or market does not publish here', () => {
    expect(evaluateSite([lic('EG')], site('B', { publication: { status: 'GRANTED', market: 'EG', facilityId: 'A' } }), at).publishable).toBe(false);
  });
  it('an unverified facility and an ended affiliation block', () => {
    expect(evaluateSite([lic('EG')], site('B', { facilityStatus: 'DRAFT' }), at).reasons).toContain('FACILITY_NOT_VERIFIED');
    expect(evaluateSite([lic('EG')], site('B', { affiliation: { status: 'ACTIVE', validFrom: new Date('2025-01-01'), validTo: new Date('2026-12-01') } }), at).reasons).toContain('AFFILIATION_OUTSIDE_DATES');
  });
});

describe('s10 commitments across facilities', () => {
  const e = (facilityId: string, h: number, state = 'CONFIRMED') => ({ facilityId, blockedFrom: new Date(`2026-12-20T${h}:00:00Z`), blockedTo: new Date(`2026-12-20T${h + 1}:00:00Z`), state, privateTitle: 'secret', source: 'CLINIC', sourceRef: 'appt-1' });
  it('another facility sees only an opaque BUSY block', () => {
    const p = busyProjection([e('A', 10), e('B', 12), e('B', 14, 'CANCELLED')], 'A');
    expect(p).toHaveLength(2);
    expect(JSON.stringify(p)).not.toMatch(/secret|CLINIC|appt-1|"B"/);
    expect(p[0]).toMatchObject({ kind: 'BUSY', own: true });
    expect(p[1].own).toBeUndefined();
  });
  it('a clash anywhere refuses with a reason that names no facility', () => {
    expect(commitmentConflict([e('B', 10)], new Date('2026-12-20T10:30:00Z'), new Date('2026-12-20T11:30:00Z'))).toEqual({ conflict: true, reason: 'PRACTITIONER_UNAVAILABLE' });
    expect(commitmentConflict([e('B', 10)], new Date('2026-12-20T11:00:00Z'), new Date('2026-12-20T12:00:00Z')).conflict).toBe(false);
  });
});

describe('s10 duplicate review', () => {
  const p = (id: string, extra = {}) => ({ id, market: 'EG', nameEn: 'Sinan Ahmed Hassan', nameAr: 'سنان احمد', specialty: 'Dentistry', licenceAuthority: 'EMS', licenceNumber: '123', accountSub: null as string | null, ...extra });
  it('scores and never merges by itself', () => {
    expect(duplicateScore(p('1'), p('2', { licenceNumber: '123 ' }))).toEqual({ score: 100, signals: ['SAME_LICENCE'] });
    expect(duplicateScore(p('1'), p('2', { licenceNumber: '999' })).score).toBeGreaterThanOrEqual(60);
    expect(duplicateScore(p('1'), p('2', { licenceNumber: '999', nameEn: 'Mona Adel', nameAr: 'منى', specialty: 'Cardiology' })).score).toBeLessThan(60);
  });
  it('reviewer differs from opener, no cross-market merge, merge can be undone', () => {
    const base = { from: 'OPEN' as const, to: 'MERGED' as const, actor: 'r', openedBy: 'o', sameMarket: true };
    expect(duplicateDecisionError(base)).toBeNull();
    expect(duplicateDecisionError({ ...base, actor: 'o' })).toBe('SELF_REVIEW');
    expect(duplicateDecisionError({ ...base, sameMarket: false })).toBe('CROSS_MARKET_MERGE');
    expect(duplicateDecisionError({ ...base, from: 'MERGED', to: 'UNMERGED' })).toBeNull();
    expect(duplicateDecisionError({ ...base, from: 'MERGED', to: 'KEPT_SEPARATE' })).toBe('ILLEGAL_TRANSITION');
  });
});
