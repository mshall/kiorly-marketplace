import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '@kiorly/platform/common/errors';
import { checkAuditSchemaParity, scanAuditGuard, scanAuditGuardDir } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { AuditReads, AuditOwnerReader } from './audit-reads';
import { marketplaceAuditExtend, auditOutboxActive } from './marketplace-audit-public';

/**
 * AH-C2 P12-19 PR C: Marketplace wiring of the audit outbox. No database, no network. Mode stays "off" unless a test sets AUDIT_OUTBOX_MODE (restored after each test).
 */
const SRC = join(__dirname, '..');
const SCHEMA = readFileSync(join(SRC, '..', 'prisma', 'schema.prisma'), 'utf8');
const MODE = 'AUDIT_OUTBOX_MODE';
let saved: string | undefined;
beforeEach(() => { saved = process.env[MODE]; delete process.env[MODE]; });
afterEach(() => { if (saved === undefined) delete process.env[MODE]; else process.env[MODE] = saved; });

describe('CI guard: no audit write shape the outbox cannot cover (shared scanAuditGuardDir over apps/api/src)', () => {
  it('finds 0 batch-array $transaction with auditLog and 0 raw INSERT INTO "AuditLog" in the Marketplace source (the feedback.service.ts site is rewritten)', () => {
    // this spec carries the two shapes as fixtures for the next test, so it alone is excluded (the default ignore list is repeated: node_modules, dist, generated, .git)
    expect(scanAuditGuardDir(SRC, { ignore: /(^|\/)(node_modules|dist|generated|\.git)(\/|$)|marketplace-audit-wiring\.unit\.spec\.ts$/ })).toEqual([]);
  });
  it('the guard really fires on both shapes (a guard that cannot fail proves nothing)', () => {
    const bad = scanAuditGuard([
      { path: 'x/a.service.ts', content: 'await this.prisma.$transaction([\n this.prisma.tenant.update({}),\n this.prisma.auditLog.create({ data }),\n]);' },
      { path: 'x/b.service.ts', content: 'await this.prisma.$executeRaw`INSERT INTO "AuditLog" (id) VALUES (${id})`;' },
    ]);
    expect(bad.map((v) => v.rule).sort()).toEqual(['G1_BATCH_TRANSACTION_WITH_AUDITLOG', 'G2_RAW_AUDITLOG_INSERT']);
  });
  it('feedback.service.ts saveConfig writes the config and its audit row in ONE interactive transaction (order kept)', () => {
    const src = readFileSync(join(SRC, 'feedback', 'feedback.service.ts'), 'utf8');
    const at = src.indexOf("action: 'feedback.config.update'");
    const block = src.slice(src.lastIndexOf('$transaction(', at), at);
    expect(block).toMatch(/^\$transaction\(async \(tx\) => \{/);
    expect(block.indexOf('tx.reviewTypeConfig.upsert')).toBeGreaterThan(0);
    expect(block.indexOf('tx.reviewTypeConfig.upsert')).toBeLessThan(block.indexOf('tx.auditLog.create'));
  });
});

describe('schema parity: the Marketplace AuditLog model equals the actor profile of the contract', () => {
  it('7 of 7 columns, 0 extra, 0 missing', () => {
    const p = checkAuditSchemaParity(SCHEMA, 'AuditLog', 'actor');
    expect(p).toMatchObject({ ok: true, profile: 'actor', extraInSchema: [], missingInSchema: [] });
    expect(p.columns).toHaveLength(7);
  });
  it('is not the tenant shape (a wrong profile fails, so the check can fail)', () => { expect(checkAuditSchemaParity(SCHEMA, 'AuditLog', 'tenant').ok).toBe(false); });
  it('a column added to the model without the contract is named', () => {
    const drift = SCHEMA.replace(/(model AuditLog \{[^}]*?createdAt\s+DateTime\s+@default\(now\(\)\))/, '$1\n  tenantId String?');
    expect(checkAuditSchemaParity(drift, 'AuditLog', 'actor')).toMatchObject({ ok: false, extraInSchema: ['tenantId'] });
  });
});

describe('composition root: mode off is a no-op', () => {
  const fakeBase = { $extends: jest.fn(() => ({ extended: true })), $transaction: () => undefined };
  it('unset and "off" return the SAME client object and never call $extends', () => {
    expect(marketplaceAuditExtend(fakeBase as never)).toBe(fakeBase);
    process.env[MODE] = 'off';
    expect(marketplaceAuditExtend(fakeBase as never)).toBe(fakeBase);
    expect(fakeBase.$extends).not.toHaveBeenCalled();
    expect(auditOutboxActive()).toBe(false);
  });
  it('"outbox" extends the client once; a typo throws at provider creation (no silent old path)', () => {
    process.env[MODE] = 'outbox';
    expect(marketplaceAuditExtend(fakeBase as never)).toEqual({ extended: true });
    expect(fakeBase.$extends).toHaveBeenCalledTimes(1);
    expect(auditOutboxActive()).toBe(true);
    process.env[MODE] = 'on';
    expect(() => marketplaceAuditExtend(fakeBase as never)).toThrow(/AUDIT_OUTBOX_MODE/);
  });
});

describe('AuditReadPort fail closed (503 AUDIT_READ_UNAVAILABLE)', () => {
  const row = { id: 'a1', actor: 'u', action: 'x.y', resource: 'R', resourceId: 'r1', metadata: null, createdAt: new Date() };
  const local = () => ({ auditLog: { count: jest.fn(async () => 7), findMany: jest.fn(async () => [row]), findFirst: jest.fn(async () => row), findUnique: jest.fn(async () => row) } });
  const status = async (p: Promise<unknown>) => { try { await p; return 'resolved'; } catch (e) { const a = e as ApiError; return `${a.getStatus()} ${(a as unknown as { code?: string }).code}`; } };
  const owner = (o: Partial<AuditOwnerReader>): AuditOwnerReader => ({ count: async () => 3, findMany: async () => [row], findFirst: async () => row, findById: async () => row, ...o });

  it('mode off reads the local table (unchanged behaviour), including rows whose metadata IS NULL', async () => {
    const db = local(); const r = new AuditReads(db as never);
    expect(await r.count({ action: 'a' })).toBe(7);
    expect((await r.findMany({ take: 1 }))[0].metadata).toBeNull();
    expect(await r.findById('a1')).toEqual(row);
    expect(db.auditLog.count).toHaveBeenCalled();
  });
  it('mode outbox never reads the (empty) local table: it asks the owner', async () => {
    process.env[MODE] = 'outbox'; const db = local(); const r = new AuditReads(db as never, owner({}));
    expect(await r.count()).toBe(3); expect(await r.findFirst()).toEqual(row); expect(await r.findById('a1')).toEqual(row); expect(await r.findMany()).toEqual([row]);
    expect(db.auditLog.count).not.toHaveBeenCalled(); expect(db.auditLog.findMany).not.toHaveBeenCalled(); expect(db.auditLog.findUnique).not.toHaveBeenCalled();
  });
  it('mode outbox with no owner reader bound is 503, never 0 or an empty list', async () => {
    process.env[MODE] = 'outbox'; const r = new AuditReads(local() as never);
    for (const call of [r.count(), r.findMany(), r.findFirst(), r.findById('x')]) expect(await status(call)).toBe('503 AUDIT_READ_UNAVAILABLE');
  });
  it('an owner that throws, times out or answers malformed is 503 (a permissive default is the bug this prevents)', async () => {
    process.env[MODE] = 'outbox'; const db = local();
    const boom = new AuditReads(db as never, owner({ count: async () => { throw new Error('ETIMEDOUT'); }, findMany: async () => { throw new Error('x'); } }));
    expect(await status(boom.count())).toBe('503 AUDIT_READ_UNAVAILABLE'); expect(await status(boom.findMany())).toBe('503 AUDIT_READ_UNAVAILABLE');
    const bad = new AuditReads(db as never, owner({ count: (async () => -1) as never, findMany: (async () => 'x') as never, findFirst: (async () => ({ nope: 1 })) as never, findById: (async () => undefined) as never }));
    for (const call of [bad.count(), bad.findMany(), bad.findFirst(), bad.findById('x')]) expect(await status(call)).toBe('503 AUDIT_READ_UNAVAILABLE');
    expect(db.auditLog.count).not.toHaveBeenCalled();
  });
  it('a definitive owner refusal (4xx) keeps its status; a null answer for a missing id is a real null', async () => {
    process.env[MODE] = 'outbox';
    const r = new AuditReads(local() as never, owner({ count: async () => { throw new ApiError(403, 'FORBIDDEN', 'no'); }, findById: async () => null }));
    expect(await status(r.count())).toBe('403 FORBIDDEN'); expect(await r.findById('missing')).toBeNull();
  });
  it('an invalid mode value is 503 on read (not a silent local read)', async () => {
    process.env[MODE] = 'maybe'; expect(await status(new AuditReads(local() as never).count())).toBe('503 AUDIT_READ_UNAVAILABLE');
  });
});
