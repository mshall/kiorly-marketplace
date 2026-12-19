import { createCtx, TestCtx } from './harness';

/**
 * CC-ENT-CS Customer Success Center HTTP smoke. Synthetic organisations only (no PHI). Proves: OFF by default (403 FEATURE_DISABLED), authorized Business seats
 * vs denied Marketplace / legacy seats, capability splits (sales read-only, ops no account/CSV), market + R-10 tenant scope, and a persisted, audited task lifecycle.
 */
const B = '/api/v1/admin/internal/control-center/customer-success';
const ENV = 'CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED';

describe('Control Center customer success center', () => {
  let c: TestCtx;
  const prev = { markets: process.env.CONTROL_CENTER_MARKETS, cs: process.env[ENV], writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED };
  const tok = async (roles: string[], sub?: string, claims?: Record<string, unknown>) => ({ Authorization: `Bearer ${await c.token({ sub: sub ?? `cs_${roles.join('_')}`, roles, claims })}` });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });
  afterAll(async () => {
    for (const [k, v] of [['CONTROL_CENTER_MARKETS', prev.markets], [ENV, prev.cs], ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', prev.writes]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    delete process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED;
    const now = Date.now();
    const conn = (id: string, orgRef: string, market: string, status: string) => c.prisma.partnerConnection.create({
      data: { id, kind: 'DENTAL', orgRef, name: `Synthetic ${orgRef}`, nameAr: `منشأة ${orgRef}`, market, statusTokenHash: 'h', status, liveAt: status === 'LIVE' ? new Date(now - 60 * 86_400_000) : null, readiness: { steps: [{ key: 'a', status: 'done' }, { key: 'b', status: 'todo' }] } },
    });
    await conn('pc_cs_live', 'cs_org_live', 'EG', 'LIVE');
    await conn('pc_cs_sa', 'cs_org_sa', 'SA', 'IN_REVIEW');
    await conn('pc_cs_rej', 'cs_org_rejected', 'EG', 'REJECTED');
    const record = {
      applicationId: 'pap_cs_1', orgRef: 'cs_org_onboarding', countryCode: 'EG', verticals: ['LAB'], status: 'AWAITING_DOCUMENTS',
      createdAt: new Date(now - 40 * 86_400_000).toISOString(), lastActivityAt: new Date(now - 20 * 86_400_000).toISOString(),
      tasks: { licence: { mandatory: true, status: 'VERIFIED' }, tax: { mandatory: true, status: 'PENDING' } }, facts: {},
      history: [{ at: new Date(now - 39 * 86_400_000).toISOString(), kind: 'APPLICATION', to: 'SUBMITTED' }],
    };
    await c.prisma.providerApplication.create({ data: { id: 'pap_cs_1', orgRef: 'cs_org_onboarding', countryCode: 'EG', verticalsKey: 'LAB', status: 'AWAITING_DOCUMENTS', verificationMode: 'STANDARD', revision: 1, record, createdBy: 'seed' } });
    await c.prisma.controlCenterSupportTicket.create({ data: { subject: 'Synthetic setup question', createdBy: 'seed', market: 'EG', productScope: 'business', tenantId: 'cs_org_live' } });
    await c.prisma.internalStaffMember.create({ data: { brand: 'kiorly', department: 'support', workEmail: 'cs.agent@example.test', displayName: 'CS Agent', passportSub: 'cs_staff_support', roles: ['kiorly_support'], status: 'ACTIVE', onboardedBy: 'seed' } });
  });

  const orgRefs = (body: { organisations: Array<{ orgRef: string }> }) => body.organisations.map((o) => o.orgRef).sort();

  it('is OFF by default: 403 FEATURE_DISABLED naming the env key, even for break-glass', async () => {
    delete process.env[ENV];
    for (const roles of [['platform_owner'], ['kiorly_admin'], ['business_super_admin']]) {
      const r = await c.http().get(`${B}/overview`).set(await tok(roles));
      expect([roles[0], r.status, r.body.code, r.body.key]).toEqual([roles[0], 403, 'FEATURE_DISABLED', ENV]);
    }
  });

  it('authorized Business seats read the portfolio; EG-only seats never see the SA organisation; REJECTED connections are out', async () => {
    const owner = await c.http().get(`${B}/overview`).set(await tok(['platform_owner']));
    expect(owner.status).toBe(200);
    expect(orgRefs(owner.body)).toEqual(['cs_org_live', 'cs_org_onboarding', 'cs_org_sa']);
    for (const roles of [['business_super_admin'], ['kiorly_admin'], ['kiorly_ops'], ['kiorly_support'], ['kiorly_sales']]) {
      const r = await c.http().get(`${B}/overview`).set(await tok(roles));
      expect([roles[0], r.status]).toEqual([roles[0], 200]);
      expect(orgRefs(r.body)).toEqual(['cs_org_live', 'cs_org_onboarding']);
    }
    expect(owner.body.catalogue.length).toBe(11); // D-71 adds operational_reliability
    expect(owner.body.catalogue.every((x: { source: string; formula: string }) => x.source && x.formula)).toBe(true);
  });

  it('denies Marketplace and legacy seats and anonymous callers', async () => {
    expect((await c.http().get(`${B}/overview`)).status).toBe(401);
    for (const roles of [['marketplace_super_admin'], ['support'], ['ops_admin'], ['finance'], ['growth_admin']]) {
      const r = await c.http().get(`${B}/overview`).set(await tok(roles));
      expect([roles[0], r.status, ['FORBIDDEN_ROLE', 'FORBIDDEN_WORKSPACE'].includes(r.body.code)]).toEqual([roles[0], 403, true]);
      const w = await c.http().post(`${B}/tasks`).set(await tok(roles)).send({ orgRef: 'cs_org_live', title: 'Synthetic follow-up' });
      expect([roles[0], w.status]).toEqual([roles[0], 403]);
    }
  });

  it('org detail: documented indicators from the SoRs; out-of-market or unknown org is 404 and audited', async () => {
    const h = await tok(['business_super_admin']);
    const r = await c.http().get(`${B}/orgs/cs_org_live`).set(h);
    expect(r.status).toBe(200);
    const by = Object.fromEntries((r.body.indicators as Array<{ key: string; status: string; source: string }>).map((i) => [i.key, i]));
    expect(by.listing_status.status).toBe('GREEN');
    expect(by.adoption_bookings.status).toBe('RED'); // LIVE 60 days, no bookings in the window
    expect(by.support_load).toEqual(expect.objectContaining({ status: 'AMBER', value: 1 }));
    expect(by.support_load.source).toContain('ControlCenterSupportTicket');
    expect(r.body.health).toBe('RED');
    expect(r.body.adoption).toEqual(expect.objectContaining({ setupStepsDone: 1, setupStepsTotal: 2, setupPct: 50 }));
    expect(r.body.renewals.billing).toEqual({ state: 'needs_domain_api', owner: 'product' });
    const ob = await c.http().get(`${B}/orgs/cs_org_onboarding`).set(h);
    expect(ob.body.onboarding).toEqual(expect.objectContaining({ pct: 50, mandatoryVerified: 1, mandatoryTotal: 2 }));
    expect(ob.body.indicators.find((i: { key: string }) => i.key === 'onboarding_progress').status).toBe('RED');
    for (const ref of ['cs_org_sa', 'cs_org_rejected', 'nope_org']) {
      const d = await c.http().get(`${B}/orgs/${ref}`).set(h);
      expect([ref, d.status, d.body.code]).toEqual([ref, 404, 'ORG_NOT_FOUND']);
    }
    expect(await c.prisma.auditLog.count({ where: { action: 'customer_success.access_denied', resourceId: 'cs_org_sa' } })).toBe(1);
    expect(await c.prisma.auditLog.count({ where: { action: 'customer_success.org_viewed', resourceId: 'cs_org_live' } })).toBe(1);
  });

  it('persisted task + escalation lifecycle with revisions, tiers and audit; sales is read-only', async () => {
    const sup = await tok(['kiorly_support'], 'cs_support_1');
    const sales = await tok(['kiorly_sales']);
    expect((await c.http().post(`${B}/tasks`).set(sales).send({ orgRef: 'cs_org_live', title: 'Synthetic follow-up' })).status).toBe(403);

    const created = await c.http().post(`${B}/tasks`).set(sup).send({ orgRef: 'cs_org_live', kind: 'ESCALATION', priority: 'HIGH', category: 'ADOPTION', escalationReason: 'CUSTOMER_AT_RISK', title: 'No bookings since go-live', assigneeSub: 'cs_staff_support' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual(expect.objectContaining({ kind: 'ESCALATION', escalationLevel: 1, status: 'OPEN', market: 'EG', revision: 0, assigneeSub: 'cs_staff_support' }));
    expect(created.body.dueAt).toBeTruthy();
    const id = created.body.id as string;
    expect(await c.prisma.customerSuccessTask.findUnique({ where: { id } })).toEqual(expect.objectContaining({ orgRef: 'cs_org_live', createdBy: 'cs_support_1' }));

    const stale = await c.http().patch(`${B}/tasks/${id}`).set(sup).send({ revision: 5, status: 'IN_PROGRESS' });
    expect([stale.status, stale.body.code]).toEqual([409, 'REVISION_CONFLICT']);
    const moved = await c.http().patch(`${B}/tasks/${id}`).set(sup).send({ revision: 0, status: 'IN_PROGRESS' });
    expect([moved.status, moved.body.status, moved.body.revision]).toEqual([200, 'IN_PROGRESS', 1]);
    const up = await c.http().patch(`${B}/tasks/${id}`).set(sup).send({ revision: 1, escalate: true });
    expect([up.status, up.body.escalationLevel]).toEqual([200, 2]);
    const done = await c.http().patch(`${B}/tasks/${id}`).set(sup).send({ revision: 2, status: 'DONE' });
    expect([done.status, !!done.body.closedAt]).toEqual([200, true]);
    const illegal = await c.http().patch(`${B}/tasks/${id}`).set(sup).send({ revision: 3, status: 'BLOCKED' });
    expect([illegal.status, illegal.body.code]).toEqual([409, 'ILLEGAL_TRANSITION']);

    const list = await c.http().get(`${B}/tasks?status=all`).set(sales);
    expect([list.status, list.body.map((t: { id: string }) => t.id)]).toEqual([200, [id]]);
    expect(await c.prisma.auditLog.count({ where: { resourceId: id, action: { in: ['customer_success.escalation_created', 'customer_success.task_updated', 'customer_success.task_escalated'] } } })).toBe(4);

    const phone = await c.http().post(`${B}/tasks`).set(sup).send({ orgRef: 'cs_org_live', title: 'Call owner on 01001234567' });
    expect([phone.status, phone.body.code]).toEqual([400, 'FREE_TEXT_SENSITIVE']);
    const outsider = await c.http().post(`${B}/tasks`).set(sup).send({ orgRef: 'cs_org_live', title: 'Synthetic follow-up', assigneeSub: 'random_marketplace_person' });
    expect([outsider.status, outsider.body.code]).toEqual([400, 'ASSIGNEE_OUT_OF_SCOPE']);
    const sa = await c.http().post(`${B}/tasks`).set(sup).send({ orgRef: 'cs_org_sa', title: 'Synthetic follow-up' });
    expect([sa.status, sa.body.code]).toEqual([404, 'ORG_NOT_FOUND']);

    const saTask = await c.prisma.customerSuccessTask.create({ data: { id: 'kx_cst_sa', orgRef: 'cs_org_sa', market: 'SA', category: 'OTHER', title: 'SA only', createdBy: 'seed', updatedBy: 'seed' } });
    const hidden = await c.http().patch(`${B}/tasks/${saTask.id}`).set(sup).send({ revision: 0, status: 'DONE' });
    expect([hidden.status, hidden.body.code]).toEqual([404, 'TASK_NOT_FOUND']);
  });

  it('admin-writes kill switch blocks task writes', async () => {
    process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED = 'false';
    const r = await c.http().post(`${B}/tasks`).set(await tok(['kiorly_admin'])).send({ orgRef: 'cs_org_live', title: 'Synthetic follow-up' });
    expect(r.status).toBe(403);
    expect(await c.prisma.customerSuccessTask.count()).toBe(0);
  });

  it('account ownership + CS dates: admin seats only, revisioned, audited; ops is refused', async () => {
    const ops = await c.http().put(`${B}/orgs/cs_org_live/account`).set(await tok(['kiorly_ops'])).send({ ownerSub: 'cs_staff_support' });
    expect(ops.status).toBe(403);
    const admin = await tok(['kiorly_admin'], 'cs_admin_1');
    const renewal = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const set = await c.http().put(`${B}/orgs/cs_org_live/account`).set(admin).send({ ownerSub: 'cs_staff_support', renewalDueAt: renewal });
    expect(set.status).toBe(200);
    expect(set.body).toEqual(expect.objectContaining({ ownerSub: 'cs_staff_support', ownerAssignedBy: 'cs_admin_1', revision: 0, datesSource: 'CS_RECORDED' }));
    const conflict = await c.http().put(`${B}/orgs/cs_org_live/account`).set(admin).send({ trialEndsAt: renewal });
    expect([conflict.status, conflict.body.code]).toEqual([409, 'REVISION_CONFLICT']);
    const bad = await c.http().put(`${B}/orgs/cs_org_live/account`).set(admin).send({ revision: 0, ownerSub: 'not_staff' });
    expect([bad.status, bad.body.code]).toEqual([400, 'OWNER_OUT_OF_SCOPE']);
    const detail = await c.http().get(`${B}/orgs/cs_org_live`).set(admin);
    expect(detail.body.indicators.find((i: { key: string }) => i.key === 'renewal_window')).toEqual(expect.objectContaining({ status: 'RED', value: 19 }));
    const mine = await c.http().get(`${B}/overview?owner=cs_staff_support`).set(admin);
    expect(orgRefs(mine.body)).toEqual(['cs_org_live']);
    expect(await c.prisma.auditLog.count({ where: { action: 'customer_success.account_updated', resourceId: 'cs_org_live' } })).toBe(1);
  });

  it('R-10: a support seat restricted to one tenant sees only that organisation', async () => {
    const h = await tok(['kiorly_support'], 'cs_r10', { kx_role_assignments: [{ role: 'kiorly_support', productScope: 'business', countries: ['EG'], verticals: ['*'], tenants: ['cs_org_live'], status: 'ACTIVE' }] });
    const r = await c.http().get(`${B}/overview`).set(h);
    expect([r.status, orgRefs(r.body)]).toEqual([200, ['cs_org_live']]);
    expect((await c.http().get(`${B}/orgs/cs_org_onboarding`).set(h)).status).toBe(404);
  });

  it('reports: ops gets JSON but not CSV; admin exports CSV; support and sales get no reports', async () => {
    const ops = await tok(['kiorly_ops']);
    const j = await c.http().get(`${B}/reports/onboarding`).set(ops);
    expect([j.status, j.body.kind, j.body.rows.map((r: { orgRef: string }) => r.orgRef)]).toEqual([200, 'onboarding', ['cs_org_onboarding']]);
    expect((await c.http().get(`${B}/reports/unknown`).set(ops)).status).toBe(400);
    expect((await c.http().get(`${B}/reports/portfolio/export.csv`).set(ops)).status).toBe(403);
    for (const roles of [['kiorly_support'], ['kiorly_sales']]) expect([roles[0], (await c.http().get(`${B}/reports/portfolio`).set(await tok(roles))).status]).toEqual([roles[0], 403]);
    const csv = await c.http().get(`${B}/reports/portfolio/export.csv`).set(await tok(['kiorly_admin']));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.startsWith('\ufefforgRef,name,product')).toBe(true);
    expect(csv.text).toContain('cs_org_live');
    expect(csv.text).not.toContain('cs_org_sa');
    expect(await c.prisma.auditLog.count({ where: { action: 'customer_success.report_generated' } })).toBe(2);
  });
});
