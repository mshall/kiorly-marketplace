import { addressHash } from '@kiorly/platform/common/privacy-hash';
import { CommsSuppressionAdmin, SUPPRESSION_READ_DEADLINE_MS, SUPPRESSION_LIST_DEADLINE_MS } from './comms-suppression-admin';

const PHONE = '+201555555555';
const HASH = addressHash(PHONE);
const view = (o: Record<string, unknown> = {}) => ({ id: 'sup1', market: 'EG', channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound', createdAt: '2027-03-10T10:00:00.000Z', liftedAt: null, hashTail: HASH.slice(-6), ...o });
const portOf = (o: Partial<Record<'listSuppressions' | 'suppressionStatus' | 'addSuppression' | 'liftSuppression', jest.Mock>> = {}) => ({
  listSuppressions: jest.fn(async () => ({ items: [view()], asOf: 'x' })),
  suppressionStatus: jest.fn(async () => ({ suppression: { id: 'sup1', liftedAt: null }, asOf: 'x' })),
  addSuppression: jest.fn(async () => ({ suppression: view(), asOf: 'x' })),
  liftSuppression: jest.fn(async () => ({ lifted: true, asOf: 'x' })),
  ...o,
});

describe('CommsSuppressionAdmin: suppression console and STOP through the comms owner port (W1 slice 2)', () => {
  it('const deadline values match the owner PORT_DEFS (3000 ms status read, 4000 ms list)', () => {
    expect(SUPPRESSION_READ_DEADLINE_MS).toBe(3000); expect(SUPPRESSION_LIST_DEADLINE_MS).toBe(4000);
  });
  it('list asks the owner (active-only by default; includeLifted/take passed through) and returns the bounded views', async () => {
    const p = portOf(); const r = new CommsSuppressionAdmin(p as never);
    expect(await r.list({ take: 50 })).toEqual([view()]);
    expect(p.listSuppressions).toHaveBeenLastCalledWith({ includeLifted: false, take: 50 });
    await r.list({ includeLifted: true }); expect(p.listSuppressions).toHaveBeenLastCalledWith({ includeLifted: true });
  });
  it('status answers the owner row or null; add hashes the address in the caller and sends ONLY the keyed hash; lift is the CAS command', async () => {
    const p = portOf(); const r = new CommsSuppressionAdmin(p as never);
    expect(await r.status('sup1')).toEqual({ id: 'sup1', liftedAt: null });
    expect(await new CommsSuppressionAdmin(portOf({ suppressionStatus: jest.fn(async () => ({ suppression: null, asOf: 'x' })) }) as never).status('x')).toBeNull();
    await r.add({ address: PHONE, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound', market: 'EG' });
    const c = p.addSuppression.mock.calls[0]![0] as { addressHash: string; market: string; channel: string; reason: string; source: string; idempotencyKey: string; issuedAt: string };
    expect(c.addressHash).toBe(HASH); expect(c.addressHash).not.toContain(PHONE); expect(c).toMatchObject({ market: 'EG', channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound' });
    expect(c.idempotencyKey).toMatch(/^comms-supp:[^:]+:EG:WHATSAPP$/); expect(Number.isNaN(Date.parse(c.issuedAt))).toBe(false);
    expect(JSON.stringify(await r.add({ address: PHONE, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound' }))).not.toContain(PHONE);
    // B1 STOP retry path: add by the keyed hash directly (the outbox payload carries only the hash + market); a fresh idempotency key per attempt; a raw phone is never accepted as a hash.
    expect(r.addressHashOf(PHONE)).toBe(HASH);
    await r.addByHash({ addressHash: HASH, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound', market: 'EG' });
    const hb = p.addSuppression.mock.calls[2]![0] as { addressHash: string; idempotencyKey: string; issuedAt: string };
    expect(hb.addressHash).toBe(HASH); expect(hb.idempotencyKey).not.toBe(c.idempotencyKey); expect(hb.idempotencyKey).toMatch(/^comms-supp:[^:]+:EG:WHATSAPP$/);
    await expect(r.addByHash({ addressHash: PHONE, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound' })).rejects.toMatchObject({ status: 400, code: 'BAD_ADDRESS_HASH' });
    await expect(r.addByHash({ addressHash: PHONE, channel: 'WHATSAPP', reason: 'STOP', source: 'whatsapp-inbound' })).rejects.toMatchObject({ status: 400 });
    expect(await r.lift('sup1')).toBe(true);
    const l = p.liftSuppression.mock.calls[0]![0] as { id: string; idempotencyKey: string; issuedAt: string };
    expect(l.id).toBe('sup1'); expect(l.idempotencyKey).toMatch(/^comms-lift:[^:]+:sup1$/);
  });
  it('fail closed: no port, an owner error, a malformed answer and a stalled owner are 503 OWNER_PORT_UNAVAILABLE, never an empty list / missing row / false lift', async () => {
    const bad = [
      () => new CommsSuppressionAdmin(undefined).list(),
      () => new CommsSuppressionAdmin(portOf({ listSuppressions: jest.fn(async () => { throw new Error('down'); }) }) as never).list(),
      () => new CommsSuppressionAdmin(portOf({ listSuppressions: jest.fn(async () => ({ items: [{ id: 'x' }], asOf: 'x' })) }) as never).list(),
      () => new CommsSuppressionAdmin(portOf({ suppressionStatus: jest.fn(async () => ({ suppression: { id: 1 }, asOf: 'x' })) }) as never).status('sup1'),
      () => new CommsSuppressionAdmin(portOf({ addSuppression: jest.fn(async () => ({ suppression: null, asOf: 'x' })) }) as never).add({ address: PHONE, channel: 'SMS', reason: 'MANUAL', source: 'ops:u1' }),
      () => new CommsSuppressionAdmin(portOf({ liftSuppression: jest.fn(async () => ({ lifted: 'yes', asOf: 'x' })) }) as never).lift('sup1'),
    ];
    for (const call of bad) await expect(call()).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    // status uses the configurable deadlineMs; a stalled owner becomes the typed 503 after it
    const slowStatus = portOf({ suppressionStatus: jest.fn(() => new Promise(() => undefined)) });
    const rs = new CommsSuppressionAdmin(slowStatus as never); rs.deadlineMs = 15;
    const err = await rs.status('x').catch((e) => e);
    expect(err).toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' }); expect(err.getResponse()).toMatchObject({ reason: 'DEADLINE' });
  });
});
