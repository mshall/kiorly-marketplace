import { REQUEST_STATES } from '../passport-care/passport-care-public';
import {
  ACTORS, PARENT_STATE_MAP, REFERRAL_STATES, TABLE, decideCallback, orderKey, overdue, ownerOfState, planBilling, planReferralMove, planWithdrawal, recipientMayRead,
  type ReferralFacts, type ReferralState,
} from './referral-core';

const base = (o: Partial<ReferralFacts> = {}): ReferralFacts => ({
  state: 'ISSUED', consentActive: true, priorRecipients: [], proposedRecipient: 'org-b', started: false, deliveredRevision: 0, route: 'PARTICIPATING', issuerOrgId: 'org-a',
  selection: { selectedBy: 'PATIENT', patientConfirmed: true, financialInterest: false, disclosed: false }, ...o,
});
const T = (s: string) => new Date(s);

describe('s13 table', () => {
  it('has all 16 states, every state has an entry, every edge target exists, terminals have no edges', () => {
    expect(REFERRAL_STATES).toHaveLength(16);
    for (const s of REFERRAL_STATES) { expect(TABLE[s]).toBeDefined(); for (const e of TABLE[s]) { expect(REFERRAL_STATES).toContain(e.to); expect(e.actors.length).toBeGreaterThan(0); } }
    for (const s of ['CLOSED', 'EXPIRED', 'CANCELED'] as const) expect(TABLE[s]).toEqual([]);
  });
  it('every ps-05 parent state maps to a V2 state', () => { for (const p of REQUEST_STATES) expect(REFERRAL_STATES).toContain(PARENT_STATE_MAP[p]); });
  it('only the issuing clinician can acknowledge; only transport or the patient (carried route) can deliver; nobody else', () => {
    for (const s of REFERRAL_STATES) for (const e of TABLE[s]) {
      if (e.to === 'ACKNOWLEDGED') expect(e.actors).toEqual(['ISSUER_CLINICIAN']);
      if (e.to === 'DELIVERED') expect(e.actors.sort()).toEqual(['PATIENT', 'TRANSPORT']);
    }
  });
  it('exhaustive: for each state x target x actor the result is ok only when the table says so', () => {
    for (const s of REFERRAL_STATES) for (const to of REFERRAL_STATES) for (const a of ACTORS) {
      const r = planReferralMove(base({ state: s, ackBy: { clinicianId: 'c', organisationId: 'org-a' }, followUpDecision: 'NONE_NEEDED', deliveryEvidence: { kind: 'TRANSPORT_RECEIPT', id: 'r1' }, newRevision: 2, deliveredRevision: 1 }), to, a);
      const edge = TABLE[s].find((e) => e.to === to);
      if (r.ok) expect(edge?.actors).toContain(a);
      if (!edge || !edge.actors.includes(a)) expect(r.ok).toBe(false);
    }
  });
});

