import { accessAllowed, applyChoice, custodianMay, custodyApproved, custodyPlanErrors, defaultAfterDeadline, dueNow, mayBecomeEffective, mayContact, patientListTransfer, planTasks, canMoveTransition, type CustodyPlan } from './provider-transition-core';

const eff = new Date('2026-12-31T00:00:00Z');
describe('s12 offboarding', () => {
  it('former access ends exactly at the effective instant and a cancelled transition ends nothing', () => {
    expect(accessAllowed({ state: 'SCHEDULED', effectiveAt: eff }, new Date('2026-12-30T23:59:59Z'))).toBe(true);
    expect(accessAllowed({ state: 'SCHEDULED', effectiveAt: eff }, eff)).toBe(false);
    expect(accessAllowed({ state: 'EFFECTIVE', effectiveAt: eff }, new Date('2026-12-01'))).toBe(false);
    expect(accessAllowed({ state: 'CANCELLED', effectiveAt: eff }, new Date('2027-02-01'))).toBe(true);
    expect(dueNow({ state: 'SCHEDULED', effectiveAt: eff }, eff)).toBe(true);
    expect(canMoveTransition('EFFECTIVE', 'SCHEDULED')).toBe(false);
  });
  const facts = {
    appointments: [{ id: 'a2', patientSub: 'p2', startsAt: new Date('2027-01-10T09:00:00Z'), paid: true }, { id: 'a1', patientSub: 'p1', startsAt: new Date('2027-01-02T09:00:00Z'), paid: false }, { id: 'old', patientSub: 'p3', startsAt: new Date('2026-12-20T09:00:00Z'), paid: true }],
    unfinishedReports: [{ id: 'r1', authorId: 'prac1' }], assignments: [{ id: 'as1', kind: 'ON_CALL' }], outstandingRefunds: [{ id: 'rf1', patientSub: 'p9', amountMinor: 25000, currency: 'EGP' }],
  };
  it('plans one task per item, patients decide, authorship and refund amounts are preserved, earlier appointments are not touched', () => {
    const t = planTasks(facts, eff);
    expect(t.map((x) => `${x.kind}:${x.ref}`)).toEqual(['APPOINTMENT:a1', 'APPOINTMENT:a2', 'UNFINISHED_REPORT:r1', 'ASSIGNMENT:as1', 'REFUND:rf1']);
    expect(t[0]).toMatchObject({ owner: 'PATIENT', deadline: new Date('2027-01-01T09:00:00Z') });
    expect(planTasks({ ...facts, appointments: [{ id: 'x', patientSub: 'p', startsAt: new Date('2026-12-31T08:00:00Z'), paid: false }] }, eff)[0].deadline).toEqual(eff);
    expect(t[1].deadline).toEqual(new Date('2027-01-09T09:00:00Z'));
    expect(t[2].detail).toMatchObject({ authorId: 'prac1', authorshipPreserved: true });
    expect(t[4].detail).toMatchObject({ amountMinor: 25000, originalAmountPreserved: true });
  });
  it('choices are validated, a replacement is never taken without being offered, silence cancels with refund and never moves', () => {
    const task = { kind: 'APPOINTMENT' as const, state: 'OPEN' as const, options: ['CANCEL_WITH_REFUND', 'ACCEPT_OFFERED_REPLACEMENT'] };
    expect(applyChoice(task, 'CANCEL_WITH_REFUND', null)).toEqual({ ok: true, next: 'PATIENT_CHOSE' });
    expect(applyChoice(task, 'ACCEPT_OFFERED_REPLACEMENT', null)).toEqual({ ok: false, reason: 'NO_REPLACEMENT_OFFERED' });
    expect(applyChoice(task, 'HACK', null)).toEqual({ ok: false, reason: 'CHOICE_NOT_OFFERED' });
    expect(applyChoice({ ...task, state: 'RESOLVED' as never }, 'CANCEL_WITH_REFUND', null)).toEqual({ ok: false, reason: 'ALREADY_DECIDED' });
    expect(applyChoice({ ...task, kind: 'REFUND' as never }, 'SETTLE', null).ok).toBe(false);
    expect(defaultAfterDeadline({ kind: 'APPOINTMENT', state: 'OPEN', deadline: eff }, eff)).toBe('DEFAULTED_CANCELLED');
    expect(defaultAfterDeadline({ kind: 'APPOINTMENT', state: 'PATIENT_CHOSE', deadline: eff }, eff)).toBeNull();
    expect(defaultAfterDeadline({ kind: 'REPORT' as never, state: 'OPEN', deadline: eff }, eff)).toBeNull();
  });
  it('no unauthorised solicitation and no patient-list movement', () => {
    expect(mayContact({ purpose: 'APPOINTMENT_CHANGE_NOTICE', sender: 'FACILITY', patientInitiated: false }).allow).toBe(true);
    expect(mayContact({ purpose: 'CHOICE_OFFER', sender: 'DEPARTED_PRACTITIONER', patientInitiated: false })).toEqual({ allow: false, reason: 'SENDER_NOT_PERMITTED_AFTER_DEPARTURE' });
    expect(mayContact({ purpose: 'SOLICITATION', sender: 'NEW_EMPLOYER', patientInitiated: false }).allow).toBe(false);
    expect(mayContact({ purpose: 'MARKETING', sender: 'FACILITY', patientInitiated: true }).allow).toBe(false);
    expect(mayContact({ purpose: 'CHOICE_OFFER', sender: 'NEW_EMPLOYER', patientInitiated: true }).allow).toBe(true);
    expect(patientListTransfer()).toEqual({ allow: false, reason: 'NO_AUTOMATIC_MOVEMENT' });
  });
});

