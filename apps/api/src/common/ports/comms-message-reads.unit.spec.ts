import { CommsMessageReads } from './comms-message-reads';

const view = (o: Record<string, unknown> = {}) => ({ id: 'm1', status: 'SENT', channel: 'PUSH', createdAt: '2027-03-10T10:00:00.000Z', sentAt: '2027-03-10T10:01:00.000Z', templateId: 'TPL_A', ...o });
const portOf = (o: Partial<Record<'countRecent' | 'messageStatus' | 'markRead' | 'requeueFailed', jest.Mock>> = {}) => ({
  countRecent: jest.fn(async () => ({ counts: [1, 2, 3], asOf: 'x' })), messageStatus: jest.fn(async () => ({ items: [view()], asOf: 'x' })),
  markRead: jest.fn(async () => ({ ok: true })), requeueFailed: jest.fn(async () => ({ retried: 2, delivered: 1 })), ...o,
});

describe('CommsMessageReads: Marketplace Message rows through the comms owner port (W1 slice 3)', () => {
  it('counts pass the closed query (INAPP excluded, SENT/SCHEDULED, 1-4 windows, template ids) and return the counts in order', async () => {
    const p = portOf(); const r = new CommsMessageReads(p as never);
    const counts = await r.counts('s1', { windowsMs: [86_400_000, 7 * 86_400_000, 600_000], templateIds: ['T1', 'T2'] });
    expect(counts).toEqual([1, 2, 3]);
    expect(p.countRecent).toHaveBeenCalledWith({ sub: 's1', windowsMs: [86_400_000, 7 * 86_400_000, 600_000], templateIds: ['T1', 'T2'], excludeChannel: 'INAPP', statuses: ['SENT', 'SCHEDULED'] });
  });
  it('fail closed: no port, an owner error, a short/non-integer count answer and a stalled owner are 503 OWNER_PORT_UNAVAILABLE, never 0', async () => {
    await expect(new CommsMessageReads(undefined).counts('s1', { windowsMs: [1], templateIds: ['T'] })).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    await expect(new CommsMessageReads(portOf({ countRecent: jest.fn(async () => { throw new Error('boom'); }) }) as never).counts('s1', { windowsMs: [1], templateIds: ['T'] })).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    await expect(new CommsMessageReads(portOf({ countRecent: jest.fn(async () => ({ counts: [1], asOf: 'x' })) }) as never).counts('s1', { windowsMs: [1, 2], templateIds: ['T'] })).rejects.toMatchObject({ status: 503 });
    const slow = portOf({ countRecent: jest.fn(() => new Promise(() => undefined)) }); const r = new CommsMessageReads(slow as never); r.deadlineMs = 15;
    const stalled = await r.counts('s1', { windowsMs: [1], templateIds: ['T'] }).catch((e) => e);
    expect(stalled).toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(stalled.getResponse()).toMatchObject({ reason: 'DEADLINE' });
  });
  it('byId / byDedupeKey answer one owner view or null, scoped to sub; a malformed view (missing templateId) is a 503, never a silent null', async () => {
    const p = portOf(); const r = new CommsMessageReads(p as never);
    expect(await r.byId('s1', 'm1')).toMatchObject({ id: 'm1', templateId: 'TPL_A' });
    expect(p.messageStatus).toHaveBeenLastCalledWith({ sub: 's1', id: 'm1' });
    expect(await r.byDedupeKey('s1', 'pn:K:s1:e1:INAPP')).toMatchObject({ id: 'm1' });
    expect(p.messageStatus).toHaveBeenLastCalledWith({ sub: 's1', dedupeKey: 'pn:K:s1:e1:INAPP' });
    expect(await new CommsMessageReads(portOf({ messageStatus: jest.fn(async () => ({ items: [], asOf: 'x' })) }) as never).byId('s1', 'x')).toBeNull();
    await expect(new CommsMessageReads(portOf({ messageStatus: jest.fn(async () => ({ items: [{ id: 'm1', status: 'SENT' }], asOf: 'x' })) }) as never).byId('s1', 'm1')).rejects.toMatchObject({ status: 503 });
    await expect(new CommsMessageReads(portOf({ messageStatus: jest.fn(async () => ({ items: [view(), view()], asOf: 'x' })) }) as never).byId('s1', 'm1')).rejects.toMatchObject({ status: 503 });
  });
  it('byPrefix passes the allow-listed prefix and limit and answers the views', async () => {
    const p = portOf(); const r = new CommsMessageReads(p as never);
    const items = await r.byPrefix('s1', 'LAB_RESULT_RELEASED:r1:1:', 20);
    expect(p.messageStatus).toHaveBeenCalledWith({ sub: 's1', dedupeKeyPrefix: 'LAB_RESULT_RELEASED:r1:1:', limit: 20 });
    expect(items).toHaveLength(1);
    await expect(new CommsMessageReads(portOf({ messageStatus: jest.fn(async () => ({ items: [view(), view()], asOf: 'x' })) }) as never).byPrefix('s1', 'LAB_RESULT_RELEASED:r1:1:', 1)).rejects.toMatchObject({ status: 503 });
  });
  it('markRead sends a fresh comms-read idempotency key and ISO issuedAt; a non-ok answer is 503', async () => {
    const p = portOf(); const r = new CommsMessageReads(p as never);
    await r.markRead('s1', 'm1'); await r.markRead('s1', 'm1');
    const c1 = p.markRead.mock.calls[0]![0] as { sub: string; id: string; idempotencyKey: string; issuedAt: string };
    const c2 = p.markRead.mock.calls[1]![0] as { idempotencyKey: string };
    expect(c1.sub).toBe('s1'); expect(c1.id).toBe('m1'); expect(c1.idempotencyKey).toMatch(/^comms-read:[^:]+:s1:m1$/); expect(Number.isNaN(Date.parse(c1.issuedAt))).toBe(false);
    expect(c2.idempotencyKey).not.toBe(c1.idempotencyKey); // one per logical call
    await expect(new CommsMessageReads(portOf({ markRead: jest.fn(async () => ({ ok: false })) }) as never).markRead('s1', 'm1')).rejects.toMatchObject({ status: 503 });
  });
  it('requeueFailed sends the comms-requeue key recipe and returns the owner counts; a malformed answer is 503', async () => {
    const p = portOf(); const r = new CommsMessageReads(p as never);
    expect(await r.requeueFailed('s1', 'LAB_RESULT_RELEASED:r1:2:')).toEqual({ retried: 2, delivered: 1 });
    const c = p.requeueFailed.mock.calls[0]![0] as { sub: string; dedupeKeyPrefix: string; idempotencyKey: string; issuedAt: string };
    expect(c.sub).toBe('s1'); expect(c.dedupeKeyPrefix).toBe('LAB_RESULT_RELEASED:r1:2:'); expect(c.idempotencyKey).toMatch(/^comms-requeue:[^:]+:s1:LAB_RESULT_RELEASED:r1:2:$/);
    await expect(new CommsMessageReads(portOf({ requeueFailed: jest.fn(async () => ({ retried: -1, delivered: 0 })) }) as never).requeueFailed('s1', 'LAB_RESULT_RELEASED:r1:2:')).rejects.toMatchObject({ status: 503 });
  });
});
