import { createCtx, TestCtx } from './harness';

/** V5.1 workflow runtime against a real database: Studio lifecycle with separation of duties, a run that waits for approval and completes once, durability in the tables, the kill switch, tenant isolation. */
describe('workflow automation (real database)', () => {
  let c: TestCtx; let a1: { Authorization: string }; let a2: { Authorization: string }; let a3: { Authorization: string };
  const KEY = 'tpl.ops.stale_followup@1'; const BASE = '/api/v1/admin/automation';
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    a1 = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] }); a2 = await c.as('adm2', { roles: ['super_admin', 'ops_admin'] }); a3 = await c.as('adm3', { roles: ['super_admin', 'ops_admin'] });
  });
  const gateOn = async () => { await c.http().put('/api/v1/admin/flags/kiorly.workflow_automation/gate').set(a1).send({ gateId: 'TEST-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  const move = (h: { Authorization: string }, to: string) => c.http().post(`${BASE}/templates/${encodeURIComponent(KEY)}/move`).set(h).send({ to });
  const review = (h: { Authorization: string }, role: string) => c.http().post(`${BASE}/templates/${encodeURIComponent(KEY)}/review`).set(h).send({ role });

  it('is read-only and honest while the flag is OFF', async () => {
    const st = await c.http().get(`${BASE}/status`).set(a1).expect(200);
    expect(st.body).toMatchObject({ enabled: false, taxBoundary: 'PROHIBITED_BY_FOUNDER_POLICY', valueResults: 'NOT_MEASURED' });
    const r = await move(a1, 'VALIDATED'); expect(r.status).toBe(403); expect(r.body.code).toBe('FEATURE_DISABLED');
    expect((await c.http().get(`${BASE}/templates`).set(a1).expect(200)).body.templates[0].lifecycle).toBe('DRAFT');
  });

  it('Studio: the template walks Draft to Active only with independent reviews; then a run waits for a different approver and completes exactly once', async () => {
    await gateOn();
    expect((await move(a1, 'VALIDATED')).body.ok).toBe(true);
    expect((await move(a1, 'TESTED')).body.ok).toBe(true);                                  // the dry run proved no side effects
    expect((await move(a1, 'PENDING_APPROVAL')).body.ok).toBe(true);
    expect((await move(a1, 'PUBLISHED')).body).toMatchObject({ ok: false, code: 'REVIEWS_MISSING' });
    await review(a2, 'template-reviewer'); await review(a3, 'security');
    expect((await move(a2, 'PUBLISHED')).body.ok).toBe(true);
    expect((await move(a2, 'ACTIVE')).body.ok).toBe(true);

    const start = await c.http().post(`${BASE}/executions`).set(a1).send({ tenant: 'org-1', workflowId: 'ops.stale_followup', eventId: 'ev-1', title: 'Call the patient back' }).expect(200);
    expect(start.body).toMatchObject({ ok: true, status: 'WAITING_APPROVAL' }); const id = start.body.id as string;
    expect(await c.prisma.workflowOpsTask.count()).toBe(0);                                   // nothing happens before approval
    const dup = await c.http().post(`${BASE}/executions`).set(a1).send({ tenant: 'org-1', workflowId: 'ops.stale_followup', eventId: 'ev-1', title: 'again' }).expect(200);
    expect(dup.body).toMatchObject({ ok: false, code: 'DUPLICATE_TRIGGER' });
    const self = await c.http().post(`${BASE}/executions/${id}/approve?tenant=org-1`).set(a1).expect(200);
    expect(self.body).toMatchObject({ ok: false, code: 'SEPARATION_OF_DUTIES' });
    const ok = await c.http().post(`${BASE}/executions/${id}/approve?tenant=org-1`).set(a2).expect(200);
    expect(ok.body).toMatchObject({ ok: true, status: 'COMPLETED' });
    const tasks = await c.prisma.workflowOpsTask.findMany(); expect(tasks).toHaveLength(1); expect(tasks[0]).toMatchObject({ tenantId: 'org-1', title: 'Call the patient back', executionId: id });
    const row = await c.prisma.workflowExecution.findUnique({ where: { id } }); expect(row?.status).toBe('COMPLETED'); expect(row!.version).toBeGreaterThan(1);
    expect(await c.prisma.workflowAuditEvent.count({ where: { execId: id } })).toBeGreaterThanOrEqual(4);

    const org = (await c.http().get(`${BASE}/org-center?tenant=org-1`).set(a1).expect(200)).body; expect(org).toMatchObject({ completed: 1, failed: 0 }); expect(org.stp.rate).toBe(0); // it needed approval, so it is not straight-through
    expect((await c.http().get(`${BASE}/org-center?tenant=org-2`).set(a1).expect(200)).body).toMatchObject({ completed: 0 });
    expect((await c.http().get(`${BASE}/executions?tenant=org-2`).set(a1).expect(200)).body).toHaveLength(0);
    const plat = (await c.http().get(`${BASE}/platform-center`).set(a1).expect(200)).body; expect(JSON.stringify(plat)).not.toContain('org-1');
  });

  it('the kill switch stops new runs and survives in the database', async () => {
    await gateOn();
    for (const t of ['VALIDATED', 'TESTED', 'PENDING_APPROVAL']) await move(a1, t);
    await review(a2, 'template-reviewer'); await review(a3, 'security'); await move(a2, 'PUBLISHED'); await move(a2, 'ACTIVE');
    await c.http().post(`${BASE}/switches`).set(a1).send({ scope: 'global', paused: true }).expect(200);
    const r = await c.http().post(`${BASE}/executions`).set(a1).send({ tenant: 'org-1', workflowId: 'ops.stale_followup', eventId: 'ev-k', title: 'x' }).expect(200);
    expect(r.body).toMatchObject({ ok: false, code: 'KILL_SWITCH' });
    const saved = await c.prisma.workflowTemplateRecord.findUnique({ where: { key: 'switches' } }); expect((saved!.body as { switches: { global: boolean } }).switches.global).toBe(false);
  });

  it('is refused for a caller without an operations role', async () => {
    const nobody = await c.as('sub_nobody'); await c.http().get(`${BASE}/status`).set(nobody).expect(403);
  });
});
