import { allocatePayment, planTotals, projectPlan, reconcilePlan, refundDecision, splitInstallments, type PaymentFact, type PlanRecord, type RefundFact } from './passport-finance-core';
import { applyNetworkFilter, coverageStatus, eligibilityFor, networkFilterFor, type CoverageRecord } from './passport-coverage-core';

// Every expected number below was calculated by hand (EGP, minor units: 100000 = EGP 1,000.00), independently of the code under test.

const plan: PlanRecord = {
  id: 'pl_1', sellerOrgId: 'org_noor', sellerName: 'Al Noor Clinic', patientSub: 'sub_patient', payerSub: 'sub_family', forName: 'Salma',
  currency: 'EGP', totalMinor: 100000, kind: 'INSTALLMENTS', status: 'ISSUED', serviceLabel: 'Orthodontic plan stage 1', createdAt: new Date('2026-12-01T00:00:00Z'),
};

// One collection: a captured payment by the family payer, a captured payment paid partly with credit then partly refunded, and a delayed charge still pending.
const pay1: PaymentFact = { id: 'pay_1', status: 'CAPTURED', amountMinor: 50000, refundedMinor: 0, currency: 'EGP' };
const pay2: PaymentFact = { id: 'pay_2', status: 'PARTIALLY_REFUNDED', amountMinor: 30000, rewardMinor: 5000, refundedMinor: 10000, currency: 'EGP' };
const pay3: PaymentFact = { id: 'pay_3', status: 'CREATED', amountMinor: 20000, refundedMinor: 0, currency: 'EGP' };
const refund2: RefundFact = { id: 'rf_1', paymentId: 'pay_2', amountMinor: 10000, status: 'SETTLED' };

