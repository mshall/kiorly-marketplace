import { randomBytes } from 'node:crypto';
import { canMove, decideOnReconnect, deriveDraftKey, isTerminal, nextBatch, NEVER_QUEUED, openDraft, retryDelayMs, sealDraft, SAFE_ACTION_KINDS, STATE_LABELS, QUEUE_STATES, type ReconnectFacts } from './connectivity-core';

const now = new Date('2027-01-10T10:00:00Z');
const base = (over: Partial<ReconnectFacts> = {}, item: Partial<ReconnectFacts['item']> = {}): ReconnectFacts => ({
  now,
  item: { kind: 'CHECKIN_DRAFT', ownerSub: 'u1', assignmentRef: 'seat-1', contextRef: 'visit-1', baseRevision: 3, expiresAt: new Date(now.getTime() + 3_600_000), idempotencyKey: 'k1', payloadHash: 'h1', ...item },
  session: { sub: 'u1' }, seats: [{ id: 'seat-1', role: 'reception', effective: true, branches: ['b1'], organizations: ['o1'], kinds: SAFE_ACTION_KINDS }],
  target: { exists: true, revision: 3, closed: false, branchRef: 'b1', orgRef: 'o1' }, prior: null, ...over,
});

describe('s22 reconnect decision', () => {
  it('admits a safe action when identity, seat, branch and revision all hold', () => { expect(decideOnReconnect(base())).toMatchObject({ decision: 'ADMIT', code: 'ADMITTED' }); });
  it.each(NEVER_QUEUED)('never queues %s', (k) => { expect(decideOnReconnect(base({}, { kind: k }))).toMatchObject({ decision: 'REJECT', code: 'NOT_QUEUEABLE' }); });
  it('rejects an unknown kind', () => { expect(decideOnReconnect(base({}, { kind: 'WHATEVER' })).code).toBe('KIND_UNKNOWN'); });
  it('repeated upload with the same key and content is a duplicate; different content under the same key is refused', () => {
    expect(decideOnReconnect(base({ prior: { payloadHash: 'h1', state: 'SYNCED', admissionRef: 'a1' } })).decision).toBe('DUPLICATE');
    expect(decideOnReconnect(base({ prior: { payloadHash: 'other', state: 'SYNCED', admissionRef: 'a1' } })).code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
  it('expires a stale item instead of applying it', () => { expect(decideOnReconnect(base({}, { expiresAt: new Date(now.getTime() - 1) })).decision).toBe('EXPIRE'); });
  it('logout or lock: a locked session sends nothing', () => { expect(decideOnReconnect(base({ session: { sub: 'u1', sessionLocked: true } })).code).toBe('SESSION_LOCKED'); });
  it('a different person on a shared device cannot resume the queue (identity-bound resume)', () => { expect(decideOnReconnect(base({ session: { sub: 'u2' } })).code).toBe('IDENTITY_MISMATCH'); });
  it('expired assignment (home nursing visit ended) is rejected', () => {
    expect(decideOnReconnect(base({ seats: [{ id: 'seat-1', role: 'nurse', effective: false }] })).code).toBe('ASSIGNMENT_EXPIRED');
  });
  it('permission change: the seat no longer includes the action kind', () => {
    expect(decideOnReconnect(base({ seats: [{ id: 'seat-1', role: 'reception', effective: true, kinds: ['DRAFT_NOTE'] }] })).code).toBe('PERMISSION_CHANGED');
  });
  it('wrong branch, wrong organization, consent withdrawn, target closed, target unknown', () => {
    expect(decideOnReconnect(base({ target: { exists: true, revision: 3, closed: false, branchRef: 'b2', orgRef: 'o1' } })).code).toBe('WRONG_BRANCH');
    expect(decideOnReconnect(base({ target: { exists: true, revision: 3, closed: false, branchRef: 'b1', orgRef: 'o9' } })).code).toBe('WRONG_ORGANIZATION');
    expect(decideOnReconnect(base({ target: { exists: true, revision: 3, closed: false, branchRef: 'b1', orgRef: 'o1', consentRevoked: true } })).code).toBe('CONSENT_REVOKED');
    expect(decideOnReconnect(base({ target: { exists: true, revision: 3, closed: true, branchRef: 'b1', orgRef: 'o1' } })).code).toBe('TARGET_CLOSED');
    expect(decideOnReconnect(base({ target: null })).code).toBe('TARGET_UNKNOWN');
  });
  it('a record that moved on while offline is a conflict, never a silent overwrite', () => { expect(decideOnReconnect(base({ target: { exists: true, revision: 5, closed: false, branchRef: 'b1', orgRef: 'o1' } })).decision).toBe('CONFLICT'); });
});

describe('s22 queue states and recovery', () => {
  it('terminal states cannot move; CONFLICT may return to PENDING only', () => {
    for (const s of ['SYNCED', 'REJECTED', 'EXPIRED', 'CANCELED'] as const) { expect(isTerminal(s)).toBe(true); for (const t of QUEUE_STATES) expect(canMove(s, t)).toBe(false); }
    expect(canMove('CONFLICT', 'PENDING')).toBe(true); expect(canMove('CONFLICT', 'SYNCED')).toBe(false); expect(canMove('PENDING', 'SYNCED')).toBe(false);
  });
  it('every state has a label in four languages', () => { for (const s of QUEUE_STATES) for (const l of ['ar', 'en', 'fr', 'es'] as const) expect(STATE_LABELS[s][l].length).toBeGreaterThan(3); });
  it('foreground recovery sends the oldest pending items first, skips expired, backed-off and exhausted ones', () => {
    const mk = (id: string, mins: number, extra: object = {}) => ({ id, state: 'PENDING' as const, createdAt: new Date(now.getTime() - mins * 60_000), expiresAt: new Date(now.getTime() + 3_600_000), attempts: 0, ...extra });
    const out = nextBatch([mk('new', 1), mk('old', 30), mk('exp', 40, { expiresAt: new Date(now.getTime() - 1) }), mk('wait', 50, { nextAttemptAt: new Date(now.getTime() + 1000) }), mk('dead', 60, { attempts: 6 }), mk('synced', 70, { state: 'SYNCED' })], now);
    expect(out.map((i) => i.id)).toEqual(['old', 'new']);
  });
  it('retry delay grows and is capped', () => { expect(retryDelayMs(2)).toBeGreaterThan(retryDelayMs(1)); expect(retryDelayMs(20)).toBeLessThanOrEqual(5 * 60_000 + 500); });
});

describe('s22 encrypted drafts', () => {
  const secret = randomBytes(32); const key = deriveDraftKey(secret, 'u1', 'visit-1');
  it('round trips for the same owner and context', () => {
    const env = sealDraft(key, JSON.stringify({ note: 'secret text' }), 'u1', 'visit-1', now);
    expect(JSON.stringify(env)).not.toContain('secret text');
    expect(openDraft(key, env, 'u1', 'visit-1', now)).toEqual({ ok: true, plaintext: '{"note":"secret text"}' });
  });
  it('refuses another owner, another context, an expired draft, a tampered envelope and a key from a locked/new session', () => {
    const env = sealDraft(key, 'x', 'u1', 'visit-1', now, 1000);
    expect(openDraft(key, env, 'u2', 'visit-1', now)).toMatchObject({ code: 'OWNER_MISMATCH' });
    expect(openDraft(key, env, 'u1', 'visit-2', now)).toMatchObject({ code: 'CONTEXT_MISMATCH' });
    expect(openDraft(key, env, 'u1', 'visit-1', new Date(now.getTime() + 5000))).toMatchObject({ code: 'EXPIRED' });
    expect(openDraft(key, { ...env, ct: Buffer.from('zz').toString('base64') }, 'u1', 'visit-1', now)).toMatchObject({ code: 'TAMPERED_OR_WRONG_KEY' });
    expect(openDraft(deriveDraftKey(randomBytes(32), 'u1', 'visit-1'), env, 'u1', 'visit-1', now)).toMatchObject({ code: 'TAMPERED_OR_WRONG_KEY' });
  });
  it('refuses a truncated authentication tag even when it is a prefix of the genuine 16-byte tag', () => {
    const env = sealDraft(key, 'x', 'u1', 'visit-1', now);
    const tag = Buffer.from(env.tag, 'base64');
    expect(tag.length).toBe(16);
    for (const n of [4, 8, 12, 15]) {
      expect(openDraft(key, { ...env, tag: tag.subarray(0, n).toString('base64') }, 'u1', 'visit-1', now)).toEqual({ ok: false, code: 'TAMPERED_OR_WRONG_KEY' });
    }
  });
  it('caps the local lifetime at 72 hours even if asked for more', () => { const env = sealDraft(key, 'x', 'u1', 'visit-1', now, 10 * 86_400_000); expect(env.exp - now.getTime()).toBe(72 * 3_600_000); });
});