describe('s13 happy path with guards', () => {
  it('walks ISSUED to CLOSED', () => {
    const seq: [ReferralState, ReferralState, Parameters<typeof planReferralMove>[2], Partial<ReferralFacts>][] = [
      ['ISSUED', 'SHARED', 'PATIENT', {}], ['SHARED', 'VIEWED', 'RECIPIENT', {}], ['VIEWED', 'ACCEPTED', 'RECIPIENT', {}], ['ACCEPTED', 'SCHEDULED', 'RECIPIENT', {}], ['SCHEDULED', 'IN_PROGRESS', 'RECIPIENT', {}],
      ['IN_PROGRESS', 'COMPLETED', 'RECIPIENT', {}], ['COMPLETED', 'RESULT_AVAILABLE', 'RECIPIENT', {}],
      ['RESULT_AVAILABLE', 'DELIVERED', 'TRANSPORT', { deliveryEvidence: { kind: 'TRANSPORT_RECEIPT', id: 'x' } }],
      ['DELIVERED', 'ACKNOWLEDGED', 'ISSUER_CLINICIAN', { ackBy: { clinicianId: 'c1', organisationId: 'org-a' } }],
      ['ACKNOWLEDGED', 'CLOSED', 'ISSUER_STAFF', { followUpDecision: 'NONE_NEEDED' }],
    ];
    for (const [from, to, actor, o] of seq) expect(planReferralMove(base({ state: from, ...o }), to, actor).ok).toBe(true);
  });
  it('delivery receipt does not acknowledge: RESULT_AVAILABLE cannot jump to ACKNOWLEDGED, and a non-professional or a clinician of another organisation cannot acknowledge', () => {
    expect(planReferralMove(base({ state: 'RESULT_AVAILABLE', ackBy: { clinicianId: 'c', organisationId: 'org-a' } }), 'ACKNOWLEDGED', 'ISSUER_CLINICIAN')).toEqual({ ok: false, code: 'ILLEGAL_TRANSITION' });
    expect(planReferralMove(base({ state: 'DELIVERED' }), 'ACKNOWLEDGED', 'ISSUER_STAFF')).toEqual({ ok: false, code: 'ACK_REQUIRES_PROFESSIONAL' });
    expect(planReferralMove(base({ state: 'DELIVERED', ackBy: { clinicianId: 'c', organisationId: 'org-z' } }), 'ACKNOWLEDGED', 'ISSUER_CLINICIAN')).toEqual({ ok: false, code: 'ACK_REQUIRES_PROFESSIONAL' });
  });
  it('delivery needs evidence; a patient confirmation counts only on a patient-carried route', () => {
    expect(planReferralMove(base({ state: 'RESULT_AVAILABLE' }), 'DELIVERED', 'TRANSPORT')).toEqual({ ok: false, code: 'DELIVERY_EVIDENCE_REQUIRED' });
    expect(planReferralMove(base({ state: 'RESULT_AVAILABLE', deliveryEvidence: { kind: 'PATIENT_CONFIRMATION' } }), 'DELIVERED', 'PATIENT')).toEqual({ ok: false, code: 'DELIVERY_EVIDENCE_REQUIRED' });
    expect(planReferralMove(base({ state: 'RESULT_AVAILABLE', route: 'PATIENT_CARRIED', deliveryEvidence: { kind: 'PATIENT_CONFIRMATION' } }), 'DELIVERED', 'PATIENT').ok).toBe(true);
  });
  it('closing needs a follow-up decision', () => {
    expect(planReferralMove(base({ state: 'ACKNOWLEDGED' }), 'CLOSED', 'ISSUER_CLINICIAN')).toEqual({ ok: false, code: 'FOLLOW_UP_DECISION_REQUIRED' });
  });
  it('terminal states refuse everything', () => { expect(planReferralMove(base({ state: 'CLOSED' }), 'CANCELED', 'PATIENT')).toEqual({ ok: false, code: 'ALREADY_TERMINAL' }); });
});

