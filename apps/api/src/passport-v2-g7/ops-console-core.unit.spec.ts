import { canSee, decideExceptional, grantActive, priorityOf, QUEUES, queuesFor, requiresSecondReview, sanitizeNote, sanitizeSummary, slaDueAt, slaState, transition, validateExceptional, type CaseFacts } from './ops-console-core';

const facts = (o: Partial<CaseFacts> = {}): CaseFacts => ({ state: 'OPEN', ownerSub: null, queue: 'CLAIMS', reason: 'SAME_PHONE', priority: 'P3', needsSecondReview: false, secondReviewerSub: null, resolvedBy: null, reopenCount: 0, ...o });
const now = new Date('2027-01-10T10:00:00Z');

describe('s23 queue permission and scope', () => {
  it('identity seat sees identity queues only; super sees all; plain ops_admin sees a bounded subset', () => {
    expect(queuesFor({ sub: 'a', roles: ['passport_ops_identity'] })).toContain('RECOVERY');
    expect(queuesFor({ sub: 'a', roles: ['passport_ops_identity'] })).not.toContain('WITHDRAWAL');
    expect(queuesFor({ sub: 'a', roles: ['super_admin'] })).toHaveLength(QUEUES.length);
    expect(queuesFor({ sub: 'a', roles: ['ops_admin'] })).not.toContain('SUSPECTED_UNAUTHORIZED_ACCESS');
    expect(queuesFor({ sub: 'a', roles: ['doctor'] })).toEqual([]);
  });
  it('wrong-branch, wrong-organization and wrong-market staff cannot see the case', () => {
    const scope = { queue: 'CLAIMS' as const, market: 'EG', orgRef: 'o1', branchRef: 'b1' };
    const staff = { sub: 'a', roles: ['passport_ops_identity'], branches: ['b1'], organizations: ['o1'], markets: ['eg'] };
    expect(canSee(staff, scope)).toBe(true);
    expect(canSee({ ...staff, branches: ['b2'] }, scope)).toBe(false);
    expect(canSee({ ...staff, organizations: ['o2'] }, scope)).toBe(false);
    expect(canSee({ ...staff, markets: ['AE'] }, scope)).toBe(false);
    expect(canSee({ ...staff, roles: ['passport_ops_privacy'] }, scope)).toBe(false);
  });
});

describe('s23 workflow', () => {
  it('claim, request evidence, receive, escalate, claim again, resolve, reopen', () => {
    let c = facts();
    const step = (a: Parameters<typeof transition>[1], who: string, o = {}) => { const t = transition(c, a, who, o); if (!t.ok) throw new Error(t.code); c = { ...c, state: t.to, ownerSub: t.owner }; return t; };
    step('CLAIM', 'op1'); step('REQUEST_EVIDENCE', 'op1'); step('EVIDENCE_RECEIVED', 'op1'); step('ESCALATE', 'op1', { escalateToRole: 'passport_ops_privacy' });
    expect(c.state).toBe('ESCALATED'); expect(c.ownerSub).toBeNull();
    step('CLAIM', 'op2'); step('RESOLVE', 'op2'); expect(c.state).toBe('RESOLVED');
    step('REOPEN', 'op3'); expect(c.state).toBe('REOPENED');
  });
  it('only the owner acts on a claimed case; a second claim on the same state is refused', () => {
    expect(transition(facts({ state: 'CLAIMED', ownerSub: 'op1' }), 'CLAIM', 'op2')).toMatchObject({ ok: false, code: 'NOT_CLAIMABLE' });
    expect(transition(facts({ state: 'CLAIMED', ownerSub: 'op1' }), 'RESOLVE', 'op2')).toMatchObject({ ok: false, code: 'NOT_OWNER' });
    expect(transition(facts({ state: 'CLAIMED', ownerSub: 'op1' }), 'ESCALATE', 'op1', {})).toMatchObject({ ok: false, code: 'ESCALATION_TARGET_INVALID' });
  });
  it('a disputed merge or recovery fraud concern needs a different second person', () => {
    expect(requiresSecondReview('RECOVERY', 'RECOVERY_FRAUD_CONCERN')).toBe(true);
    const c = facts({ state: 'CLAIMED', ownerSub: 'op1', queue: 'DUPLICATES', reason: 'DISPUTED_MERGE' });
    expect(transition(c, 'RESOLVE', 'op1')).toMatchObject({ ok: true, to: 'CLAIMED', needsSecondReview: true });
    const proposed = { ...c, resolvedBy: 'op1' };
    expect(transition(proposed, 'APPROVE_RESOLUTION', 'op1')).toMatchObject({ ok: false, code: 'SECOND_PERSON_REQUIRED' });
    expect(transition(proposed, 'APPROVE_RESOLUTION', 'op2')).toMatchObject({ ok: true, to: 'RESOLVED' });
    expect(transition(c, 'APPROVE_RESOLUTION', 'op2')).toMatchObject({ ok: false, code: 'INVALID_STATE' });
  });
  it('reopen is only from resolved and bounded', () => {
    expect(transition(facts({ state: 'OPEN' }), 'REOPEN', 'x')).toMatchObject({ ok: false });
    expect(transition(facts({ state: 'RESOLVED', reopenCount: 5 }), 'REOPEN', 'x')).toMatchObject({ ok: false, code: 'REOPEN_LIMIT' });
  });
  it('priority and SLA', () => {
    expect(priorityOf('RECOVERY', 'RECOVERY_FRAUD_CONCERN')).toBe('P1'); expect(priorityOf('SYNC', 'SYNC_REJECTED')).toBe('P3'); expect(priorityOf('SYNC', 'SYNC_REJECTED', 60)).toBe('P2');
    const due = slaDueAt(now, 'P1'); expect(due.getTime() - now.getTime()).toBe(4 * 3_600_000);
    expect(slaState(due, new Date(now.getTime() + 3.5 * 3_600_000), 'CLAIMED', 'P1')).toBe('AT_RISK');
    expect(slaState(due, new Date(now.getTime() + 5 * 3_600_000), 'OPEN', 'P1')).toBe('BREACHED');
    expect(slaState(due, new Date(now.getTime() + 5 * 3_600_000), 'RESOLVED', 'P1')).toBe('MET');
  });
});

