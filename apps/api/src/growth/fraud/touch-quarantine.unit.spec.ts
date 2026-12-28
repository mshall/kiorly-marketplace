import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ModelDataService } from '../attribution-models/model-data.service';
import { GrowthRollupService } from '../analytics/rollup.service';
import { FraudHoldService } from './fraud-hold.service';
import { quarantinedTouchIds, TOUCH_QUARANTINE_ACTION, TOUCH_QUARANTINE_SOURCE } from './quarantine';

/**
 * AH-C2 P12-26 (AuditLog C1): the quarantine decision input is the Marketplace-owned `GrowthTouchQuarantine` row (key `touchId`), written in the same transaction
 * as the quarantine audit event. The TypeScript readers and the three raw rollup `NOT EXISTS` clauses read that table in every audit mode, so an empty or unreachable
 * audit owner can never put a quarantined touch back into a report. No database, no network.
 */
const MODE = 'AUDIT_OUTBOX_MODE';
let saved: string | undefined;
beforeEach(() => { saved = process.env[MODE]; delete process.env[MODE]; });
afterEach(() => { if (saved === undefined) delete process.env[MODE]; else process.env[MODE] = saved; });

const DAY = 86_400_000;
/** Any read of the audit table (directly or through the audit read port's local fallback) fails the test. */
const noAudit = new Proxy({}, { get: (_t, k) => { throw new Error(`audit table read: auditLog.${String(k)}`); } });
const marker = (rows: Array<{ touchId: string }> = [{ touchId: 't1' }, { touchId: 't2' }]) => ({ findMany: jest.fn(async (..._a: unknown[]) => rows), createMany: jest.fn(async (..._a: unknown[]) => ({ count: 1 })) });
const dbWith = (m = marker()) => ({ growthTouchQuarantine: m, auditLog: noAudit });

describe.each(['off', 'outbox'])('quarantine readers read GrowthTouchQuarantine (mode %s, no audit owner bound)', (mode) => {
  beforeEach(() => { process.env[MODE] = mode; });

  it('fraud/quarantine.ts quarantinedTouchIds: the last 400 days, at most 100 000 rows, newest first (bounds kept from the audit read)', async () => {
    const m = marker([{ touchId: 't1' }, { touchId: 't1' }, { touchId: 't3' }]); const now = new Date('2026-12-28T00:00:00Z');
    expect(await quarantinedTouchIds(dbWith(m) as never, now)).toEqual(['t1', 't3']);
    expect(m.findMany).toHaveBeenCalledWith({ where: { quarantinedAt: { gte: new Date(now.getTime() - 400 * DAY) } }, select: { touchId: true }, orderBy: { quarantinedAt: 'desc' }, take: 100_000 });
  });

  it('ModelDataService.quarantinedIds: since minus 400 days, at most 100 000 rows', async () => {
    const m = marker(); const since = new Date('2026-12-01T00:00:00Z');
    expect([...(await new ModelDataService(dbWith(m) as never, {} as never).quarantinedIds(since))]).toEqual(['t1', 't2']);
    expect(m.findMany).toHaveBeenCalledWith({ where: { quarantinedAt: { gte: new Date(since.getTime() - 400 * DAY) } }, select: { touchId: true }, orderBy: { quarantinedAt: 'desc' }, take: 100_000 });
  });

  it('FraudHoldService.quarantinedTouchIds: every marker since `since`', async () => {
    const m = marker(); const since = new Date('2026-12-01T00:00:00Z');
    expect(await new FraudHoldService(dbWith(m) as never, {} as never, {} as never, {} as never).quarantinedTouchIds(since)).toEqual(['t1', 't2']);
    expect(m.findMany).toHaveBeenCalledWith({ where: { quarantinedAt: { gte: since } }, select: { touchId: true } });
  });

  it('rollup: the 5 raw statements (visitor stream 1, booking facts 3, revenue 1) exclude through GrowthTouchQuarantine and never name AuditLog', async () => {
    const q = jest.fn(async (..._a: unknown[]) => []);
    const svc = new GrowthRollupService({ $queryRaw: q, auditLog: noAudit } as never) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const d = new Date('2026-12-01');
    await svc.visitorStream('EG', d, d); await svc.bookingFacts('EG', d, d); await svc.revenue('EG', d, d);
    const sqls = q.mock.calls.map((c) => (c[0] as { sql: string }).sql);
    expect(sqls).toHaveLength(5);
    for (const s of sqls) { expect(s).not.toMatch(/AuditLog|touch_quarantine|"id" = ANY\(/); expect(s.match(/NOT EXISTS \(SELECT 1 FROM "GrowthTouchQuarantine" q WHERE q\."touchId" = (p|t)\."id"\)/g)).toHaveLength(1); }
    expect(sqls[0]).toContain('q."touchId" = p."id"'); expect(sqls.slice(1).every((s) => s.includes('q."touchId" = t."id"'))).toBe(true);
  });
});

describe('FraudHoldService.quarantineTouch writes the audit event and the marker in ONE transaction', () => {
  const setup = (failMarker = false) => {
    const order: string[] = [];
    const tx = {
      auditLog: { create: jest.fn(async (..._a: unknown[]) => { order.push('audit'); return {}; }) },
      growthTouchQuarantine: { createMany: jest.fn(async (..._a: unknown[]) => { order.push('marker'); if (failMarker) throw new Error('marker insert failed'); return { count: 1 }; }) },
    };
    const db = { $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)), auditLog: noAudit, growthTouchQuarantine: noAudit };
    return { db, tx, order };
  };

  it('the audit event keeps its old shape; the marker is idempotent (skipDuplicates) and both go through the transaction client only', async () => {
    const { db, tx, order } = setup();
    await new FraudHoldService(db as never, {} as never, {} as never, {} as never).quarantineTouch('t9');
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['audit', 'marker']);
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: { actor: 'system:fraud', action: TOUCH_QUARANTINE_ACTION, resource: 'GrowthTouchpoint', resourceId: 't9', metadata: { reversible: true } } });
    expect(tx.growthTouchQuarantine.createMany).toHaveBeenCalledWith({ data: [{ touchId: 't9', source: TOUCH_QUARANTINE_SOURCE }], skipDuplicates: true });
  });

  it('a failing marker insert rejects the transaction (never swallowed inside quarantineTouch); apply() reports it as failed', async () => {
    const { db } = setup(true);
    const svc = new FraudHoldService(db as never, {} as never, {} as never, {} as never);
    await expect(svc.quarantineTouch('t9')).rejects.toThrow('marker insert failed');
    expect(await svc.apply('QUARANTINE_TOUCH', { relationshipIds: [], touchRef: 't9' })).toBe('failed: marker insert failed');
  });
});