describe('s13 refusal, re-routing, hidden steering', () => {
  it('refusal then re-route to a NEW recipient chosen by the patient; the refused recipient cannot be tried again', () => {
    expect(planReferralMove(base({ state: 'VIEWED' }), 'REJECTED', 'RECIPIENT').ok).toBe(true);
    expect(planReferralMove(base({ state: 'REJECTED' }), 'REASSIGNED', 'PATIENT').ok).toBe(true);
    expect(planReferralMove(base({ state: 'REASSIGNED', priorRecipients: ['org-b'], proposedRecipient: 'org-b' }), 'SHARED', 'PATIENT')).toEqual({ ok: false, code: 'RECIPIENT_ALREADY_TRIED' });
    expect(planReferralMove(base({ state: 'REASSIGNED', priorRecipients: ['org-b'], proposedRecipient: 'org-c' }), 'SHARED', 'PATIENT').ok).toBe(true);
  });
  it('re-routing after work started is refused (no double work, no double billing)', () => {
    expect(planReferralMove(base({ state: 'SCHEDULED', started: true }), 'REASSIGNED', 'PATIENT')).toEqual({ ok: false, code: 'WORK_ALREADY_STARTED' });
    const ok = planReferralMove(base({ state: 'SCHEDULED' }), 'REASSIGNED', 'ISSUER_STAFF');
    expect(ok.ok && ok.effects).toContain('VOID_PREVIOUS_RECIPIENT_BILLING_CLAIM');
  });
  it('steering: sharing needs a patient-confirmed selection; a financial interest must be disclosed', () => {
    expect(planReferralMove(base({ selection: null }), 'SHARED', 'ISSUER_STAFF')).toEqual({ ok: false, code: 'SELECTION_NOT_PATIENT_LED' });
    expect(planReferralMove(base({ selection: { selectedBy: 'ISSUER_ON_PATIENT_BEHALF', patientConfirmed: false, financialInterest: false, disclosed: false } }), 'SHARED', 'ISSUER_STAFF')).toEqual({ ok: false, code: 'SELECTION_NOT_PATIENT_LED' });
    expect(planReferralMove(base({ selection: { selectedBy: 'PATIENT', patientConfirmed: true, financialInterest: true, disclosed: false } }), 'SHARED', 'PATIENT')).toEqual({ ok: false, code: 'STEERING_NOT_DISCLOSED' });
    expect(planReferralMove(base({ selection: { selectedBy: 'PATIENT', patientConfirmed: true, financialInterest: true, disclosed: true } }), 'SHARED', 'PATIENT').ok).toBe(true);
    expect(planReferralMove(base({ proposedRecipient: null }), 'SHARED', 'PATIENT')).toEqual({ ok: false, code: 'RECIPIENT_REQUIRED' });
  });
});

describe('s13 correction after acknowledgement', () => {
  it('a newer revision reopens RESULT_AVAILABLE, resets delivery and acknowledgement, creates no new billable; an equal revision is refused', () => {
    const r = planReferralMove(base({ state: 'ACKNOWLEDGED', deliveredRevision: 1, newRevision: 2 }), 'RESULT_AVAILABLE', 'RECIPIENT');
    expect(r.ok && r.effects).toEqual(expect.arrayContaining(['CORRECTION_NOTICE', 'RESET_DELIVERY_AND_ACKNOWLEDGEMENT', 'NO_NEW_BILLABLE']));
    expect(planReferralMove(base({ state: 'ACKNOWLEDGED', deliveredRevision: 2, newRevision: 2 }), 'RESULT_AVAILABLE', 'RECIPIENT')).toEqual({ ok: false, code: 'REVISION_NOT_NEWER' });
    expect(planReferralMove(base({ state: 'ACKNOWLEDGED', deliveredRevision: 1, newRevision: 2 }), 'RESULT_AVAILABLE', 'ISSUER_CLINICIAN').ok).toBe(false);
  });
});

describe('s13 duplicate and out-of-order callbacks', () => {
  const cb = (o: object) => ({ id: 'cb1', kind: 'DELIVERY_RECEIPT' as const, to: 'DELIVERED' as ReferralState, revision: 1, sentAt: T('2026-12-18T10:00:00Z'), ...o });
  it('applies once; duplicates, stale revisions and past states are ignored', () => {
    expect(decideCallback({ state: 'RESULT_AVAILABLE', appliedIds: [], currentRevision: 1, cb: cb({}) })).toEqual({ action: 'APPLY' });
    expect(decideCallback({ state: 'DELIVERED', appliedIds: ['cb1'], currentRevision: 1, cb: cb({}) })).toEqual({ action: 'IGNORE', reason: 'DUPLICATE_CALLBACK' });
    expect(decideCallback({ state: 'RESULT_AVAILABLE', appliedIds: [], currentRevision: 2, cb: cb({ revision: 1 }) })).toEqual({ action: 'IGNORE', reason: 'STALE_REVISION' });
    expect(decideCallback({ state: 'ACKNOWLEDGED', appliedIds: [], currentRevision: 1, cb: cb({ id: 'cb2' }) })).toEqual({ action: 'IGNORE', reason: 'ALREADY_PAST_STATE' });
    expect(decideCallback({ state: 'CANCELED', appliedIds: [], currentRevision: 1, cb: cb({ id: 'cb3' }) })).toEqual({ action: 'IGNORE', reason: 'TERMINAL' });
  });
});