describe('splitInstallments', () => {
  it('adds up to the exact total and spreads the remainder over the first instalments', () => {
    const rows = splitInstallments(100000, 3, new Date('2026-12-01T00:00:00Z'), 30);
    expect(rows.map((r) => r.amountMinor)).toEqual([33334, 33333, 33333]); // 33334 + 33333 + 33333 = 100000
    expect(rows.reduce((s, r) => s + r.amountMinor, 0)).toBe(100000);
    expect(rows[1].dueAt.toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });
  it('rejects fractions and absurd counts', () => {
    expect(() => splitInstallments(1000.5, 3, new Date(), 30)).toThrow();
    expect(() => splitInstallments(1000, 0, new Date(), 30)).toThrow();
  });
});

describe('allocatePayment (partial and split payment)', () => {
  const inst = [{ seq: 1, amountMinor: 33334, paidMinor: 0 }, { seq: 2, amountMinor: 33333, paidMinor: 0 }, { seq: 3, amountMinor: 33333, paidMinor: 0 }];
  it('a partial payment fills the oldest instalment first: 33334 + 16666 = 50000', () => {
    expect(allocatePayment(inst, 50000)).toEqual({ allocations: [{ seq: 1, appliedMinor: 33334 }, { seq: 2, appliedMinor: 16666 }], unallocatedMinor: 0 });
  });
  it('an overpayment keeps the extra visible instead of dropping it', () => {
    expect(allocatePayment(inst, 100001).unallocatedMinor).toBe(1);
  });
  it('skips an already paid instalment', () => {
    expect(allocatePayment([{ seq: 1, amountMinor: 33334, paidMinor: 33334 }, ...inst.slice(1)], 1000).allocations).toEqual([{ seq: 2, appliedMinor: 1000 }]);
  });
});

describe('planTotals: one collection, exact totals', () => {
  it('paid 50000 + (30000 + 5000 credit) = 85000; refunded 10000; net 75000; pending 20000; outstanding 100000 - 75000 = 25000', () => {
    const t = planTotals(plan, [pay1, pay2, pay3]);
    expect(t).toMatchObject({ paidMinor: 85000, refundedMinor: 10000, netPaidMinor: 75000, pendingMinor: 20000, outstandingMinor: 25000, state: 'PARTIAL' });
  });
  it('a delayed charge alone shows PENDING and does not reduce what is owed', () => {
    expect(planTotals(plan, [pay3])).toMatchObject({ pendingMinor: 20000, netPaidMinor: 0, outstandingMinor: 100000, state: 'PENDING' });
  });
  it('a failed charge counts for nothing', () => {
    expect(planTotals(plan, [{ ...pay1, status: 'FAILED' }])).toMatchObject({ paidMinor: 0, state: 'UNPAID', outstandingMinor: 100000 });
  });
  it('paid in full, and overpaid', () => {
    expect(planTotals(plan, [{ ...pay1, amountMinor: 100000 }]).state).toBe('PAID');
    expect(planTotals(plan, [{ ...pay1, amountMinor: 100001 }])).toMatchObject({ state: 'OVERPAID', outstandingMinor: 0 });
  });
  it('a quote is not a debt', () => {
    expect(planTotals({ ...plan, status: 'QUOTE' }, [])).toMatchObject({ state: 'QUOTE' });
  });
  it('ignores payments in another currency', () => {
    expect(planTotals(plan, [{ ...pay1, currency: 'SAR' }]).paidMinor).toBe(0);
  });
});

describe('reconcilePlan', () => {
  it('balances exactly: collected 85000 - settled refunds 10000 = net 75000', () => {
    const r = reconcilePlan(plan, [pay1, pay2, pay3], [refund2]);
    expect(r).toEqual({ balanced: true, differences: [], collectedOnceMinor: 85000 });
  });
  it('a duplicated payment row is named and not counted twice', () => {
    const r = reconcilePlan(plan, [pay1, pay1, pay2], [refund2]);
    expect(r.balanced).toBe(false);
    expect(r.differences).toContainEqual({ code: 'DUPLICATE_PAYMENT_ROW', expectedMinor: 0, actualMinor: 50000 });
    expect(r.collectedOnceMinor).toBe(85000);
  });
  it('a refund recorded on the payment but absent from the journal is a difference of exactly that amount', () => {
    const r = reconcilePlan(plan, [pay1, pay2], []);
    expect(r.differences).toContainEqual({ code: 'REFUND_MISMATCH:pay_2', expectedMinor: 0, actualMinor: 10000 });
  });
  it('a refund larger than the charge is flagged', () => {
    const r = reconcilePlan(plan, [{ ...pay2, refundedMinor: 30001 }], [{ ...refund2, amountMinor: 30001 }]);
    expect(r.differences.map((d) => d.code)).toContain('REFUND_EXCEEDS_CHARGE:pay_2');
  });
});

describe('refundDecision: refund after discovery is paused', () => {
  it('allows the same refund whether or not discovery is paused (only the payment decides)', () => {
    const running = refundDecision(pay2, [refund2], 20000, { discoveryPaused: false });
    const paused = refundDecision(pay2, [refund2], 20000, { discoveryPaused: true });
    expect(paused).toEqual(running);
    expect(paused).toEqual({ allowed: true, maxMinor: 20000, reason: 'OK' }); // 30000 charge - 10000 refunded = 20000
  });
  it('counts a refund still in flight and refuses an amount above what is left', () => {
    const inflight: RefundFact = { id: 'rf_2', paymentId: 'pay_2', amountMinor: 5000, status: 'REQUESTED' };
    expect(refundDecision(pay2, [refund2, inflight], 15001, { discoveryPaused: true })).toEqual({ allowed: false, maxMinor: 15000, reason: 'AMOUNT_EXCEEDS_REFUNDABLE' });
    expect(refundDecision(pay2, [refund2, inflight], 15000).allowed).toBe(true);
  });
  it('a failed refund frees the amount; an unpaid payment has nothing to refund', () => {
    expect(refundDecision(pay1, [{ id: 'rf_x', paymentId: 'pay_1', amountMinor: 50000, status: 'FAILED' }], 50000).allowed).toBe(true);
    expect(refundDecision(pay3, [], 100)).toEqual({ allowed: false, maxMinor: 0, reason: 'NOT_CAPTURED' });
  });
  it('rejects zero and negative amounts', () => {
    expect(refundDecision(pay1, [], 0).reason).toBe('INVALID_AMOUNT');
  });
});

describe('projectPlan: family payer with no clinical access', () => {
  it('the patient sees the service; the payer sees the money, the seller and who it is for, not what the care was', () => {
    const asPatient = projectPlan(plan, [pay1], 'sub_patient')!;
    const asPayer = projectPlan(plan, [pay1], 'sub_family')!;
    expect(asPatient.viewer).toBe('PATIENT');
    expect(asPatient.serviceLabel).toBe('Orthodontic plan stage 1');
    expect(asPayer.viewer).toBe('PAYER');
    expect('serviceLabel' in asPayer).toBe(false);
    expect(JSON.stringify(asPayer)).not.toContain('Orthodontic');
    expect(asPayer.totals.netPaidMinor).toBe(50000);
  });
  it('a stranger gets nothing, so the caller answers 404', () => {
    expect(projectPlan(plan, [pay1], 'sub_other')).toBeNull();
  });
});

// ───────── section 16 ─────────

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const NOW = day('2026-12-17');
const cov = (over: Partial<CoverageRecord> = {}): CoverageRecord => ({
  id: 'cv_1', holderSub: 'sub_patient', dependantId: null, insurerName: 'MedNet', planName: 'Gold', networkName: 'MedNet Gold Network', source: 'VERIFIED',
  recordedAt: day('2026-12-01'), verifiedAt: day('2026-12-10'), validFrom: day('2026-01-01'), validUntil: day('2026-12-31'),
  benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 15000 }, { serviceCode: 'ORTHO', covered: false }],
  approvals: [], claimRefs: [], ...over,
});

