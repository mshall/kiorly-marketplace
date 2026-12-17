import {
  canMoveRequest, compareCandidates, minimumPayload, payloadViolations, planMove, recipientMayRead, requestExpired, REQUEST_STATES, type Candidate, type RequestState,
} from './service-request-core';
import {
  checkInvite, codeHash, codesMatch, decideClaim, decideVerify, duplicateOf, mayView, maskContact, newCode, withinDailyLimit, MAX_VERIFY_ATTEMPTS,
} from './connection-core';

describe('s13 service request state machine', () => {
  const path: RequestState[] = ['ISSUED', 'OFFERED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED', 'RELEASED', 'ACKNOWLEDGED'];
  it('the happy path walks issued, offered, accepted, scheduled, in progress, fulfilled, released, acknowledged', () => {
    for (let i = 0; i < path.length - 1; i++) expect(canMoveRequest(path[i], path[i + 1])).toBe(true);
  });
  it('all eleven states exist and terminal states have no exits', () => {
    expect(REQUEST_STATES).toHaveLength(11);
    for (const t of ['ACKNOWLEDGED', 'EXPIRED', 'CANCELED'] as const) for (const s of REQUEST_STATES) expect(canMoveRequest(t, s)).toBe(false);
  });
  it('no skipping: issued cannot be fulfilled, offered cannot be released', () => {
    expect(canMoveRequest('ISSUED', 'FULFILLED')).toBe(false);
    expect(canMoveRequest('OFFERED', 'RELEASED')).toBe(false);
    expect(canMoveRequest('FULFILLED', 'IN_PROGRESS')).toBe(false);
  });
  it('rerouting: a rejection can be offered to another provider; a scheduled booking can be withdrawn by the provider and rerouted', () => {
    expect(canMoveRequest('OFFERED', 'REJECTED')).toBe(true);
    expect(canMoveRequest('REJECTED', 'OFFERED')).toBe(true);
    expect(planMove({ from: 'SCHEDULED', to: 'REJECTED', actor: 'RECIPIENT' })).toEqual({ ok: true });
  });
  it('who may do what: the recipient cannot cancel or offer; the patient cannot fulfil; duplicate fulfilment is named', () => {
    expect(planMove({ from: 'OFFERED', to: 'CANCELED', actor: 'RECIPIENT' })).toEqual({ ok: false, code: 'ACTOR_NOT_ALLOWED' });
    expect(planMove({ from: 'IN_PROGRESS', to: 'FULFILLED', actor: 'PATIENT' })).toEqual({ ok: false, code: 'ACTOR_NOT_ALLOWED' });
    expect(planMove({ from: 'FULFILLED', to: 'FULFILLED', actor: 'RECIPIENT' })).toEqual({ ok: false, code: 'DUPLICATE_FULFILLMENT' });
    expect(planMove({ from: 'CANCELED', to: 'OFFERED', actor: 'PATIENT' })).toEqual({ ok: false, code: 'ALREADY_TERMINAL' });
  });
  it('expiry applies until fulfilment, never after', () => {
    const now = new Date('2026-12-17T00:00:00Z'), past = new Date('2026-12-01T00:00:00Z');
    expect(requestExpired(past, 'OFFERED', now)).toBe(true);
    expect(requestExpired(past, 'FULFILLED', now)).toBe(false);
    expect(requestExpired(past, 'CANCELED', now)).toBe(false);
    expect(requestExpired(null, 'OFFERED', now)).toBe(false);
  });
});