describe('s13 consent withdrawal', () => {
  it('before a result: CANCELED; after a result: CLOSED with reason, no recall claim, delivery stopped', () => {
    expect(planWithdrawal('SCHEDULED').nextState).toBe('CANCELED');
    for (const s of ['COMPLETED', 'RESULT_AVAILABLE', 'DELIVERED', 'ACKNOWLEDGED'] as const) {
      const p = planWithdrawal(s);
      expect(p).toMatchObject({ nextState: 'CLOSED', closeReason: 'CONSENT_WITHDRAWN', recipientAccess: false, stopQueuedDelivery: true, claimsRecall: false });
      expect(p.notes).toContain('EXISTING_COPIES_NOT_RECALLED');
    }
    expect(planWithdrawal('CLOSED').nextState).toBe('CLOSED');
  });
  it('withdrawn consent blocks recipient transitions and reads', () => {
    expect(planReferralMove(base({ state: 'IN_PROGRESS', consentActive: false }), 'COMPLETED', 'RECIPIENT')).toEqual({ ok: false, code: 'CONSENT_WITHDRAWN' });
    expect(recipientMayRead({ state: 'RESULT_AVAILABLE', consentActive: true, currentRecipientOrgId: 'b', orgId: 'b', withdrawn: false })).toBe(true);
    expect(recipientMayRead({ state: 'RESULT_AVAILABLE', consentActive: true, currentRecipientOrgId: 'b', orgId: 'b', withdrawn: true })).toBe(false);
    expect(recipientMayRead({ state: 'ACCEPTED', consentActive: false, currentRecipientOrgId: 'b', orgId: 'b', withdrawn: false })).toBe(false);
    expect(recipientMayRead({ state: 'ACCEPTED', consentActive: true, currentRecipientOrgId: 'b', orgId: 'c', withdrawn: false })).toBe(false);
    expect(recipientMayRead({ state: 'REJECTED', consentActive: true, currentRecipientOrgId: 'b', orgId: 'b', withdrawn: false })).toBe(false);
  });
});

describe('s13 timeouts, owner, duplicate orders, double billing', () => {
  it('names the accountable owner and recovery per state', () => {
    expect(ownerOfState('DELIVERED')).toBe('ISSUER_ORG'); expect(ownerOfState('SCHEDULED')).toBe('RECIPIENT_ORG');
    expect(overdue('RESULT_AVAILABLE', T('2026-12-10T00:00:00Z'), T('2026-12-11T00:00:00Z')).overdue).toBe(false);
    const o = overdue('RESULT_AVAILABLE', T('2026-12-10T00:00:00Z'), T('2026-12-13T00:00:00Z'));
    expect(o).toMatchObject({ overdue: true, action: 'ESCALATE', recovery: 'RETRY_DELIVERY_THEN_PHONE_REFERRER' });
    expect(overdue('SHARED', T('2026-12-01T00:00:00Z'), T('2026-12-10T00:00:00Z')).action).toBe('EXPIRE');
    expect(overdue('CLOSED', T('2020-01-01T00:00:00Z'), T('2026-12-10T00:00:00Z')).overdue).toBe(false);
  });
  it('duplicate order key is normalised; billing allows exactly one active billable', () => {
    expect(orderKey('p', 'o', 'LAB', ' ORD-1 ')).toBe(orderKey('p', 'o', 'LAB', 'ord-1'));
    expect(planBilling({ referralId: 'r', state: 'ACCEPTED', existingBillables: [] })).toEqual({ ok: false, code: 'BILLING_NOT_ALLOWED_IN_STATE' });
    expect(planBilling({ referralId: 'r', state: 'COMPLETED', existingBillables: [] })).toEqual({ ok: true, billingKey: 'ref:r:billable' });
    expect(planBilling({ referralId: 'r', state: 'RESULT_AVAILABLE', existingBillables: [{ key: 'k', voided: false }] })).toEqual({ ok: false, code: 'DUPLICATE_BILLING_BLOCKED' });
    expect(planBilling({ referralId: 'r', state: 'RESULT_AVAILABLE', existingBillables: [{ key: 'k', voided: true }] }).ok).toBe(true);
  });
});
