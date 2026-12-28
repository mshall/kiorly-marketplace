import { createCtx, TestCtx } from './harness';
import { AuditIntegrityService } from '@kiorly/platform/ops/audit-integrity.service';
import { auditOutbox } from '@kiorly/platform/audit-outbox';

/**
 * P12-30-C (Marketplace consumer side of the audit-chain split; design AH_C2_P12_30_AUDIT_CHAIN_CHECKPOINT_DESIGN_2026-12-27.md sections 4.5-4.7).
 *
 * The chain `kiorly` is computed, sealed and verified ONLY by the audit kernel (owner process): its seal/verify/tamper coverage (A4, A5, A10) and the owner
 * read op `auditChain.latest` scoped to `kiorly` (A8) moved to the owner kernel suite in backend-components
 * (`src/outbox/audit-chain/audit-chain-owner.outbox-db.spec.ts`, P12-30-A, plus the P12-30-B owner admin slice parity tests). They are not deleted or skipped;
 * the Marketplace process can no longer run them because it neither holds the chain nor serves its routes.
 *
 * This spec pins the Marketplace PRODUCER contract instead:
 *  - the chain service in the Marketplace injector has no owner chain bound: seal fails closed (DRAIN_UNAVAILABLE) and writes no checkpoint and no `audit.seal` row;
 *  - the owner-only chain routes are not served by the Marketplace process (they live in AuditChainAdminModule, mounted by the owner only);
 *  - the Marketplace connection performs 0 AuditChainCheckpoint inserts/updates/deletes.
 */
describe('P12-30 audit chain: Marketplace is a producer only (kiorly chain is owner-resident)', () => {
  let c: TestCtx; let svc: AuditIntegrityService;
  beforeAll(async () => { c = await createCtx(); svc = c.get(AuditIntegrityService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });
  const later = () => new Date(Date.now() + 120_000);
  const rows = async (n: number) => { for (let i = 0; i < n; i++) await c.prisma.auditLog.create({ data: { actor: 'a', action: `t.${i}`, resource: 'X', resourceId: String(i), metadata: { i } } }); };

  it('the owner chain is not bound in the Marketplace injector, so seal fails closed: DRAIN_UNAVAILABLE, no checkpoint and no audit.seal row', async () => {
    expect(() => c.app.get(auditOutbox.AUDIT_CHAIN_OWNER, { strict: false })).toThrow();
    expect(() => c.app.get(auditOutbox.AUDIT_CHAIN_READER, { strict: false })).toThrow();
    await rows(5);
    const before = await c.prisma.auditChainCheckpoint.count();
    const s = await svc.seal('sa1', 60_000, later);
    expect(s).toMatchObject({ sealed: false, reason: 'DRAIN_UNAVAILABLE', seq: 0, chain: 'kiorly' });
    expect(await c.prisma.auditChainCheckpoint.count()).toBe(before);
    expect(await c.prisma.auditLog.count({ where: { action: 'audit.seal' } })).toBe(0);
  });

  it('the owner-only kiorly chain routes are not served by the Marketplace process (audit-integrity verify/seal lifted to the owner admin slice)', async () => {
    await rows(2);
    const ops = await c.as('ops1', { roles: ['ops_admin'] });
    const sa = await c.as('sa1', { roles: ['super_admin'] });
    await c.http().get('/api/v1/admin/audit-integrity/verify').set(ops).expect(404);
    await c.http().post('/api/v1/admin/audit-integrity/seal').set(sa).expect(404);
    expect(await c.prisma.auditChainCheckpoint.count()).toBe(0);
    expect(await c.prisma.auditLog.count({ where: { action: 'audit.seal' } })).toBe(0);
  });
});