describe('s13 minimum necessary and recipient checks', () => {
  it('only the fields of the kind pass; unrelated records are refused by name', () => {
    expect(payloadViolations('LAB', { tests: ['CBC'], patientName: 'S', fullHistory: 'x', nationalId: '1', insuranceMemberNo: 'm', prescriptionRef: 'x' }).sort()).toEqual(['fullHistory', 'insuranceMemberNo', 'nationalId', 'prescriptionRef']);
    expect(payloadViolations('LAB', { tests: ['CBC'], clinicalQuestion: 'anaemia?' })).toEqual([]);
    expect(minimumPayload('LAB', { tests: ['CBC'], secret: 'x', patientName: 'S' })).toEqual({ tests: ['CBC'], patientName: 'S' });
    expect(payloadViolations('DENTAL', { procedure: 'scaling', toothRef: '11' })).toEqual([]);
  });
  it('only the CURRENT recipient reads, only in visible states; revocation and former recipients see nothing', () => {
    expect(recipientMayRead({ state: 'OFFERED', currentRecipientOrgId: 'lab1', orgId: 'lab1' })).toEqual({ ok: true });
    expect(recipientMayRead({ state: 'OFFERED', currentRecipientOrgId: 'lab1', orgId: 'lab2' })).toMatchObject({ ok: false, code: 'NOT_CURRENT_RECIPIENT' });
    expect(recipientMayRead({ state: 'REJECTED', currentRecipientOrgId: null, orgId: 'lab1' })).toMatchObject({ ok: false });
    expect(recipientMayRead({ state: 'CANCELED', currentRecipientOrgId: 'lab1', orgId: 'lab1' })).toEqual({ ok: false, code: 'REVOKED' });
    expect(recipientMayRead({ state: 'ACKNOWLEDGED', currentRecipientOrgId: 'lab1', orgId: 'lab1' })).toMatchObject({ ok: false, code: 'REQUEST_NOT_VISIBLE' });
  });
  it('comparison: patient sort key, participating only, insurance and home filters, unknowns last, sponsored never promoted and always labelled', () => {
    const c = (orgId: string, over: Partial<Candidate> = {}): Candidate => ({ orgId, name: orgId, priceMinor: null, distanceKm: null, earliestAt: null, acceptsInsurance: [], homeAvailable: false, participating: true, ...over });
    const list = [c('a', { priceMinor: 500, distanceKm: 9 }), c('b', { priceMinor: 300, distanceKm: 2, sponsored: true }), c('c', { priceMinor: 400, distanceKm: 1, acceptsInsurance: ['MISR'], homeAvailable: true }), c('x', { priceMinor: 1, participating: false }), c('n')];
    expect(compareCandidates(list, { sortBy: 'price' }).map((x) => x.orgId)).toEqual(['b', 'c', 'a', 'n']);
    expect(compareCandidates(list, { sortBy: 'proximity' }).map((x) => x.orgId)).toEqual(['c', 'b', 'a', 'n']);
    expect(compareCandidates(list, { sortBy: 'price', insurer: 'MISR' }).map((x) => x.orgId)).toEqual(['c']);
    expect(compareCandidates(list, { sortBy: 'price', homeOnly: true }).map((x) => x.orgId)).toEqual(['c']);
    expect(compareCandidates(list, { sortBy: 'price' }).find((x) => x.orgId === 'b')!.label).toBe('SPONSORED');
    expect(compareCandidates(list, { sortBy: 'price' }).find((x) => x.orgId === 'a')!.label).toBeNull();
  });
});

