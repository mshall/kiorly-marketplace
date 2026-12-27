import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ApiError } from '@kiorly/platform/common/errors';
import { AuditReads, AuditOwnerReader, AuditReadRow } from './audit-reads';
import { ModelDataService } from '../growth/attribution-models/model-data.service';
import { FraudHoldService } from '../growth/fraud/fraud-hold.service';
import { FraudCaseService } from '../growth/fraud/case.service';
import { quarantinedTouchIds } from '../growth/fraud/quarantine';
import { GrowthConfigService } from '../growth/config/growth-config.service';
import { IntegrationService } from '../growth/integrations/integration.service';
import { IntegrationsCenterService } from '../growth/integrations-center/integrations-center.service';
import { LifecycleAdminController } from '../growth/lifecycle/lifecycle-admin.controller';
import { GrowthAdminService } from '../growth/admin/growth-admin.service';
import { ReferralQualificationService } from '../growth/referral/referral-qualification.service';
import { GrowthRollupService } from '../growth/analytics/rollup.service';
import { loadCase } from '../revenue-assurance/ra-dossier';

/**
 * AH-C2 P12-19 PR D: every read of the Marketplace `AuditLog` goes through the `AuditReads` port. No database, no network.
 *  1. guard: no direct AuditLog read outside the port (13 typed reads + 3 raw SQL reads were migrated)
 *  2. parity in mode off: each site still reads the local table with the same arguments and keeps its old result
 *  3. matrix in mode outbox: each site is a typed 503 AUDIT_READ_UNAVAILABLE when the owner is unbound, throws or answers malformed; the (empty) local table is never read
 */
const SRC = join(__dirname, '..');
const MODE = 'AUDIT_OUTBOX_MODE';
let saved: string | undefined;
beforeEach(() => { saved = process.env[MODE]; delete process.env[MODE]; });
afterEach(() => { if (saved === undefined) delete process.env[MODE]; else process.env[MODE] = saved; });

// ───────────────────────────── 1. guard ─────────────────────────────
const READ_CALL = /\.auditLog\s*\.\s*(findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|count|aggregate|groupBy)\b/g;
const RAW_READ = /\b(FROM|JOIN)\s+"AuditLog"/gi;
interface Hit { file: string; rule: 'DIRECT_AUDITLOG_READ' | 'RAW_AUDITLOG_READ'; text: string }
export function scanDirectAuditReads(files: Array<{ path: string; content: string }>): Hit[] {
  const out: Hit[] = [];
  for (const f of files) {
    for (const m of f.content.matchAll(READ_CALL)) out.push({ file: f.path, rule: 'DIRECT_AUDITLOG_READ', text: m[0] });
    for (const m of f.content.matchAll(RAW_READ)) out.push({ file: f.path, rule: 'RAW_AUDITLOG_READ', text: m[0] });
  }
  return out;
}
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  if (/^(node_modules|dist|generated|\.git)$/.test(n)) return [];
  return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(n) && !/\.spec\.ts$/.test(n) ? [p] : [];
});

describe('CI guard: no AuditLog read outside the AuditReads port', () => {
  it('apps/api/src has 0 direct reads; the only raw mention is the mode-off branch of the rollup predicate (1)', () => {
    const files = walk(SRC).filter((p) => !/marketplace-audit\/audit-reads\.ts$/.test(p)).map((p) => ({ path: relative(SRC, p), content: readFileSync(p, 'utf8') }));
    expect(files.length).toBeGreaterThan(500); // the walk really saw the source tree
    const hits = scanDirectAuditReads(files);
    expect(hits).toEqual([{ file: 'growth/analytics/rollup.service.ts', rule: 'RAW_AUDITLOG_READ', text: expect.stringMatching(/FROM "AuditLog"/i) }]);
    // that one raw read is only reachable when the port says the local table is the source
    const rollup = readFileSync(join(SRC, 'growth/analytics/rollup.service.ts'), 'utf8');
    const at = rollup.indexOf('FROM "AuditLog"');
    expect(rollup.slice(rollup.lastIndexOf('\n', at - 200), at)).toMatch(/if \(this\.reads\.readsLocalTable\(\)\) return Prisma\.raw/);
  });
  it('the guard fires on a new typed read, a new raw read and a tx-bound read (a guard that cannot fail proves nothing)', () => {
    const bad = scanDirectAuditReads([
      { path: 'a.service.ts', content: 'await this.prisma.auditLog.findMany({});' },
      { path: 'b.service.ts', content: 'await tx.auditLog\n  .count({});' },
      { path: 'c.service.ts', content: 'await prisma.$queryRaw`SELECT 1 FROM "AuditLog" q`;' },
      { path: 'd.service.ts', content: 'await prisma.$queryRaw`SELECT 1 FROM x JOIN "AuditLog" q ON true`;' },
      { path: 'ok.service.ts', content: 'await this.prisma.auditLog.create({ data });' },
    ]);
    expect(bad.map((h) => `${h.file}:${h.rule}`)).toEqual(['a.service.ts:DIRECT_AUDITLOG_READ', 'b.service.ts:DIRECT_AUDITLOG_READ', 'c.service.ts:RAW_AUDITLOG_READ', 'd.service.ts:RAW_AUDITLOG_READ']);
  });
});