describe('s23 safe summaries', () => {
  it('accepts coded fields only and refuses anything that could carry personal or clinical content', () => {
    expect(sanitizeSummary({ reasonCode: 'SAME_PHONE', count: 2 })).toEqual({ ok: true, value: { reasonCode: 'SAME_PHONE', count: 2 } });
    for (const k of ['diagnosis', 'phone', 'patientName', 'documentId', 'note', 'email']) expect(sanitizeSummary({ [k]: 'x' })).toMatchObject({ ok: false, code: 'SUMMARY_KEY_FORBIDDEN' });
    expect(sanitizeSummary({ other: 'x' })).toMatchObject({ code: 'SUMMARY_KEY_UNKNOWN' });
    expect(sanitizeSummary({ reasonCode: 'has spaces and free text' })).toMatchObject({ code: 'SUMMARY_VALUE_INVALID' });
  });
  it('notes lose emails and long numbers and are capped', () => {
    expect(sanitizeNote('call 01012345678 or a@b.com')).toBe('call [number] or [email]'); expect(sanitizeNote('x'.repeat(500))).toHaveLength(200);
  });
});

describe('s23 exceptional access', () => {
  it('needs purpose, fresh step-up, bounded expiry, an opaque scope and a different reviewer; expires', () => {
    expect(validateExceptional({ purpose: 'SAFETY_INVESTIGATION', ttlMinutes: 30, scopeRef: 'item-abcdef12' }, true)).toEqual({ ok: true, ttlMs: 1_800_000 });
    expect(validateExceptional({ purpose: 'CURIOSITY', ttlMinutes: 30, scopeRef: 'item-abcdef12' }, true)).toMatchObject({ code: 'PURPOSE_INVALID' });
    expect(validateExceptional({ purpose: 'LEGAL_REQUEST', ttlMinutes: 30, scopeRef: 'item-abcdef12' }, false)).toMatchObject({ code: 'STEP_UP_REQUIRED' });
    expect(validateExceptional({ purpose: 'LEGAL_REQUEST', ttlMinutes: 500, scopeRef: 'item-abcdef12' }, true)).toMatchObject({ code: 'TTL_INVALID' });
    expect(validateExceptional({ purpose: 'LEGAL_REQUEST', ttlMinutes: 30, scopeRef: 'a b' }, true)).toMatchObject({ code: 'SCOPE_INVALID' });
    const exp = new Date(now.getTime() + 60_000);
    expect(decideExceptional('a', 'a', now, exp, 'APPROVE')).toMatchObject({ code: 'SECOND_PERSON_REQUIRED' });
    expect(decideExceptional('a', 'b', new Date(exp.getTime() + 1), exp, 'APPROVE')).toMatchObject({ code: 'EXPIRED' });
    expect(decideExceptional('a', 'b', now, exp, 'APPROVE')).toEqual({ ok: true });
    expect(grantActive({ status: 'APPROVED', expiresAt: exp }, now)).toBe(true); expect(grantActive({ status: 'APPROVED', expiresAt: exp }, exp)).toBe(false); expect(grantActive({ status: 'PENDING', expiresAt: exp }, now)).toBe(false);
  });
});