describe('grep guard: no quarantine reader still uses the audit table or the audit read port', () => {
  const SRC = join(__dirname, '../..');
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); if (/^(node_modules|dist|generated)$/.test(n)) return []; return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(n) && !/\.spec\.ts$/.test(n) ? [p] : []; });
  const files = walk(SRC).map((p) => ({ rel: relative(SRC, p), text: readFileSync(p, 'utf8') }));

  it('the action literal lives only in fraud/quarantine.ts; the one writer uses the constant', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter((f) => f.text.includes(TOUCH_QUARANTINE_ACTION)).map((f) => f.rel)).toEqual(['growth/fraud/quarantine.ts']);
    expect(files.filter((f) => /\bTOUCH_QUARANTINE_ACTION\b/.test(f.text)).map((f) => f.rel).sort()).toEqual(['growth/fraud/fraud-hold.service.ts', 'growth/fraud/quarantine.ts']);
  });

  it('no raw SQL in src names the AuditLog table any more (the rollup was the last one)', () => {
    expect(files.filter((f) => /\b(FROM|JOIN)\s+"AuditLog"/i.test(f.text)).map((f) => f.rel)).toEqual([]);
  });

  it('the report callers pass the database client to quarantinedTouchIds, never an audit read port', () => {
    const calls = files.flatMap((f) => [...f.text.matchAll(/quarantinedTouchIds\(([^)]*)\)/g)].map((m) => `${f.rel}:${m[1]}`)).filter((c) => !c.startsWith('growth/fraud/'));
    expect(calls.sort()).toEqual(['growth/admin/growth-admin.service.ts:this.prisma', 'growth/admin/growth-admin.service.ts:this.prisma', 'growth/admin/growth-overview.source.ts:this.prisma', 'growth/attribution-models/model-data.service.ts:this.prisma, since', 'growth/cohorts/cohort-data.service.ts:this.prisma']);
    // the table is read in growth/fraud only: the analytics modules keep their closed table set (g01-s12-r006-analytics.unit.spec.ts)
    expect(files.filter((f) => /\.growthTouchQuarantine\b/.test(f.text)).map((f) => f.rel).sort()).toEqual(['growth/fraud/fraud-hold.service.ts', 'growth/fraud/quarantine.ts']);
  });

  it('rollup.service.ts builds the marker predicate in one place and uses it for exactly the 3 raw statements groups', () => {
    const t = files.find((f) => f.rel === 'growth/analytics/rollup.service.ts')!.text;
    expect(t.match(/"GrowthTouchQuarantine"/g)).toHaveLength(1);
    expect(t.match(/this\.notQuarantined\('(p|t)'\)/g)).toEqual(["this.notQuarantined('p')", "this.notQuarantined('t')", "this.notQuarantined('t')"]);
    expect(t).not.toMatch(/AuditReads|auditReadsFor|readsLocalTable/);
  });
});
