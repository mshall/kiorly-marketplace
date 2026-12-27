import { EMPTY_CONTROL_PLANE, PAY_CONTROL_PLANE_KIND, PAY_CONTROL_PLANE_RECORD_ID, PAY_CONTROL_PLANE_REPLICA_MODEL } from '@kiorly/platform/pay/pay-control-plane-public';
import { GrowthConfigService } from './growth-config.service';
import {
  PAY_CP_MAX_RECORD_BYTES, PAY_CP_MAX_SNAPSHOT_BYTES, PAY_CP_PUBLISH_ENV, PayControlPlanePublisher, isPayCpPublishFailure, isPayCpPublished, payCpPublishEnabled, type PayCpTx,
} from './pay-control-plane-publisher';

/** Pure checks with fake transactions and a fake replica (no database): the switch, the published row family, ordering of replica versions, the size bounds, the loud typed failures and that the three write hooks of GrowthConfigService publish inside their transaction only while the switch is on. Test documents only (the empty control plane); no value of any kind is set. */
const T = new Date('2027-01-01T09:00:00Z');
type R = { id: string; version: number; status: string; effectiveFrom: Date | null; effectiveTo: Date | null; ticket: string | null; payload: unknown };
const row = (version: number, over: Partial<R> = {}): R => ({ id: `id-${version}`, version, status: 'ACTIVE', effectiveFrom: new Date('2026-12-01T00:00:00Z'), effectiveTo: null, ticket: 'T-1', payload: EMPTY_CONTROL_PLANE, ...over });
const fakeTx = (rows: R[], log: string[] = []): PayCpTx => ({ growthConfigVersion: { findMany: async () => rows }, $executeRaw: async () => { log.push('lock'); return 0; } });
const fakeReplica = () => { const calls: { tx: unknown; source: string; targets: string[]; change: { model: string; recordId: string; version: number; data: Record<string, unknown> } }[] = []; return { calls, svc: { publishChange: async (tx: unknown, source: string, targets: string[], change: never) => { calls.push({ tx, source, targets, change }); } } as never }; };
const on = (p: PayControlPlanePublisher) => { p.enabled = () => true; p.isReal = () => false; return p; };

