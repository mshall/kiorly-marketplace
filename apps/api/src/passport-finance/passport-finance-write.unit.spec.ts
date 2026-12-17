import { allocatePayment, remainingFor, splitInstallments, validatePlanRequest, type PlanRequest } from './passport-finance-core';
import { applyVerification, eligibilityFor, mergeProviderRecord, type CoverageRecord } from './passport-coverage-core';

const NOW = new Date('2026-12-17T10:00:00Z');
const req = (o: Partial<PlanRequest> = {}): PlanRequest => ({ kind: 'INSTALLMENTS', currency: 'EGP', totalMinor: 100000, count: 3, firstDueAt: new Date('2026-12-17T00:00:00Z'), intervalDays: 30, ...o });

describe('validatePlanRequest', () => {
  it('accepts a plan due today (start of the UTC day), 3 instalments over 30 days', () => expect(validatePlanRequest(req(), NOW)).toEqual({ ok: true }));
  it.each([
    [{ firstDueAt: new Date('2026-12-16T23:59:59Z') }, 'DUE_IN_PAST'],
    [{ firstDueAt: new Date('2027-12-18T10:00:01Z') }, 'DUE_TOO_FAR'], // 365 days after NOW is 2027-12-17T10:00:00Z
    [{ totalMinor: 2 }, 'TOTAL_TOO_SMALL'], // 2 minor units cannot cover 3 instalments
    [{ totalMinor: 0 }, 'INVALID_TOTAL'],
    [{ totalMinor: 10.5 }, 'INVALID_TOTAL'],
    [{ count: 13 }, 'INVALID_COUNT'],
    [{ count: 1 }, 'COUNT_KIND_MISMATCH'], // INSTALLMENTS needs 2 or more
    [{ kind: 'INVOICE' as const }, 'COUNT_KIND_MISMATCH'], // an invoice is one payment
    [{ intervalDays: 0 }, 'INVALID_INTERVAL'],
    [{ intervalDays: 91 }, 'INVALID_INTERVAL'],
    [{ currency: 'egp' }, 'INVALID_CURRENCY'],
  ])('refuses %j with %s', (o, code) => expect(validatePlanRequest(req(o as Partial<PlanRequest>), NOW)).toEqual({ ok: false, code }));
  it('an invoice and a deposit plan are one payment each', () => {
    expect(validatePlanRequest(req({ kind: 'INVOICE', count: 1 }), NOW)).toEqual({ ok: true });
    expect(validatePlanRequest(req({ kind: 'DEPOSIT_PLAN', count: 1 }), NOW)).toEqual({ ok: true });
  });
});

describe('remainingFor (the amount a payment link for one instalment asks for)', () => {
  // 100000 in 3 = 33334 + 33333 + 33333; net paid 75000 applied oldest first = 33334 + 33333 + 8333
  const base = splitInstallments(100000, 3, new Date('2026-12-17'), 30).map((i) => ({ seq: i.seq, amountMinor: i.amountMinor, paidMinor: 0 }));
  for (const a of allocatePayment(base, 75000).allocations) base.find((b) => b.seq === a.seq)!.paidMinor = a.appliedMinor;
  it('paid instalments ask for nothing, the partly paid one for its remainder, and the remainders add up to the plan outstanding (25000)', () => {
    expect([1, 2, 3].map((s) => remainingFor(base, s))).toEqual([0, 0, 25000]);
    expect(base.reduce((s, i) => s + i.amountMinor - i.paidMinor, 0)).toBe(25000);
  });
  it('an unknown instalment is null', () => expect(remainingFor(base, 4)).toBeNull());
});

const row = (o: Partial<CoverageRecord> = {}): CoverageRecord => ({
  id: 'cv_1', holderSub: 'sub_p', dependantId: null, insurerName: 'MedNet', planName: 'Gold', networkName: 'MedNet Gold', source: 'PATIENT_ENTERED', recordedAt: new Date('2026-12-01'),
  verifiedAt: null, validFrom: new Date('2026-01-01'), validUntil: new Date('2027-12-31'), benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 15000 }], approvals: [], claimRefs: [], ...o,
});

