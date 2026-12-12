import { matchRecords, resolutionStateFromMatch } from '@kiorly/patient-identity';
import { grantCategories, resolveActing, validateGrantRequest, type DependantRow, type GrantRow } from './acting.core';

const now = new Date('2027-02-01T10:00:00Z');
const day = 86_400_000;
const dep = (o: Partial<DependantRow> = {}): DependantRow => ({ id: 'dep_1', guardianSub: 'sub_mum', expiresAt: new Date(now.getTime() + 400 * day), deletedAt: null, ...o });
const grant = (o: Partial<GrantRow> = {}): GrantRow => ({ id: 'g1', ownerSub: 'sub_dad', memberSub: 'sub_mum', status: 'ACTIVE', expiresAt: new Date(now.getTime() + 30 * day), revokedAt: null, scopes: ['VISITS', 'RESULTS'], ...o });

describe('acting for another person', () => {
  it('a guardian acts for their own dependant with the active-person indicator set', () => {
    const r = resolveActing('sub_mum', { dependantId: 'dep_1' }, { dependants: [dep()], grants: [] }, now);
    expect(r).toMatchObject({ allowed: true, relation: 'GUARDIAN', person: 'dep:dep_1', indicator: { relation: 'GUARDIAN', person: 'dep:dep_1' } });
  });

  it('another account cannot act for the dependant, and a deleted dependant is gone', () => {
    expect(resolveActing('sub_other', { dependantId: 'dep_1' }, { dependants: [dep()], grants: [] }, now).code).toBe('NOT_GUARDIAN');
    expect(resolveActing('sub_mum', { dependantId: 'dep_1' }, { dependants: [dep({ deletedAt: now })], grants: [] }, now).code).toBe('NOT_GUARDIAN');
  });

  it('age transition: at the age of majority the guardian is refused', () => {
    expect(resolveActing('sub_mum', { dependantId: 'dep_1' }, { dependants: [dep({ expiresAt: new Date(now.getTime() - 1) })], grants: [] }, now).code).toBe('DEPENDANT_AGE_OF_MAJORITY');
  });

  it('a delegate reads only the scopes of an accepted, unexpired, unrevoked grant', () => {
    const ok = resolveActing('sub_mum', { ownerSub: 'sub_dad' }, { dependants: [], grants: [grant()] }, now);
    expect(ok).toMatchObject({ allowed: true, relation: 'DELEGATE', person: 'sub:sub_dad' });
    expect([...ok.categories!].sort()).toEqual(['RESULTS', 'VISITS']);
  });

  it('revoked, expired, pending and unknown grants are all refused', () => {
    const d = (g: GrantRow[]) => resolveActing('sub_mum', { ownerSub: 'sub_dad' }, { dependants: [], grants: g }, now).code;
    expect(d([grant({ revokedAt: now })])).toBe('GRANT_REVOKED');
    expect(d([grant({ status: 'REVOKED' })])).toBe('GRANT_REVOKED');
    expect(d([grant({ expiresAt: new Date(now.getTime() - 1) })])).toBe('GRANT_EXPIRED');
    expect(d([grant({ status: 'PENDING' })])).toBe('GRANT_NOT_ACCEPTED');
    expect(d([])).toBe('GRANT_NOT_FOUND');
    expect(resolveActing('sub_x', { ownerSub: 'sub_dad' }, { dependants: [], grants: [grant()] }, now).code).toBe('GRANT_NOT_FOUND');
  });

  it('a grant without scopes keeps the N04 default and never includes results, imaging or prescriptions', () => {
    const c = grantCategories([]);
    expect([...c].sort()).toEqual(['CARE_PLANS', 'FOLLOW_UPS', 'RECEIPTS', 'VISITS']);
    expect(c.has('RESULTS')).toBe(false);
  });

  it('one person at a time: a request naming a dependant and an owner is refused', () => {
    expect(resolveActing('sub_mum', { dependantId: 'dep_1', ownerSub: 'sub_dad' }, { dependants: [dep()], grants: [grant()] }, now).code).toBe('AMBIGUOUS_PERSON');
  });

  it('no transitive access: acting for an owner never reaches the owner\'s dependants', () => {
    const r = resolveActing('sub_mum', { ownerSub: 'sub_dad' }, { dependants: [dep({ guardianSub: 'sub_dad' })], grants: [grant()] }, now);
    expect(r.person).toBe('sub:sub_dad');
  });

  it('grant requests need known scopes and a term of at most a year', () => {
    expect(validateGrantRequest(['VISITS'], 30)).toEqual({ ok: true, scopes: ['VISITS'] });
    expect(validateGrantRequest([], 30)).toMatchObject({ ok: false, code: 'SCOPES_REQUIRED' });
    expect(validateGrantRequest(['ALL'], 30)).toMatchObject({ ok: false, code: 'SCOPE_UNKNOWN' });
    expect(validateGrantRequest(['VISITS'], 366)).toMatchObject({ ok: false, code: 'DAYS_INVALID' });
  });
});

describe('shared family phone and similar names (T07): uncertain identity is never merged', () => {
  const phone = '+201001234567';
  const mum = { id: 'm', nameEn: 'Mona Hassan Ali', dob: '1988-04-02', sex: 'female' as const, mobileE164: phone, mobileVerified: true };
  const daughter = { id: 'd', nameEn: 'Mona Hassan Ali', dob: '2015-09-11', sex: 'female' as const, mobileE164: phone, mobileVerified: true };
  const similar = { id: 's', nameEn: 'Mona Hassan Aly', dob: '1988-04-02', sex: 'female' as const, mobileE164: '+201001112222', mobileVerified: true };

  it('the same name and the same household phone never produce a verified match', () => {
    const r = matchRecords(mum, daughter);
    expect(r.outcome).not.toBe('VERIFIED_EXISTING');
    expect(resolutionStateFromMatch(r.outcome)).not.toBe('VERIFIED_MATCH');
  });

  it('a near-identical name with the same birth date still needs a human, never an automatic link', () => {
    const r = matchRecords(mum, similar);
    expect(r.outcome).not.toBe('VERIFIED_EXISTING');
  });

  it('only an agreeing strong identifier verifies', () => {
    const a = { ...mum, nationalId: '28804020101234', nationalIdCountry: 'EG' };
    const b = { ...similar, nationalId: '28804020101234', nationalIdCountry: 'EG' };
    expect(matchRecords(a, b).outcome).toBe('VERIFIED_EXISTING');
  });
});
