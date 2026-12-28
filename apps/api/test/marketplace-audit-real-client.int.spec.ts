import { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AUDIT_RECORDED_EVENT } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { marketplaceAuditExtend } from '../src/marketplace-audit/marketplace-audit-public';
import { AuditReads } from '../src/marketplace-audit/audit-reads';

/**
 * AH-C2 P12-19 PR C, REAL Prisma 7 client on a real PostgreSQL (private per-run database from test/global-setup.ts), no Nest bootstrap, no network.
 *  T2: atomicity of the audit outbox write with the business write, N >= 1000 transactions, every 7th rolled back, every 11th a createMany of 3.
 *  Gate 3: `metadata IS NULL` rows are handled on the write side (every way of saying "no metadata") and on the read side (legacy rows with a NULL column).
 * The business table is a test-only table created here (`w_biz`): the Marketplace has no table whose only job is to be written next to an audit row.
 */
const N = 1000;
type Evt = { dedupeKey: string; target: string; type: string; payload: { sourceDb: string; targets: string[]; profile?: string; data: { v: number; profile: string; row: { id: string; actor: string; resourceId: string | null; metadata: unknown; createdAt: string } } } };

describe('P12-19 PR C: audit outbox on the REAL Marketplace client', () => {
  let base: PrismaService;
  let ext: PrismaService;
  const MODE = 'AUDIT_OUTBOX_MODE';
  let saved: string | undefined;
  const events = async (): Promise<Evt[]> => (await base.outboxEvent.findMany({ where: { type: AUDIT_RECORDED_EVENT }, orderBy: { createdAt: 'asc' } })) as unknown as Evt[];
  const bizIds = async (): Promise<string[]> => (await base.$queryRawUnsafe<{ id: string }[]>('SELECT id FROM w_biz')).map((r) => r.id);

  beforeAll(async () => {
    saved = process.env[MODE]; process.env[MODE] = 'outbox';
    base = new PrismaService(); await base.$connect();
    await base.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS w_biz (id text PRIMARY KEY)');
    ext = marketplaceAuditExtend(base);
    expect(ext).not.toBe(base); // mode outbox returns an extended client
  });
  afterAll(async () => { await base.$executeRawUnsafe('DROP TABLE IF EXISTS w_biz'); await base.$disconnect(); if (saved === undefined) delete process.env[MODE]; else process.env[MODE] = saved; });
  beforeEach(async () => { await base.$executeRawUnsafe('TRUNCATE w_biz'); await base.outboxEvent.deleteMany({}); await base.auditLog.deleteMany({}); });

  it(`T2 atomicity: ${N} business transactions (every 7th rolled back, every 11th a createMany of 3): events lost 0, business rows without event 0, events without business row 0, local AuditLog rows 0`, async () => {
    const committed = new Map<string, string[]>(); // business id -> audit ids returned to the caller
    const one = async (i: number) => {
      const biz = `biz-${i}`; const ids: string[] = []; const rollback = i % 7 === 0; const many = i % 11 === 0;
      try {
        await ext.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('INSERT INTO w_biz (id) VALUES ($1)', biz);
          if (many) {
            const rows = [0, 1, 2].map((k) => ({ actor: `u${i}`, action: `t.many.${k}`, resource: 'Biz', resourceId: biz, metadata: { i, k } }));
            const r = await tx.auditLog.createMany({ data: rows });
            expect(r.count).toBe(3);
          } else {
            const row = await tx.auditLog.create({ data: { actor: `u${i}`, action: 't.one', resource: 'Biz', resourceId: biz, metadata: { i } } });
            expect(typeof row.id).toBe('string'); // the id the caller holds is the id the owner will store
            ids.push(row.id);
          }
          if (rollback) throw new Error('business failure');
        });
        committed.set(biz, ids);
      } catch (e) { if (!rollback) throw e; }
    };
    for (let start = 0; start < N; start += 8) await Promise.all(Array.from({ length: Math.min(8, N - start) }, (_, k) => one(start + k)));

    const expectedBiz = Array.from({ length: N }, (_, i) => i).filter((i) => i % 7 !== 0).map((i) => `biz-${i}`).sort();
    const evts = await events();
    const evtBiz = evts.map((e) => e.payload.data.row.resourceId as string);
    expect((await bizIds()).sort()).toEqual(expectedBiz); // committed business rows are exactly the non-rolled-back ones
    const expectedEvents = expectedBiz.reduce((n, b) => n + (Number(b.slice(4)) % 11 === 0 ? 3 : 1), 0);
    expect(evts).toHaveLength(expectedEvents); // lost 0, orphan 0 (a rolled-back write leaves no event)
    expect([...new Set(evtBiz)].sort()).toEqual(expectedBiz); // business rows without event 0, events without business row 0
    expect(new Set(evts.map((e) => e.dedupeKey)).size).toBe(evts.length); // one id, one event
    for (const [biz, ids] of committed) for (const id of ids) expect(evts.some((e) => e.payload.data.row.id === id && e.payload.data.row.resourceId === biz)).toBe(true); // returned id == event id
    expect(await base.auditLog.count()).toBe(0); // the local table gets no audit write
    expect(evts.every((e) => e.target === 'DB:PLATFORM' && e.payload.sourceDb === 'MARKETPLACE' && e.payload.targets[0] === 'PLATFORM' && e.payload.data.profile === 'actor')).toBe(true);
  }, 300_000);

  it('T3 a failing outbox insert fails the business transaction (no best-effort audit): business row not committed, error surfaced', async () => {
    await base.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION w_block_outbox() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'outbox blocked'; END $$ LANGUAGE plpgsql`);
    await base.$executeRawUnsafe('CREATE TRIGGER w_block BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION w_block_outbox()');
    try {
      await expect(ext.$transaction(async (tx) => { await tx.$executeRawUnsafe(`INSERT INTO w_biz (id) VALUES ('blocked')`); await tx.auditLog.create({ data: { actor: 'u', action: 'a', resource: 'Biz', resourceId: 'blocked' } }); })).rejects.toThrow();
      expect(await bizIds()).toEqual([]);
    } finally { await base.$executeRawUnsafe('DROP TRIGGER IF EXISTS w_block ON "OutboxEvent"'); await base.$executeRawUnsafe('DROP FUNCTION IF EXISTS w_block_outbox()'); }
  });

  describe('gate 3: metadata IS NULL', () => {
    const NULLS: Array<[string, Record<string, unknown>]> = [
      ['omitted', {}], ['undefined', { metadata: undefined }], ['literal null', { metadata: null }], ['Prisma.DbNull', { metadata: Prisma.DbNull }], ['Prisma.JsonNull', { metadata: Prisma.JsonNull }],
    ];
    it.each(NULLS)('write side: metadata %s becomes an event whose row.metadata is null, the caller gets metadata null, nothing is written locally', async (label, extra) => {
      const row = await ext.auditLog.create({ data: { actor: 'u', action: `t.null.${label}`, resource: 'Biz', resourceId: label, ...extra } as never });
      expect(row.metadata).toBeNull();
      const evts = await events();
      expect(evts).toHaveLength(1);
      expect(evts[0].payload.data.row).toMatchObject({ id: row.id, actor: 'u', resourceId: label, metadata: null });
      expect(await base.auditLog.count()).toBe(0);
    });
    it('createMany with a mix of null and object metadata keeps each row as given', async () => {
      await ext.auditLog.createMany({ data: [{ actor: 'u', action: 'm.0', resource: 'Biz' }, { actor: 'u', action: 'm.1', resource: 'Biz', metadata: { a: 1 } }, { actor: 'u', action: 'm.2', resource: 'Biz', metadata: Prisma.DbNull }] as never });
      const m = new Map((await events()).map((e) => [e.payload.data.row.id, e.payload.data.row.metadata]));
      expect([...m.values()].filter((v) => v === null)).toHaveLength(2);
      expect([...m.values()].filter((v) => v !== null)).toEqual([{ a: 1 }]);
    });
    it('read side: legacy local rows with a NULL metadata column are returned as metadata null (mode off path) and are matched by an IS NULL filter', async () => {
      await base.$executeRawUnsafe(`INSERT INTO "AuditLog" (id, actor, action, resource, "resourceId", metadata, "createdAt") VALUES ('legacy-null', 'u', 'legacy.null', 'Biz', 'r', NULL, now()), ('legacy-obj', 'u', 'legacy.obj', 'Biz', 'r', '{"a":1}', now())`);
      process.env[MODE] = 'off';
      try {
        const reads = new AuditReads(base);
        const all = await reads.findMany({ where: { resource: 'Biz' }, orderBy: { id: 'asc' } });
        expect(all.map((r) => [r.id, r.metadata])).toEqual([['legacy-null', null], ['legacy-obj', { a: 1 }]]);
        expect(await reads.count({ metadata: { equals: Prisma.DbNull } })).toBe(1);
        expect((await reads.findById('legacy-null'))?.metadata).toBeNull();
      } finally { process.env[MODE] = 'outbox'; }
    });
  });
});
