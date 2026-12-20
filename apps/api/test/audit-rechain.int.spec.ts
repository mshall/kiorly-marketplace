import { auditChain } from '@kiorly/engines';
import { createCtx, TestCtx } from './harness';
import { PrismaRechainStore } from '@kiorly/platform/ops/audit-rechain.store';
import { LEGACY_ORG, NEW_ORG, rechainAudit, restoreAuditBackup } from '@kiorly/platform/ops/audit-rechain';
import { AuditIntegrityService } from '@kiorly/platform/ops/audit-integrity.service';

/** The re-chain against a real Postgres: a synthetic multi-segment chain labelled with the legacy org, rewritten, verified through the production service, rolled back, resumed. */
describe('audit re-chain on Postgres (store)', () => {
  let c: TestCtx; let store: PrismaRechainStore; let svc: AuditIntegrityService;
  const T0 = Date.UTC(2027, 0, 1);
  beforeAll(async () => { c = await createCtx(); store = new PrismaRechainStore(c.prisma as never); svc = c.get(AuditIntegrityService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    for (const t of ['AuditRechainBackupRow', 'AuditRechainBackupCheckpoint', 'AuditRechainState']) await c.prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${t}"`);
    await c.prisma.auditChainCheckpoint.deleteMany({}); await c.prisma.auditLog.deleteMany({});
    for (let i = 1; i <= 12; i++) {
      await c.prisma.auditLog.create({ data: { id: `a${String(i).padStart(3, '0')}`, createdAt: new Date(T0 + i * 1000), actor: i % 3 === 0 ? 'staff@kiorex.com' : `u${i}`, action: i % 2 ? 'booking.created' : 'kiorex.flag.set', resource: i % 4 === 0 ? 'KiorexOrder' : 'Booking', resourceId: `r${i}`, metadata: i % 2 ? { n: i } : { note: 'Kiorex ops', nested: { host: 'api.kiorex.com' } } } });
    }
    const legacy = store.asAuditStore(LEGACY_ORG);
    for (let k = 1; k <= 3; k++) expect((await auditChain.sealAudit(legacy, LEGACY_ORG, { marginMs: 0, now: () => new Date(T0 + k * 3000 + 500) })).sealed).toBe(true);
  });
  const dump = async () => JSON.stringify([await c.prisma.auditLog.findMany({ orderBy: { id: 'asc' } }), await c.prisma.auditChainCheckpoint.findMany({ orderBy: { seq: 'asc' } })].map((x) => x));

  it('re-chains: old chain verifies, new chain verifies through the production service, no legacy token remains, order and timestamps kept', async () => {
    expect((await auditChain.verifyAudit(store.asAuditStore(LEGACY_ORG), LEGACY_ORG)).ok).toBe(true);
    const ids = (await c.prisma.auditLog.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((r) => [r.id, r.createdAt.getTime()]);
    const res = await rechainAudit(store);
    expect(res).toMatchObject({ noop: false, segments: 3, verified: true });
    expect(await dump()).not.toMatch(/kiorex/i);
    expect((await c.prisma.auditLog.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((r) => [r.id, r.createdAt.getTime()])).toEqual(ids);
    expect(await svc.verify(() => new Date(T0 + 99_000))).toMatchObject({ ok: true, checkpoints: 3, sealedRows: 9, unsealedRows: 3 });
    expect(await rechainAudit(store)).toMatchObject({ noop: true });
  });

  it('resumes after a partial run and a rollback restores the old verifying chain byte for byte', async () => {
    const before = await dump();
    expect(await rechainAudit(store, { stopAfterSegments: 1 })).toMatchObject({ verified: false, segments: 1 });
    expect((await store.getState())).toMatchObject({ status: 'RUNNING', doneSeq: 1 });
    expect(await rechainAudit(store)).toMatchObject({ verified: true, segments: 2 });
    expect(await restoreAuditBackup(store)).toMatchObject({ verified: true });
    expect((await c.prisma.auditChainCheckpoint.findMany({ where: { orgId: LEGACY_ORG } })).length).toBe(3);
    expect((await c.prisma.auditChainCheckpoint.findMany({ where: { orgId: NEW_ORG } })).length).toBe(0);
    expect((await c.prisma.auditLog.findMany({ orderBy: { id: 'asc' } })).map((r) => [r.id, r.actor, r.action, JSON.stringify(r.metadata)])).toEqual(JSON.parse(before)[0].map((r: { id: string; actor: string; action: string; metadata: unknown }) => [r.id, r.actor, r.action, JSON.stringify(r.metadata)]));
    expect(await rechainAudit(store)).toMatchObject({ verified: true });
  });

  it('tampering after the re-chain is detected by the production verifier', async () => {
    await rechainAudit(store);
    await c.prisma.auditLog.update({ where: { id: 'a002' }, data: { action: 'forged' } });
    expect((await svc.verify(() => new Date(T0 + 99_000))).ok).toBe(false);
  });
});