describe('PayControlPlanePublisher (no database)', () => {
  it('is OFF by default: only the exact value "on" switches it on', () => {
    expect(payCpPublishEnabled({})).toBe(false);
    for (const v of ['', 'off', 'true', '1', 'yes', 'onn']) expect(payCpPublishEnabled({ [PAY_CP_PUBLISH_ENV]: v })).toBe(false);
    for (const v of ['on', 'ON', ' On ']) expect(payCpPublishEnabled({ [PAY_CP_PUBLISH_ENV]: v })).toBe(true);
  });

  it('only the GLOBAL PAY_CONTROL_PLANE row family is published; every other kind and scope is not', () => {
    expect(isPayCpPublished(PAY_CONTROL_PLANE_KIND, 'GLOBAL', '')).toBe(true);
    expect(isPayCpPublished(PAY_CONTROL_PLANE_KIND, 'MARKET', 'EG')).toBe(false);
    expect(isPayCpPublished(PAY_CONTROL_PLANE_KIND, 'GLOBAL', 'EG')).toBe(false);
    expect(isPayCpPublished('MARKET_PROFILE', 'GLOBAL', '')).toBe(false);
    expect(isPayCpPublished('COMMISSION_COUNSEL_SIGNOFF', 'MARKET', 'EG')).toBe(false);
  });

  it('with the switch off nothing is touched, whatever the row (mutation guard: this is the byte-for-byte old path)', async () => {
    const { calls, svc } = fakeReplica(); const p = new PayControlPlanePublisher(svc); const log: string[] = [];
    expect(p.applies(PAY_CONTROL_PLANE_KIND, 'GLOBAL', '')).toBe(false);
    expect(await p.publish(fakeTx([row(1)], log), PAY_CONTROL_PLANE_KIND, 'GLOBAL', '', T)).toBe(false);
    expect(calls).toHaveLength(0); expect(log).toHaveLength(0);
  });

  it('on: publishes the whole allow-listed snapshot through the TRANSACTION client under the replica model and record id, to PLATFORM only, after taking the advisory lock', async () => {
    const { calls, svc } = fakeReplica(); const p = on(new PayControlPlanePublisher(svc)); const log: string[] = []; const tx = fakeTx([row(1, { status: 'SUPERSEDED', effectiveTo: new Date('2026-12-15T00:00:00Z') }), row(2, { effectiveFrom: new Date('2026-12-15T00:00:00Z') })], log);
    expect(await p.publish(tx, PAY_CONTROL_PLANE_KIND, 'GLOBAL', '', T)).toBe(true);
    expect(log).toEqual(['lock']); expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.tx).toBe(tx); expect(c.source).toBe('MARKETPLACE'); expect(c.targets).toEqual(['PLATFORM']);
    expect(c.change.model).toBe(PAY_CONTROL_PLANE_REPLICA_MODEL); expect(c.change.recordId).toBe(PAY_CONTROL_PLANE_RECORD_ID);
    const snap = c.change.data as { scope: string; asOf: string; rows: Record<string, unknown>[] };
    expect(snap.scope).toBe('GLOBAL'); expect(snap.asOf).toBe(T.toISOString());
    expect(snap.rows.map((r) => r.version)).toEqual([2]); // the ended superseded row left the snapshot
    expect(Object.keys(snap.rows[0]!).sort()).toEqual(['effectiveFrom', 'effectiveTo', 'id', 'proposedDefault', 'record', 'status', 'version']); // no ticket, createdBy, approvedBy, reason, checksum...
    expect(JSON.stringify(snap)).not.toContain('T-1');
  });

  it('a row that is not the published family returns false even when on, and the default marker is only a boolean', async () => {
    const { calls, svc } = fakeReplica(); const p = on(new PayControlPlanePublisher(svc));
    expect(await p.publish(fakeTx([]), 'MARKET_PROFILE', 'GLOBAL', '', T)).toBe(false);
    expect(await p.publish(fakeTx([]), PAY_CONTROL_PLANE_KIND, 'MARKET', 'EG', T)).toBe(false);
    expect(calls).toHaveLength(0);
    const snap = await p.snapshotOf(fakeTx([row(1, { ticket: 'PROPOSED_DEFAULT', effectiveFrom: new Date(0) })]), T);
    expect(snap.rows[0]!.proposedDefault).toBe(true); expect(JSON.stringify(snap)).not.toContain('PROPOSED_DEFAULT');
  });

  it('replica versions are strictly increasing even for two publishes in the same millisecond (the outbox dedupes on model, record and version)', async () => {
    const { calls, svc } = fakeReplica(); const p = on(new PayControlPlanePublisher(svc)); const real = Date.now; Date.now = () => 1_800_000_000_000;
    try { for (let i = 0; i < 3; i++) await p.publish(fakeTx([row(1)]), PAY_CONTROL_PLANE_KIND, 'GLOBAL', '', T); } finally { Date.now = real; }
    const v = calls.map((c) => c.change.version); expect(v[1]! > v[0]! && v[2]! > v[1]!).toBe(true);
    expect(new Set(v).size).toBe(3);
  });

  it('no replica transport: real payment mode refuses (typed, rolls the write back); outside real mode a warning and false', async () => {
    const p = on(new PayControlPlanePublisher()); let touched = 0; const tx = { ...fakeTx([row(1)]), $executeRaw: async () => { touched++; return 0; } };
    p.isReal = () => true;
    const e = await p.publish(tx, PAY_CONTROL_PLANE_KIND, 'GLOBAL', '', T).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'NO_REPLICA_TRANSPORT' }); expect(isPayCpPublishFailure(e)).toBe(true);
    p.isReal = () => false;
    expect(await p.publish(tx, PAY_CONTROL_PLANE_KIND, 'GLOBAL', '', T)).toBe(false);
    expect(touched).toBe(0);
  });

  it('bounds the size and fails loud, never truncating: record bytes, snapshot bytes, the 20-row cap with a superseded row that has no effectiveTo, a malformed document', async () => {
    const p = on(new PayControlPlanePublisher(fakeReplica().svc));
    await expect(p.snapshotOf(fakeTx([row(1, { payload: { ...EMPTY_CONTROL_PLANE, pad: 'x'.repeat(PAY_CP_MAX_RECORD_BYTES + 1) } })]), T)).rejects.toMatchObject({ code: expect.stringMatching(/RECORD_TOO_LARGE|BAD_RECORD/) });
    expect(PAY_CP_MAX_RECORD_BYTES).toBeLessThan(PAY_CP_MAX_SNAPSHOT_BYTES);
    const live = Array.from({ length: 21 }, (_, i) => row(i + 1, { status: 'SUPERSEDED', effectiveTo: null }));
    await expect(p.snapshotOf(fakeTx(live), T)).rejects.toMatchObject({ code: 'TOO_MANY_ROWS' });
    const ended = Array.from({ length: 40 }, (_, i) => row(i + 1, { status: 'SUPERSEDED', effectiveTo: new Date(T.getTime() - 1000 - i) })).concat([row(41)]);
    expect((await p.snapshotOf(fakeTx(ended), T)).rows.map((r) => r.version)).toEqual([41]);
    await expect(p.snapshotOf(fakeTx([row(1, { payload: { notADocument: true } })]), T)).rejects.toMatchObject({ code: 'BAD_RECORD' });
    expect(isPayCpPublishFailure(new Error('db down'))).toBe(false);
  });

  it('same rows and same asOf give byte-identical snapshots whatever the row order (idempotent republish)', async () => {
    const p = on(new PayControlPlanePublisher(fakeReplica().svc));
    const rows = [row(1, { status: 'SUPERSEDED', effectiveTo: new Date('2026-12-15T00:00:00Z') }), row(2, { effectiveFrom: new Date('2026-12-15T00:00:00Z') })];
    expect(JSON.stringify(await p.snapshotOf(fakeTx(rows), T))).toBe(JSON.stringify(await p.snapshotOf(fakeTx([...rows].reverse()), T)));
  });

  it('republishAll reports a typed failure instead of throwing, and rethrows anything else', async () => {
    const p = on(new PayControlPlanePublisher(fakeReplica().svc));
    const mk = (rows: R[]) => ({ $transaction: async (f: (t: PayCpTx) => Promise<boolean>) => f(fakeTx(rows)) }) as never;
    expect(await p.republishAll(mk([row(1)]), T)).toEqual({ published: 1, failed: [] });
    expect(await p.republishAll(mk([row(1, { payload: { notADocument: true } })]), T)).toEqual({ published: 0, failed: [{ code: 'BAD_RECORD' }] });
    await expect(p.republishAll({ $transaction: async () => { throw new Error('db down'); } } as never, T)).rejects.toThrow('db down');
    const off = new PayControlPlanePublisher(fakeReplica().svc);
    expect(await off.republishAll(mk([row(1)]), T)).toEqual({ published: 0, failed: [] });
  });
});