// ───────────────────────────── 2 + 3. parity and 503 matrix ─────────────────────────────
const row: AuditReadRow = { id: 'a1', actor: 'u1', action: 'x.y', resource: 'R', resourceId: 'r1', metadata: null, createdAt: new Date() };
type Method = 'findMany' | 'findFirst' | 'findUnique' | 'count';
const localDb = (extra: Record<string, unknown> = {}) => ({
  auditLog: { count: jest.fn(async (..._a: unknown[]) => 0), findMany: jest.fn(async (..._a: unknown[]): Promise<unknown[]> => []), findFirst: jest.fn(async (..._a: unknown[]): Promise<unknown> => null), findUnique: jest.fn(async (..._a: unknown[]): Promise<unknown> => null), create: jest.fn(async () => ({})) },
  ...extra,
});
const ownerOf = (o: Partial<AuditOwnerReader> = {}): AuditOwnerReader => ({ count: async () => 0, findMany: async () => [], findFirst: async () => null, findById: async () => null, ...o });
const status = async (p: Promise<unknown>) => { try { await p; return 'resolved'; } catch (e) { return e instanceof ApiError ? `${e.getStatus()} ${(e as unknown as { code?: string }).code ?? (e.getResponse() as { code?: string }).code}` : `other:${(e as Error).message}`; } };
const U = '503 AUDIT_READ_UNAVAILABLE';