describe('coverage: expired card, denied coverage, dependent-specific benefits', () => {
  it('expired card: valid until yesterday', () => {
    const c = cov({ validUntil: day('2026-12-16') });
    expect(coverageStatus(c, NOW)).toBe('EXPIRED');
    expect(eligibilityFor(c, { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('EXPIRED');
  });
  it('the last valid day still counts', () => {
    expect(coverageStatus(cov({ validUntil: day('2026-12-17') }), new Date('2026-12-17T23:00:00Z'))).toBe('ACTIVE');
  });
  it('denied coverage: a denial on file beats a generic benefit', () => {
    const c = cov({ approvals: [{ ref: 'AP-1', serviceCode: 'DENTAL_EXAM', status: 'DENIED', decidedAt: day('2026-12-12') }] });
    expect(eligibilityFor(c, { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('DENIED');
  });
  it('a service the plan does not list is not covered; a covered one carries the stated copay and never a promise', () => {
    const ok = eligibilityFor(cov(), { dependantId: null }, 'DENTAL_EXAM', NOW);
    expect(ok).toMatchObject({ outcome: 'APPROVED', expectedCopayMinor: 15000, reimbursementPromised: false });
    expect(eligibilityFor(cov(), { dependantId: null }, 'ORTHO', NOW).outcome).toBe('NOT_COVERED_BY_PLAN');
    expect(eligibilityFor(cov(), { dependantId: null }, 'SURGERY', NOW).expectedCopayMinor).toBeNull();
  });
  it('dependent-specific: the holder row never covers a child, and the child row never covers the holder', () => {
    const holder = cov();
    const child = cov({ id: 'cv_2', dependantId: 'dep_child', benefits: [{ serviceCode: 'DENTAL_EXAM', covered: true, copayMinor: 5000 }] });
    expect(eligibilityFor(holder, { dependantId: 'dep_child' }, 'DENTAL_EXAM', NOW).outcome).toBe('WRONG_PERSON');
    expect(eligibilityFor(child, { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('WRONG_PERSON');
    expect(eligibilityFor(child, { dependantId: 'dep_child' }, 'DENTAL_EXAM', NOW)).toMatchObject({ outcome: 'APPROVED', expectedCopayMinor: 5000 });
  });
  it('patient-entered and desk-recorded coverage stay UNVERIFIED whatever the benefit list says', () => {
    expect(eligibilityFor(cov({ source: 'PATIENT_ENTERED', verifiedAt: null }), { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('UNVERIFIED');
    expect(eligibilityFor(cov({ source: 'PROVIDER_RECORDED', verifiedAt: null }), { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('UNVERIFIED');
  });
  it('a pending approval is not an approval', () => {
    const c = cov({ approvals: [{ ref: 'AP-2', serviceCode: 'DENTAL_EXAM', status: 'PENDING', decidedAt: null }] });
    expect(eligibilityFor(c, { dependantId: null }, 'DENTAL_EXAM', NOW).outcome).toBe('PENDING_APPROVAL');
  });
  it('carries the source and the time the evidence is from', () => {
    expect(eligibilityFor(cov(), { dependantId: null }, 'DENTAL_EXAM', NOW).basis).toEqual({ source: 'VERIFIED', asOf: day('2026-12-10') });
    expect(eligibilityFor(cov({ source: 'PATIENT_ENTERED', verifiedAt: null }), { dependantId: null }, 'X', NOW).basis).toEqual({ source: 'PATIENT_ENTERED', asOf: day('2026-12-01') });
  });
});

describe('approved network filter', () => {
  it('the filter holds the network name only, no personal document or number', () => {
    const f = networkFilterFor({ ...cov(), ...{ cardMediaKey: 'secret/card.jpg', memberNumber: '1234567890' } } as CoverageRecord);
    expect(f).toEqual({ networkName: 'MedNet Gold Network' });
    expect(JSON.stringify(f)).not.toMatch(/card|1234567890|member/i);
  });
  it('lists network membership without promising reimbursement; no network means nothing matches', () => {
    const providers = [{ id: 'p1', networks: ['medNet gold network'] }, { id: 'p2', networks: ['Other'] }];
    expect(applyNetworkFilter(providers, networkFilterFor(cov()))).toEqual([
      { providerId: 'p1', inNetwork: true, reimbursementPromised: false },
      { providerId: 'p2', inNetwork: false, reimbursementPromised: false },
    ]);
    expect(applyNetworkFilter(providers, networkFilterFor(cov({ networkName: null }))).every((r) => !r.inNetwork)).toBe(true);
  });
});