/** The three transaction hooks of GrowthConfigService with a fake Prisma: the status change, the audit row and the snapshot commit in ONE transaction; a publish failure rolls the whole write back; off = the old path without a transaction. */
describe('GrowthConfigService hooks for the pay control plane (fake Prisma)', () => {
  const base = { id: 'id-9', status: 'PENDING_APPROVAL', checksum: 'c0', kind: PAY_CONTROL_PLANE_KIND, scope: 'GLOBAL', scopeId: '', version: 9 };
  const mkPrisma = (opts: { failPublish?: boolean } = {}) => {
    const events: string[] = [];
    const tx = {
      growthConfigVersion: {
        updateMany: async () => { events.push('update'); return { count: 1 }; },
        findUnique: async () => ({ ...base, status: 'APPROVED', ticket: 'T-2', checksum: 'c1' }),
        findMany: async () => [row(9, { status: 'APPROVED' })],
      },
      auditLog: { create: async () => { events.push('audit'); return {}; } },
      $executeRaw: async () => { events.push('lock'); return 0; },
    };
    const prisma = {
      growthConfigVersion: { updateMany: async () => { events.push('direct-update'); return { count: 1 }; }, findUnique: async () => ({ ...base, status: 'APPROVED', ticket: 'T-2', checksum: 'c1' }) },
      auditLog: { create: async () => { events.push('direct-audit'); return {}; } },
      $transaction: async (f: (t: unknown) => Promise<unknown>) => { events.push('begin'); try { const r = await f(tx); events.push('commit'); return r; } catch (e) { events.push('rollback'); throw e; } },
    };
    const replica = { publishChange: async () => { events.push('publish'); if (opts.failPublish) throw new Error('outbox down'); } } as never;
    return { events, prisma: prisma as never, replica };
  };
  const move = (svc: GrowthConfigService, t: string) => (svc as unknown as { move: (...a: unknown[]) => Promise<unknown> }).move('actor', t, base, { status: 'APPROVED' }, ['PENDING_APPROVAL'], T);

  it('on: approve and withdraw commit the status change, the audit row and the snapshot in one transaction, in that order', async () => {
    for (const t of ['approve', 'withdraw']) {
      const { events, prisma, replica } = mkPrisma(); const p = on(new PayControlPlanePublisher(replica));
      await move(new GrowthConfigService(prisma, undefined, p), t);
      expect(events).toEqual(['begin', 'update', 'audit', 'lock', 'publish', 'commit']);
    }
  });

  it('on: a publish failure rolls the whole write back and the approver sees the error (no committed approval without its snapshot)', async () => {
    const { events, prisma, replica } = mkPrisma({ failPublish: true }); const p = on(new PayControlPlanePublisher(replica));
    await expect(move(new GrowthConfigService(prisma, undefined, p), 'approve')).rejects.toThrow('outbox down');
    expect(events).toEqual(['begin', 'update', 'audit', 'lock', 'publish', 'rollback']);
  });

  it('off (default) and a transition that does not change the published set: the old path, no transaction, no publish', async () => {
    const { events, prisma, replica } = mkPrisma(); const p = new PayControlPlanePublisher(replica); // switch off
    await move(new GrowthConfigService(prisma, undefined, p), 'approve');
    expect(events).toEqual(['direct-update', 'direct-audit']);
    const second = mkPrisma(); const q = on(new PayControlPlanePublisher(second.replica));
    await move(new GrowthConfigService(second.prisma, undefined, q), 'submit');
    expect(second.events).toEqual(['direct-update', 'direct-audit']);
  });

  it('another kind or a MARKET scope never takes the transaction path, even when on', async () => {
    const { events, prisma, replica } = mkPrisma(); const p = on(new PayControlPlanePublisher(replica));
    await (new GrowthConfigService(prisma, undefined, p) as unknown as { move: (...a: unknown[]) => Promise<unknown> }).move('actor', 'approve', { ...base, kind: 'MARKET_PROFILE' }, { status: 'APPROVED' }, ['PENDING_APPROVAL'], T);
    expect(events).toEqual(['direct-update', 'direct-audit']);
  });
});