interface Site {
  name: string;
  /** which local method the old code called and a subset of its old arguments */
  local: Method; args?: Record<string, unknown>;
  run: (db: ReturnType<typeof localDb>, reads: AuditReads) => Promise<unknown>;
  /** local table answer used for the parity run, and what the site must give back */
  rows?: unknown; expect?: (r: unknown) => void;
}
const SITES: Site[] = [
  { name: 'model-data.service quarantinedIds', local: 'findMany', args: { where: { action: 'growth.fraud.touch_quarantine' }, take: 100_000 }, rows: [{ ...row, resourceId: 't1' }, { ...row, resourceId: null }],
    run: (db, reads) => new ModelDataService(db as never, {} as never, reads).quarantinedIds(new Date('2026-12-01')), expect: (r) => expect([...(r as Set<string>)]).toEqual(['t1']) },
  { name: 'fraud-hold.service quarantinedTouchIds', local: 'findMany', args: { where: { action: 'growth.fraud.touch_quarantine' } }, rows: [{ ...row, resourceId: 't2' }],
    run: (db, reads) => new FraudHoldService(db as never, {} as never, {} as never, {} as never, reads).quarantinedTouchIds(new Date('2026-12-01')), expect: (r) => expect(r).toEqual(['t2']) },
  { name: 'fraud/quarantine.ts quarantinedTouchIds', local: 'findMany', args: { where: { action: 'growth.fraud.touch_quarantine' }, take: 100_000 }, rows: [{ ...row, resourceId: 't3' }, { ...row, resourceId: 't3' }],
    run: (_db, reads) => quarantinedTouchIds(reads), expect: (r) => expect(r).toEqual(['t3']) },
  { name: 'growth-config.service auditTrail', local: 'findMany', args: { where: { resource: 'GrowthConfigVersion', resourceId: 'v1' }, orderBy: { createdAt: 'asc' } }, rows: [row],
    run: (db, reads) => new GrowthConfigService(db as never, undefined, undefined, reads).auditTrail('v1'), expect: (r) => expect(Object.keys((r as object[])[0]).sort()).toEqual(['action', 'actor', 'createdAt', 'id', 'metadata']) },
  { name: 'growth-admin.service widgets (audit rows)', local: 'findMany', args: { take: 50, orderBy: { createdAt: 'desc' } }, rows: [row],
    run: (db, reads) => new GrowthAdminService(db as never, { resolve: async () => ({ version: 1, source: 'x', payload: {} }) } as never, {} as never, {} as never, { widgetRegistration: () => ({ findMany: async () => [] }) } as never, reads).widgets({}) },
  { name: 'growth-admin.service auditLog (list)', local: 'findMany', args: { orderBy: { createdAt: 'desc' }, take: 51 }, rows: [row],
    run: (db, reads) => new GrowthAdminService(db as never, {} as never, {} as never, {} as never, {} as never, reads).auditLog({}) },
  { name: 'integration.service confirmRealRun (request lookup)', local: 'findUnique', args: { where: { id: 'rq1' } }, rows: undefined,
    run: (db, reads) => new IntegrationService(db as never, {} as never, {} as never, {} as never, {} as never, reads).confirmRealRun('me', 'K' as never, 'rq1') },
  { name: 'integrations-center.service lastChecks', local: 'findMany', args: { where: { action: 'integration.check', resource: 'Integration' }, take: 200 }, rows: [{ ...row, resourceId: 'k1', actor: 'ops', metadata: { ok: true, detail: 'fine' } }],
    run: (db, reads) => (new IntegrationsCenterService(db as never, {} as never, {} as never, undefined, reads) as unknown as { lastChecks(): Promise<unknown> }).lastChecks(), expect: (r) => expect((r as Map<string, { ok: boolean; by: string }>).get('k1')).toMatchObject({ ok: true, by: 'ops' }) },
  { name: 'lifecycle-admin.controller liftApprove', local: 'findFirst', args: { where: { resource: 'CommunicationSuppression', resourceId: 's1', action: 'growth.lifecycle.suppression.lift_requested' } }, rows: null,
    run: (db, reads) => new LifecycleAdminController(db as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, reads).liftApprove({ sub: 'me' } as never, 's1') },
  { name: 'fraud/case.service decide CONFIRM (two-person request)', local: 'findFirst', args: { where: { action: 'growth.fraud.confirm_requested', resourceId: 'c1' }, orderBy: { createdAt: 'desc' } }, rows: null,
    run: (db, reads) => new FraudCaseService({ ...(db as object), fraudCase: { findUnique: async () => ({ status: 'OPEN' }) } } as never, {} as never, reads).decide('c1', 'me', { decision: 'CONFIRM' }, { twoPersonOnMoney: true, banMaxDays: 30 } as never) },
  { name: 'referral-qualification.service decide QUALIFY_OVERRIDE', local: 'findFirst', args: { where: { action: 'growth.referral.override_requested', resourceId: 'rel1' }, orderBy: { createdAt: 'desc' } }, rows: null,
    run: (db, reads) => new ReferralQualificationService({ ...(db as object), referralRelationship: { findUnique: async () => ({ id: 'rel1', status: 'SIGNED_UP', market: 'EG' }) } } as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, reads).decide({ sub: 'me' }, 'rel1', 'QUALIFY_OVERRIDE', undefined), expect: (r) => expect(r).toEqual({ status: 'OVERRIDE_REQUESTED' }) },
  { name: 'revenue-assurance/ra-dossier loadCase', local: 'findMany', args: { where: { resource: 'SurgicalCase', resourceId: 'case1', action: 'surgical.facility_assigned' }, orderBy: { createdAt: 'asc' } }, rows: [row],
    run: (db, reads) => loadCase(proxyDb(db) as never, 'case1', reads), expect: (r) => expect((r as { facilityAudit: unknown[] }).facilityAudit).toHaveLength(1) },
];
/** every other model answers "nothing", the case exists, auditLog is the local mock */
const proxyDb = (db: ReturnType<typeof localDb>) => new Proxy({}, { get: (_t, k) => k === 'auditLog' ? db.auditLog : k === 'surgicalCase' ? { findUnique: async () => ({ id: 'case1' }) } : { findUnique: async () => null, findMany: async () => [] } });

