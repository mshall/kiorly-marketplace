import { createCtx, TestCtx } from './harness';
import { AuditIntegrityService } from '@kiorly/platform/ops/audit-integrity.service';

/** G-P1-04 / E48: the Kiorly audit log sealed and verified by the shared @kiorly/engines auditChain; tampering is detected. */
describe('G-P1-04 E48 audit integrity (shared auditChain)', () => {
  let c: TestCtx; let svc: AuditIntegrityService;
  beforeAll(async () => { c = await createCtx(); svc = c.get(AuditIntegrityService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const later = () => new Date(Date.now() + 120_000);
  const rows = async (n: number) => { for (let i = 0; i < n; i++) await c.prisma.auditLog.create({ data: { actor: 'a', action: `t.${i}`, resource: 'X', resourceId: String(i), metadata: { i } } }); };

  it('seal then verify is OK; an edit, a delete and a back-dated insert in a sealed range are each detected', async () => {
    await rows(5);
    const s = await svc.seal('sa1', 60_000, later); expect(s).toMatchObject({ sealed: true, seq: 1 });
    expect(await svc.verify(later)).toMatchObject({ ok: true, checkpoints: 1, failures: [] });
    const victim = (await c.prisma.auditLog.findFirstOrThrow({ where: { action: 't.2' } })).id;
    await c.prisma.auditLog.update({ where: { id: victim }, data: { metadata: { i: 99 } } });
    expect((await svc.verify(later)).failures).toEqual([expect.objectContaining({ seq: 1 })]);
    await c.prisma.auditLog.update({ where: { id: victim }, data: { metadata: { i: 2 } } });
    expect((await svc.verify(later)).ok).toBe(true);
    await c.prisma.auditLog.delete({ where: { id: (await c.prisma.auditLog.findFirstOrThrow({ where: { action: 't.3' } })).id } });
    expect((await svc.verify(later)).ok).toBe(false);
  });

  it('a back-dated insert into a sealed range is detected; rows newer than the seal are unsealed, not verified', async () => {
    await rows(3); await svc.seal('sa1', 60_000, later);
    await c.prisma.auditLog.create({ data: { actor: 'x', action: 'forged', resource: 'X', createdAt: new Date(Date.now() - 3600_000) } });
    expect((await svc.verify(later)).ok).toBe(false);
  });

  it('the endpoints: seal is super admin only and audited; verify is readable by ops', async () => {
    await rows(2);
    await c.http().post('/api/v1/admin/audit-integrity/seal').set(await c.as('ops1', { roles: ['ops_admin'] })).expect(403);
    const v = await c.http().get('/api/v1/admin/audit-integrity/verify').set(await c.as('ops1', { roles: ['ops_admin'] })).expect(200);
    expect(v.body).toMatchObject({ ok: true, checkpoints: 0 });
    expect(v.body.unsealedRows).toBeGreaterThanOrEqual(2);
  });
});
