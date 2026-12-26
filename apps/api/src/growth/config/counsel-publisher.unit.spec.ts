import { COUNSEL_KIND, MAX_SNAPSHOT_ROWS } from '@kiorly/platform/commissions/commission-policy-public';
import { COUNSEL_MAX_RECORD_BYTES, COUNSEL_MAX_SNAPSHOT_BYTES, CounselPublishError, CounselPublisher, isCounselPublishFailure, isCounselPublished, type CounselTx } from './counsel-publisher';

/** Pure checks of the publisher with a fake transaction (no database): which rows are published at all, the caller's size bounds (W881 R6) and the loud failures. Test records only; no counsel value. */
const T = new Date('2027-01-01T09:00:00Z');
const row = (version: number, over: Record<string, unknown> = {}) => ({ version, status: 'ACTIVE', effectiveFrom: new Date('2026-12-01T00:00:00Z'), effectiveTo: null, payload: { status: 'NOT_REVIEWED' }, ...over });
const fakeTx = (rows: ReturnType<typeof row>[]): CounselTx => ({ growthConfigVersion: { findMany: async () => rows }, $executeRaw: async () => 0 });

describe('CounselPublisher (no database)', () => {
  const p = new CounselPublisher();

  it('only a MARKET row of the two commission kinds with a two-letter uppercase market is published', () => {
    expect(isCounselPublished(COUNSEL_KIND, 'MARKET', 'EG')).toBe(true);
    expect(isCounselPublished('COMMISSION_DISCLOSURE', 'MARKET', 'AE')).toBe(true);
    expect(isCounselPublished(COUNSEL_KIND, 'GLOBAL', '')).toBe(false); // the GLOBAL default is NOT_REVIEWED on both sides
    expect(isCounselPublished('LTV_POLICY', 'MARKET', 'EG')).toBe(false);
    for (const m of ['eg', 'EGY', 'E', ' EG', 'E1', '']) expect(isCounselPublished(COUNSEL_KIND, 'MARKET', m)).toBe(false);
  });

  it('publish does nothing (returns false, touches nothing) for a kind that is not published or when no replica transport is wired', async () => {
    let touched = 0; const tx = { ...fakeTx([]), $executeRaw: async () => { touched++; return 0; } };
    expect(await p.publish(tx, 'LTV_POLICY', 'MARKET', 'EG', T)).toBe(false);
    expect(await p.publish(tx, COUNSEL_KIND, 'MARKET', 'EG', T)).toBe(false); // no ReplicaService injected
    expect(touched).toBe(0);
  });

  it('W944 W3: with no replica transport, real payment mode refuses the call (typed, loud, rolls the write back); outside real mode it stays a warning and returns false', async () => {
    const q = new CounselPublisher(); let touched = 0; const tx = { ...fakeTx([]), $executeRaw: async () => { touched++; return 0; } };
    q.isReal = () => true;
    await expect(q.publish(tx, COUNSEL_KIND, 'MARKET', 'EG', T)).rejects.toMatchObject({ code: 'NO_REPLICA_TRANSPORT' });
    expect(isCounselPublishFailure(await q.publish(tx, COUNSEL_KIND, 'MARKET', 'EG', T).catch((e: unknown) => e))).toBe(true); // the read path and the heartbeat treat it like the other typed failures
    expect(await q.publish(tx, 'LTV_POLICY', 'MARKET', 'EG', T)).toBe(false); // a kind that is not published never needs the transport
    q.isReal = () => false;
    expect(await q.publish(tx, COUNSEL_KIND, 'MARKET', 'EG', T)).toBe(false);
    expect(touched).toBe(0);
  });

  it('bounds the size: a retained record over the byte bound and a snapshot over the total bound are refused with a typed error, never truncated', async () => {
    await expect(p.snapshotOf(fakeTx([row(1, { payload: { conditions: 'x'.repeat(COUNSEL_MAX_RECORD_BYTES + 1) } })]), COUNSEL_KIND, 'EG', T)).rejects.toMatchObject({ code: 'RECORD_TOO_LARGE' });
    const each = Math.floor(COUNSEL_MAX_RECORD_BYTES / 2); // under the record bound; enough rows to pass the total bound
    const many = Array.from({ length: MAX_SNAPSHOT_ROWS }, (_, i) => row(i + 1, { payload: { conditions: 'y'.repeat(each) } }));
    expect(COUNSEL_MAX_RECORD_BYTES * 1 > each && each * MAX_SNAPSHOT_ROWS > COUNSEL_MAX_SNAPSHOT_BYTES).toBe(true);
    await expect(p.snapshotOf(fakeTx(many), COUNSEL_KIND, 'EG', T)).rejects.toMatchObject({ code: 'SNAPSHOT_TOO_LARGE' });
  });

  it('the library builder failures stay loud and typed (cap, forbidden key); an ended superseded row leaves the snapshot, a superseded row without effectiveTo does not', async () => {
    const live = Array.from({ length: MAX_SNAPSHOT_ROWS + 1 }, (_, i) => row(i + 1, { status: 'SUPERSEDED', effectiveTo: null })); // R4 violation: no effectiveTo
    await expect(p.snapshotOf(fakeTx(live), COUNSEL_KIND, 'EG', T)).rejects.toMatchObject({ code: 'TOO_MANY_ROWS' });
    const ended = Array.from({ length: 40 }, (_, i) => row(i + 1, { status: 'SUPERSEDED', effectiveTo: new Date(T.getTime() - 1000 - i) })).concat([row(41)]);
    expect((await p.snapshotOf(fakeTx(ended), COUNSEL_KIND, 'EG', T)).rows.map((r) => r.version)).toEqual([41]);
    await expect(p.snapshotOf(fakeTx([row(1, { payload: { approvedBy: 'x' } })]), COUNSEL_KIND, 'EG', T)).rejects.toMatchObject({ code: 'FORBIDDEN_RECORD_KEY' });
    expect(isCounselPublishFailure(new CounselPublishError('RECORD_TOO_LARGE'))).toBe(true);
    expect(isCounselPublishFailure(new Error('db down'))).toBe(false);
  });

  it('same rows and same asOf give byte-identical snapshots whatever the row order (R5)', async () => {
    const rows = [row(1, { status: 'SUPERSEDED', effectiveTo: new Date('2026-12-15T00:00:00Z') }), row(2, { effectiveFrom: new Date('2026-12-15T00:00:00Z') })];
    const a = JSON.stringify(await p.snapshotOf(fakeTx(rows), COUNSEL_KIND, 'EG', T));
    const b = JSON.stringify(await p.snapshotOf(fakeTx([...rows].reverse()), COUNSEL_KIND, 'EG', T));
    expect(a).toBe(b);
  });
});