describe('mode off: each migrated site reads the local table exactly as before (parity)', () => {
  it.each(SITES)('$name', async (s) => {
    const db = localDb();
    if (s.rows !== undefined) (db.auditLog[s.local] as jest.Mock).mockResolvedValue(s.rows);
    const result = await s.run(db, new AuditReads(db as never)).catch((e: unknown) => ({ __err: e }));
    expect(db.auditLog[s.local]).toHaveBeenCalledTimes(1);
    const { where, ...rest } = (s.args ?? {}) as { where?: object };
    const sent = (db.auditLog[s.local] as jest.Mock).mock.calls[0][0] as { where?: object };
    expect(sent).toMatchObject(rest);
    if (where) expect(sent.where).toMatchObject(where); // the old filter is kept (a site may add its own time window on top)
    for (const m of ['count', 'findMany', 'findFirst', 'findUnique'] as Method[]) if (m !== s.local) expect(db.auditLog[m]).not.toHaveBeenCalled();
    if (s.expect) s.expect(result);
    if (result && (result as { __err?: unknown }).__err) expect(await status(Promise.reject((result as { __err: unknown }).__err))).not.toBe(U); // an old-behaviour failure, never the audit 503
  });
  it('integration.service confirmRealRun still reads the used-count from the local table (second read of the site)', async () => {
    const db = localDb(); db.auditLog.findUnique.mockResolvedValue({ ...row, action: 'growth.integration.run_request', resourceId: 'K', actor: 'other', createdAt: new Date(), metadata: { market: 'EG', from: 'a', to: 'b' } }); db.auditLog.count.mockResolvedValue(1);
    expect(await status(new IntegrationService(db as never, {} as never, {} as never, {} as never, {} as never, new AuditReads(db as never)).confirmRealRun('me', 'K' as never, 'rq1'))).toBe('409 REQUEST_USED');
    expect(db.auditLog.count).toHaveBeenCalledWith({ where: { action: 'growth.integration.run_confirm', resourceId: 'rq1' } });
  });
  it('a class built by hand without the port falls back to the local table in mode off (existing unit tests keep working)', async () => {
    const db = localDb(); db.auditLog.findMany.mockResolvedValue([{ ...row, resourceId: 't9' }]);
    expect([...(await new ModelDataService(db as never, {} as never).quarantinedIds(new Date()))]).toEqual(['t9']);
    expect(db.auditLog.findMany).toHaveBeenCalledTimes(1);
  });
  it('rollup (3 raw reads): the SQL still joins the local AuditLog table, unchanged', async () => {
    const q = jest.fn(async (..._a: unknown[]) => []); const db = { $queryRaw: q };
    const svc = new GrowthRollupService(db as never, new AuditReads(db as never)) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const d = new Date('2026-12-01');
    await svc.visitorStream('EG', d, d); await svc.bookingFacts('EG', d, d); await svc.revenue('EG', d, d);
    const sqls = q.mock.calls.map((c) => (c[0] as { sql: string }).sql);
    expect(sqls).toHaveLength(5); // visitor 1 + booking 3 + revenue 1
    for (const sql of sqls) expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM "AuditLog" q WHERE q\."action" = 'growth\.fraud\.touch_quarantine' AND q\."resourceId" = (p|t)\."id"\)/);
    expect(sqls[0]).toContain('q."resourceId" = p."id"'); expect(sqls.slice(1).every((s) => s.includes('q."resourceId" = t."id"'))).toBe(true);
  });
});