describe('s14 patient-led connection', () => {
  const SALT = 'salt';
  it('one contact per call: arrays, bulk and incentive-like fields are refused', () => {
    expect(checkInvite({ kind: 'INVITE_DOCTOR', contact: ['a@b.co', 'c@d.co'] }, SALT)).toEqual({ ok: false, code: 'ONE_CONTACT_REQUIRED' });
    expect(checkInvite({ kind: 'INVITE_DOCTOR', contact: 'a@b.co', reward: 50 }, SALT)).toEqual({ ok: false, code: 'FIELD_NOT_ALLOWED' });
    expect(checkInvite({ kind: 'INVITE_DOCTOR', contact: 'a@b.co', contactsCsv: 'x' }, SALT)).toEqual({ ok: false, code: 'FIELD_NOT_ALLOWED' });
    expect(checkInvite({ kind: 'SELL_THINGS', contact: 'a@b.co' }, SALT)).toEqual({ ok: false, code: 'INVALID_KIND' });
    expect(checkInvite({ kind: 'INVITE_DOCTOR', contact: 'nope' }, SALT)).toEqual({ ok: false, code: 'INVALID_CONTACT' });
    expect(checkInvite({ kind: 'INVITE_DOCTOR', contact: 'a@b.co', note: 'about my cancer result' }, SALT)).toEqual({ ok: false, code: 'CLINICAL_DETAIL_IN_INVITE' });
  });
  it('contact is stored hashed and masked; a duplicate invitation for the same contact is detected whatever the spelling', () => {
    const a = checkInvite({ kind: 'INVITE_DOCTOR', contact: 'Dr.Khaled@Clinic.com' }, SALT), b = checkInvite({ kind: 'INVITE_DOCTOR', contact: ' dr.khaled@clinic.com ' }, SALT);
    expect(a.ok && b.ok && a.contactHash === b.contactHash).toBe(true);
    if (a.ok) { expect(a.contactMasked).toBe('d***@clinic.com'); expect(a.contactMasked).not.toContain('khaled'); expect(duplicateOf([{ id: 'i1', contactHash: a.contactHash, state: 'SENT' }], a.contactHash)).toEqual({ duplicate: true, existingId: 'i1' }); expect(duplicateOf([{ id: 'i1', contactHash: a.contactHash, state: 'REVOKED' }], a.contactHash)).toEqual({ duplicate: false }); }
    expect(maskContact('+201001234567')).toBe('+20********67');
  });
  it('daily limit', () => { expect(withinDailyLimit(4)).toBe(true); expect(withinDailyLimit(5)).toBe(false); });
  it('a forwarded link without the PIN is useless; wrong PINs lock after the limit; expired and revoked are refused', () => {
    const now = new Date('2026-12-17T10:00:00Z'), exp = new Date('2026-12-31T00:00:00Z');
    const code = newCode(); expect(code).toMatch(/^\d{6}$/);
    const h = codeHash(code, 'inv1', 'secret');
    expect(codesMatch(h, codeHash(code, 'inv1', 'secret'))).toBe(true);
    expect(codesMatch(h, codeHash(code, 'inv2', 'secret'))).toBe(false); // bound to the invitation
    expect(decideVerify({ state: 'SENT', expiresAt: exp, now, attempts: 0, codeMatches: true })).toEqual({ ok: true });
    expect(decideVerify({ state: 'SENT', expiresAt: exp, now, attempts: 0, codeMatches: false })).toEqual({ ok: false, code: 'WRONG_CODE' });
    expect(decideVerify({ state: 'SENT', expiresAt: exp, now, attempts: MAX_VERIFY_ATTEMPTS, codeMatches: true })).toEqual({ ok: false, code: 'LOCKED' });
    expect(decideVerify({ state: 'SENT', expiresAt: now, now, attempts: 0, codeMatches: true })).toEqual({ ok: false, code: 'EXPIRED' });
    expect(decideVerify({ state: 'REVOKED', expiresAt: exp, now, attempts: 0, codeMatches: true })).toEqual({ ok: false, code: 'REVOKED' });
    expect(decideVerify({ state: 'CREATED', expiresAt: exp, now, attempts: 0, codeMatches: true })).toEqual({ ok: false, code: 'NOT_SENT' });
  });
  it('viewing is re-checked every time: a revoked grant ends access at once', () => {
    const now = new Date('2026-12-17T10:00:00Z'), later = new Date('2027-01-30T00:00:00Z');
    const base = { inviteState: 'VERIFIED' as const, grantRevokedAt: null, grantExpiresAt: later, viewerVerified: true, now };
    expect(mayView(base)).toBe(true);
    expect(mayView({ ...base, grantRevokedAt: now })).toBe(false);
    expect(mayView({ ...base, grantExpiresAt: now })).toBe(false);
    expect(mayView({ ...base, viewerVerified: false })).toBe(false);
    expect(mayView({ ...base, inviteState: 'REVOKED' })).toBe(false);
  });
  it('claim: impersonation is stopped (claimant must be the invited contact), a human reviews, and nobody reviews their own claim', () => {
    expect(decideClaim({ claimantContactHash: 'x', inviteContactHash: 'y', claimant: 'c' })).toEqual({ next: 'REVOKED', code: 'CLAIMANT_NOT_INVITEE' });
    expect(decideClaim({ claimantContactHash: 'y', inviteContactHash: 'y', claimant: 'c' })).toEqual({ next: 'CLAIM_IN_REVIEW' });
    expect(decideClaim({ claimantContactHash: 'y', inviteContactHash: 'y', claimant: 'c', reviewer: 'c', approve: true })).toEqual({ next: 'CLAIM_IN_REVIEW', code: 'SELF_REVIEW' });
    expect(decideClaim({ claimantContactHash: 'y', inviteContactHash: 'y', claimant: 'c', reviewer: 'ops', approve: true })).toEqual({ next: 'CLAIMED' });
    expect(decideClaim({ claimantContactHash: 'y', inviteContactHash: 'y', claimant: 'c', reviewer: 'ops', approve: false })).toEqual({ next: 'REVOKED', code: 'CLAIM_REJECTED' });
  });
});