describe('s12 closure custody', () => {
  const plan = (o: Partial<CustodyPlan> = {}): CustodyPlan => ({ custodianOrgId: 'org-c', retentionYears: 10, recordRequestChannel: 'portal', exportPolicy: 'patient export within 30 days', supportContact: 'help@example.test', continuityPlan: 'nearby branches listed', submittedBy: 'sub', reviewers: [{ actor: 'r1', decision: 'APPROVE' }, { actor: 'r2', decision: 'APPROVE' }], ...o });
  it('requires every element and the market minimum', () => {
    expect(custodyPlanErrors(plan(), 5)).toEqual([]);
    expect(custodyPlanErrors(plan({ retentionYears: 3, custodianOrgId: null, continuityPlan: ' ' }), 5)).toEqual(['CUSTODIAN_REQUIRED', 'RETENTION_BELOW_MARKET_MINIMUM', 'CONTINUITY_PLAN_REQUIRED']);
  });
  it('approval needs two distinct non-submitter reviewers and no rejection', () => {
    expect(custodyApproved(plan())).toBe(true);
    expect(custodyApproved(plan({ reviewers: [{ actor: 'r1', decision: 'APPROVE' }, { actor: 'r1', decision: 'APPROVE' }] }))).toBe(false);
    expect(custodyApproved(plan({ reviewers: [{ actor: 'sub', decision: 'APPROVE' }, { actor: 'r2', decision: 'APPROVE' }] }))).toBe(false);
    expect(custodyApproved(plan({ reviewers: [...plan().reviewers, { actor: 'r3', decision: 'REJECT' }] }))).toBe(false);
  });
  it('a closure cannot take effect without an approved plan and settled refunds; a departure needs no plan', () => {
    expect(mayBecomeEffective('BRANCH_CLOSURE', null, [], 5).reasons).toEqual(['CUSTODY_PLAN_MISSING']);
    expect(mayBecomeEffective('INSTITUTION_CLOSURE', plan({ reviewers: [] }), [], 5).reasons).toEqual(['CUSTODY_PLAN_NOT_APPROVED']);
    expect(mayBecomeEffective('INSTITUTION_CLOSURE', plan(), [{ kind: 'REFUND', state: 'OPEN' }], 5).reasons).toEqual(['REFUNDS_OUTSTANDING']);
    expect(mayBecomeEffective('INSTITUTION_CLOSURE', plan(), [], 5).ok).toBe(true);
    expect(mayBecomeEffective('PRACTITIONER_DEPARTURE', null, [], 5).ok).toBe(true);
  });
  it('custodians fulfil requests; they have no routine read action', () => {
    expect(custodianMay('FULFIL_RECORD_REQUEST')).toBe(true);
    expect(custodianMay('READ_CLINICAL')).toBe(false);
    expect(custodianMay('REUSE_FOR_MARKETING')).toBe(false);
  });
});