describe('mergeProviderRecord', () => {
  it('patient-entered becomes provider-recorded, never verified', () => {
    const r = mergeProviderRecord(row(), { insurerName: 'MedNet' });
    expect(r).toMatchObject({ source: 'PROVIDER_RECORDED', verifiedAt: null, verificationReset: false });
  });
  it('a new row from a provider is provider-recorded', () => expect(mergeProviderRecord(null, { insurerName: ' Axa ' })).toMatchObject({ insurerName: 'Axa', source: 'PROVIDER_RECORDED', benefits: [], claimRefs: [] }));
  it('verified stays verified when the provider only adds an approval and a claim reference', () => {
    const v = row({ source: 'VERIFIED', verifiedAt: new Date('2026-12-10') });
    const r = mergeProviderRecord(v, { insurerName: 'mednet', approvals: [{ ref: 'AP-1', serviceCode: 'DENTAL_EXAM', status: 'APPROVED', decidedAt: new Date('2026-12-12') }], claimRefs: ['C1'] });
    expect(r).toMatchObject({ source: 'VERIFIED', verificationReset: false }); expect(r.verifiedAt).toEqual(new Date('2026-12-10')); expect(r.approvals).toHaveLength(1); expect(r.claimRefs).toEqual(['C1']);
  });
  it.each([
    ['validity end', { validUntil: new Date('2028-12-31') }],
    ['network', { networkName: 'MedNet Silver' }],
    ['benefits', { benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 0 }] }],
    ['insurer', { insurerName: 'Axa' }],
  ])('verified drops to provider-recorded when the provider changes the %s', (_n, change) => {
    const r = mergeProviderRecord(row({ source: 'VERIFIED', verifiedAt: new Date('2026-12-10') }), { insurerName: 'MedNet', ...change });
    expect(r).toMatchObject({ source: 'PROVIDER_RECORDED', verifiedAt: null, verificationReset: true });
  });
  it('approvals merge by reference (newer wins) and claim references are a set: 2 approvals, 3 claims', () => {
    const e = row({ approvals: [{ ref: 'AP-1', serviceCode: 'DENTAL_EXAM', status: 'PENDING', decidedAt: null }], claimRefs: ['C1', 'C2'] });
    const r = mergeProviderRecord(e, { insurerName: 'MedNet', approvals: [{ ref: 'AP-1', serviceCode: 'DENTAL_EXAM', status: 'APPROVED', decidedAt: new Date('2026-12-12') }, { ref: 'AP-2', serviceCode: 'X', status: 'DENIED', decidedAt: new Date('2026-12-13') }], claimRefs: ['C2', 'C3'] });
    expect(r.approvals.map((a) => `${a.ref}:${a.status}`)).toEqual(['AP-1:APPROVED', 'AP-2:DENIED']); expect(r.claimRefs).toEqual(['C1', 'C2', 'C3']);
  });
});

describe('applyVerification', () => {
  const v = (o = {}) => ({ insurerRef: 'MN-778', verifiedAt: new Date('2026-12-10T08:00:00Z'), insurerName: 'MedNet', decision: 'ACTIVE' as const, ...o });
  it('refuses a missing reference, another insurer and a future answer', () => {
    expect(applyVerification(row(), v({ insurerRef: ' ' }), NOW)).toEqual({ ok: false, code: 'INSURER_REF_REQUIRED' });
    expect(applyVerification(row(), v({ insurerName: 'Axa' }), NOW)).toEqual({ ok: false, code: 'INSURER_MISMATCH' });
    expect(applyVerification(row(), v({ verifiedAt: new Date('2026-12-17T10:00:01Z') }), NOW)).toEqual({ ok: false, code: 'VERIFIED_IN_FUTURE' });
  });
  it('active: the insurer terms replace the stated ones and the source is VERIFIED with its time', () => {
    const r = applyVerification(row({ source: 'PROVIDER_RECORDED' }), v({ planName: 'Platinum', validUntil: new Date('2027-06-30'), benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 5000 }] }), NOW);
    expect(r).toMatchObject({ ok: true, result: { source: 'VERIFIED', planName: 'Platinum' } });
    if (r.ok) { expect(r.result.verifiedAt).toEqual(new Date('2026-12-10T08:00:00Z')); expect(r.result.validUntil).toEqual(new Date('2027-06-30')); expect(r.result.benefits[0].copayMinor).toBe(5000); }
  });
  it('inactive: valid-until becomes the day before the answer (2026-12-09), so it is EXPIRED today and eligibility says so', () => {
    const r = applyVerification(row(), v({ decision: 'INACTIVE' }), NOW);
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.result.validUntil).toEqual(new Date('2026-12-09T00:00:00Z'));
    expect(eligibilityFor({ ...row(), ...r.result, id: 'cv_1', holderSub: 'sub_p', dependantId: null, recordedAt: new Date('2026-12-01') }, { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('EXPIRED');
  });
  it('inactive never extends a policy that already ended earlier (2026-06-30 stays)', () => {
    const r = applyVerification(row({ validUntil: new Date('2026-06-30') }), v({ decision: 'INACTIVE' }), NOW);
    expect(r.ok && r.result.validUntil).toEqual(new Date('2026-06-30'));
  });
  it('active and verified now reads APPROVED with the insurer copay and still never promises reimbursement', () => {
    const r = applyVerification(row(), v({ validUntil: new Date('2027-12-31') }), NOW); if (!r.ok) throw new Error('x');
    expect(eligibilityFor({ ...row(), ...r.result }, { dependantId: null }, 'DENTAL_EXAM', NOW)).toMatchObject({ outcome: 'APPROVED', expectedCopayMinor: 15000, reimbursementPromised: false });
  });
});
