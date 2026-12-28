import { createCtx, TestCtx } from './harness';
import { auditOutbox } from '@kiorly/platform/audit-outbox';
import { AUDIT_DRAIN_PORT_NAME, AUDIT_DRAIN_PORT_OP, AuditDrainPortHandlers } from '@kiorly/platform/audit-outbox/audit-outbox-public';
import { PortRegistry } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * P12-30-C Marketplace consumer side of the audit-chain split (design AH_C2_P12_30_AUDIT_CHAIN_CHECKPOINT_DESIGN_2026-12-27.md sections 4.5-4.7; acceptance A7/A8).
 *
 *  - S5 routing: the five owner-only chain/legal-seal routes are NOT served by the Marketplace process (P12-30-B lifts them into AuditChainAdminModule, owner only).
 *  - Dashboard `legal` auditSeal card: the Marketplace has no AUDIT_CHAIN_READER bound (no remote owner read op exists yet - P12-30-B adds none; owner app UNVERIFIED).
 *    The card MUST render the explicit `unavailable` state and never read the local AuditChainCheckpoint table (F-1: the old unfiltered findFirst mixed the
 *    `kiorly` and `comms` chains). A local stale checkpoint fixture (kiorly seq 4 / comms seq 9) must not leak into the card.
 *  - The rest of the legal dashboard is unaffected.
 */
describe('P12-30-C audit-chain consumer: S5 routing + legal auditSeal card', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const localCheckpoint = (orgId: 'kiorly' | 'comms', seq: number, at: Date) =>
    c.prisma.auditChainCheckpoint.create({ data: { orgId, seq, upToAt: at, upToId: `cp_${orgId}_${seq}`, rowCount: seq, chainHash: `hash_${orgId}_${seq}`, prevChainHash: seq === 1 ? 'genesis' : `hash_${orgId}_${seq - 1}` } });

  it('legal dashboard auditSeal card is explicitly unavailable on the Marketplace (no owner reader bound) and ignores local checkpoint rows (F-1 fixture kiorly 4 / comms 9)', async () => {
    await localCheckpoint('kiorly', 4, new Date('2027-01-01T00:00:00Z'));
    await localCheckpoint('comms', 9, new Date('2027-02-01T00:00:00Z'));
    const sa = await c.as('sa_dash_legal', { roles: ['super_admin'] });
    const res = await c.http().get('/api/v1/admin/internal/dashboards/legal?brand=kiorly').set(sa).expect(200);
    const sections = res.body.sections as Array<{ id: string; state?: string; figures: Array<{ key: string; value: unknown }> }>;
    expect(sections.map((s) => s.id)).toEqual(['dpaStatus', 'auditSeal', 'regulatoryChecklist']); // the other sections are unchanged
    const seal = sections.find((s) => s.id === 'auditSeal')!;
    expect(seal).toEqual({ id: 'auditSeal', state: 'unavailable', figures: [] });
    // never "never sealed" (null/0) and never the locally stored rows (kiorly 4 / comms 9)
    expect(JSON.stringify(seal)).not.toContain('lastSealSeq');
    expect(JSON.stringify(seal)).not.toContain('sealedUpTo');
    expect(JSON.stringify(seal)).not.toMatch(/4|9|2027-01-01|2027-02-01/);
    expect(sections.find((s) => s.id === 'dpaStatus')).toMatchObject({ state: 'not_built' });
    expect(sections.find((s) => s.id === 'regulatoryChecklist')!.figures).toEqual([]);
  });

  it('the legal seal-verify route is not served by the Marketplace process (moved to the owner admin slice); no internal.audit_seal_verified row is written', async () => {
    const sa = await c.as('sa_dash_seal', { roles: ['super_admin'] });
    await c.http().post('/api/v1/admin/internal/legal/seal-verify').set(sa).expect(404);
    expect(await c.prisma.auditLog.count({ where: { action: 'internal.audit_seal_verified' } })).toBe(0);
    expect(await c.prisma.auditChainCheckpoint.count()).toBe(0);
  });

  it('the Marketplace injector binds no owner chain and no owner chain reader (the owner-only AuditChainAdminModule is not imported here)', () => {
    for (const token of [auditOutbox.AUDIT_CHAIN_OWNER, auditOutbox.AUDIT_CHAIN_READER]) expect(() => c.app.get(token, { strict: false })).toThrow();
    expect(typeof auditOutbox.AuditChainAdminModule).toBe('function'); // exported by the pinned platform for the owner composition only
  });

  it('producer drain port handler (AuditDrainPortModule, P12-30-B): registers audit-drain.state on the PortRegistry and answers the unbounded non-SENT audit-outbox state from the Marketplace database', async () => {
    // The module is mounted by serviceExtras (unit spec); here the real handler code runs against the real Marketplace schema/database.
    const registry = new PortRegistry();
    const handlers = new AuditDrainPortHandlers(c.prisma, registry);
    handlers.onModuleInit();
    expect(registry.wired()).toContain(`${AUDIT_DRAIN_PORT_NAME}.${AUDIT_DRAIN_PORT_OP}`);
    const state = registry.get(AUDIT_DRAIN_PORT_NAME, AUDIT_DRAIN_PORT_OP);
    const ctx = { port: AUDIT_DRAIN_PORT_NAME, op: AUDIT_DRAIN_PORT_OP, remote: false };
    await expect(state({}, ctx)).resolves.toEqual({ pending: 0, dead: 0, oldest: null }); // audit drain: clean
    const audit = 'xdb.audit.recorded.v1';
    const row = (createdAt: string) => ({ data: { row: { createdAt } } });
    await c.prisma.outboxEvent.create({ data: { type: audit, aggregateType: 'AuditLog', aggregateId: 'a1', status: 'PENDING', payload: row('2027-01-02T03:04:05.678Z') } });
    await c.prisma.outboxEvent.create({ data: { type: audit, aggregateType: 'AuditLog', aggregateId: 'a2', status: 'DEAD', payload: row('2027-01-01T00:00:00.000Z') } });
    await c.prisma.outboxEvent.create({ data: { type: audit, aggregateType: 'AuditLog', aggregateId: 'a3', status: 'SENT', payload: row('2026-12-31T00:00:00.000Z'), sentAt: new Date() } }); // delivered: ignored
    await c.prisma.outboxEvent.create({ data: { type: 'ops.other.v1', aggregateType: 'Other', aggregateId: 'a4', status: 'PENDING', payload: row('2026-12-30T00:00:00.000Z') } }); // another event type: ignored
    // Unbounded (no end-of-day cutoff): DEAD is included in pending and caps the oldest; the delivered row is not counted.
    await expect(state({}, ctx)).resolves.toEqual({ pending: 2, dead: 1, oldest: '2027-01-01T00:00:00.000Z' });
    // The only wire input is the empty object: a claimed count / producer name is a typed 400, never stored.
    await expect(state({ pending: 0 }, ctx)).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  });
});