describe('mode outbox: the 503 matrix (never an empty answer, never a read of the empty local table)', () => {
  const OWNERS: Array<[string, AuditOwnerReader | undefined]> = [
    ['no owner bound', undefined],
    ['owner throws', ownerOf({ count: async () => { throw new Error('ETIMEDOUT'); }, findMany: async () => { throw new Error('ETIMEDOUT'); }, findFirst: async () => { throw new Error('ETIMEDOUT'); }, findById: async () => { throw new Error('ETIMEDOUT'); } })],
    ['owner answers malformed', ownerOf({ count: (async () => -1) as never, findMany: (async () => 'x') as never, findFirst: (async () => ({ nope: 1 })) as never, findById: (async () => ({ nope: 1 })) as never })],
  ];
  const cases = SITES.flatMap((s) => OWNERS.map(([why, owner]) => [s.name, why, s, owner] as const));
  it.each(cases)('%s / %s is 503 AUDIT_READ_UNAVAILABLE', async (_n, _w, s, owner) => {
    process.env[MODE] = 'outbox';
    const db = localDb();
    expect(await status(s.run(db, new AuditReads(db as never, owner)))).toBe(U);
    for (const m of ['count', 'findMany', 'findFirst', 'findUnique'] as Method[]) expect(db.auditLog[m]).not.toHaveBeenCalled();
  });
  it('a class built by hand without the port is 503 in outbox mode (fail closed, not a silent local read)', async () => {
    process.env[MODE] = 'outbox'; const db = localDb();
    expect(await status(new ModelDataService(db as never, {} as never).quarantinedIds(new Date()))).toBe(U);
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
  });
  it('a healthy owner is used: same results as the local table gave', async () => {
    process.env[MODE] = 'outbox'; const db = localDb();
    const reads = new AuditReads(db as never, ownerOf({ findMany: async () => [{ ...row, resourceId: 't1' }] }));
    expect([...(await new ModelDataService(db as never, {} as never, reads).quarantinedIds(new Date()))]).toEqual(['t1']);
    expect(await quarantinedTouchIds(reads)).toEqual(['t1']);
  });
  it('integrations-center: the old catch-all no longer turns an unanswered audit read into "no checks yet"', async () => {
    process.env[MODE] = 'outbox'; const db = localDb();
    const svc = new IntegrationsCenterService(db as never, {} as never, {} as never, undefined, new AuditReads(db as never, ownerOf({ findMany: async () => { throw new Error('x'); } }))) as unknown as { lastChecks(): Promise<unknown> };
    expect(await status(svc.lastChecks())).toBe(U);
  });
  it('an invalid mode value is 503 at the site (not a silent local read)', async () => {
    process.env[MODE] = 'maybe'; const db = localDb();
    expect(await status(new ModelDataService(db as never, {} as never, new AuditReads(db as never)).quarantinedIds(new Date()))).toBe(U);
  });

  describe('rollup (3 raw reads): quarantined ids come from the port, the SQL no longer touches AuditLog', () => {
    const run = async (owner: AuditOwnerReader | undefined) => {
      process.env[MODE] = 'outbox';
      const q = jest.fn(async (..._a: unknown[]) => []); const db = { $queryRaw: q };
      const svc = new GrowthRollupService(db as never, new AuditReads(db as never, owner)) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const d = new Date('2026-12-01');
      return { q, results: await Promise.all(['visitorStream', 'bookingFacts', 'revenue'].map((m) => status(svc[m]('EG', d, d)))) };
    };
    it('healthy owner: no SQL mentions AuditLog; the quarantined ids are bound as one text[] parameter', async () => {
      const { q, results } = await run(ownerOf({ findMany: async () => [{ ...row, resourceId: 't1' }, { ...row, resourceId: null }, { ...row, resourceId: 't2' }] }));
      expect(results).toEqual(['resolved', 'resolved', 'resolved']);
      for (const c of q.mock.calls) { const s = c[0] as { sql: string; values: unknown[] }; expect(s.sql).not.toContain('AuditLog'); expect(s.sql).toMatch(/NOT \((p|t)\."id" = ANY\(\?::text\[\]\)\)/); expect(s.values).toContainEqual(['t1', 't2']); }
    });
    it.each(OWNERS)('%s: the three rollup reads are 503 and no rollup SQL runs (a rollup counting quarantined touches would be wrong)', async (_w, owner) => {
      const { q, results } = await run(owner);
      expect(results).toEqual([U, U, U]);
      expect(q).not.toHaveBeenCalled();
    });
  });
});
