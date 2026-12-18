import { createCtx, TestCtx } from './harness';

/**
 * PROV-AT fixture HTTP: Provider 360 registry + profile.
 * Proves OFF default, ABAC scope deny (assignment-preserving), ACTIVITY_UNKNOWN when login SoR missing.
 * Synthetic orgs only — no PHI, no invent PASS.
 */
const B = '/api/v1/admin/internal/control-center/providers';
const ENV = 'CONTROL_CENTER_PROVIDER_360_ENABLED';

describe('Control Center Provider 360 (PROV)', () => {
  let c: TestCtx;
  const prev = { markets: process.env.CONTROL_CENTER_MARKETS, flag: process.env[ENV] };
  const tok = async (roles: string[], sub?: string, claims?: Record<string, unknown>) => ({
    Authorization: `Bearer ${await c.token({ sub: sub ?? `prov_${roles.join('_')}`, roles, claims })}`,
  });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });
  afterAll(async () => {
    for (const [k, v] of [['CONTROL_CENTER_MARKETS', prev.markets], [ENV, prev.flag]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    const now = Date.now();
    const conn = (id: string, orgRef: string, market: string, status: string) =>
      c.prisma.partnerConnection.create({
        data: {
          id,
          kind: 'DENTAL',
          orgRef,
          name: `Synthetic ${orgRef}`,
          nameAr: `منشأة ${orgRef}`,
          market,
          statusTokenHash: 'h',
          status,
          liveAt: status === 'LIVE' ? new Date(now - 60 * 86_400_000) : null,
          readiness: { steps: [{ key: 'a', status: 'done' }] },
        },
      });
    await conn('pc_prov_live', 'prov_org_live', 'EG', 'LIVE');
    await conn('pc_prov_sa', 'prov_org_sa', 'SA', 'IN_REVIEW');
  });

  it('PROV-AT11: OFF by default → 403 FEATURE_DISABLED naming env key', async () => {
    delete process.env[ENV];
    const r = await c.http().get(B).set(await tok(['platform_owner']));
    expect([r.status, r.body.code, r.body.key]).toEqual([403, 'FEATURE_DISABLED', ENV]);
  });

  it('PROV-AT12: Business seats list registry; EG-only never sees SA org (scope deny)', async () => {
    const owner = await c.http().get(B).set(await tok(['platform_owner']));
    expect(owner.status).toBe(200);
    const ownerRefs = owner.body.organisations.map((o: { orgRef: string }) => o.orgRef).sort();
    expect(ownerRefs).toEqual(['prov_org_live', 'prov_org_sa']);

    const eg = await c.http().get(B).set(await tok(['business_super_admin']));
    expect(eg.status).toBe(200);
    expect(eg.body.organisations.map((o: { orgRef: string }) => o.orgRef)).toEqual(['prov_org_live']);
    expect(eg.body.pagination).toEqual(expect.objectContaining({ page: 1, total: 1 }));
    expect(eg.body.statusDimensions).toEqual([
      'acquisition', 'onboarding', 'commercialReadiness', 'subscription', 'activity', 'marketplace', 'compliance',
    ]);
    expect(eg.body.subscriptionStatuses).toEqual(expect.arrayContaining(['UNKNOWN', 'ACTIVE_PAID', 'NEVER_SUBSCRIBED']));
    expect(eg.body.queryPath).toBe('ORG_INDEX_PAGE');
    const paged = await c.http().get(`${B}?page=1&pageSize=1`).set(await tok(['platform_owner']));
    expect(paged.status).toBe(200);
    expect(paged.body.organisations).toHaveLength(1);
    expect(paged.body.pagination).toEqual(expect.objectContaining({ page: 1, pageSize: 1, total: 2 }));
    expect(paged.body.portfolioScope?.capped).toBe(false);
    // R10-01: without billing credentials, subscription stays UNKNOWN even when org is LIVE.
    expect(eg.body.organisations[0].subscriptionStatus).toBe('UNKNOWN');
    expect(eg.body.organisations[0].statuses.commercialReadiness).toMatch(/READY|NOT_READY|UNKNOWN/);
    expect(eg.body.organisations[0].statuses.subscription).toBe('UNKNOWN');
  });

  it('R10-01/R10-16/R11-08: READY readiness ≠ ACTIVE_PAID; page path does not invent paid; subscription filter stays on org-index path', async () => {
    await c.prisma.providerApplication.create({
      data: {
        id: 'pap_prov_ready',
        orgRef: 'prov_org_live',
        countryCode: 'EG',
        verticalsKey: 'DENTAL',
        status: 'ACTIVATED',
        verificationMode: 'STANDARD',
        createdBy: 'prov_seed',
        record: {
          verticals: ['DENTAL'],
          facts: { subscriptionReady: true, payReady: true },
          lastActivityAt: new Date().toISOString(),
          history: [{ at: new Date().toISOString(), kind: 'APPLICATION', to: 'ACTIVATED' }],
        },
      },
    });
    const h = await tok(['business_super_admin']);
    const listed = await c.http().get(B).set(h);
    expect(listed.status).toBe(200);
    const live = listed.body.organisations.find((o: { orgRef: string }) => o.orgRef === 'prov_org_live');
    expect(live.statuses.commercialReadiness).toBe('READY');
    expect(live.subscriptionStatus).toBe('UNKNOWN');
    expect(live.statuses.subscription).toBe('UNKNOWN');

    const profile = await c.http().get(`${B}/prov_org_live`).set(await tok(['kiorly_finance']));
    expect(profile.status).toBe(200);
    expect(profile.body.commercial.commercialReadiness).toBe('READY');
    expect(profile.body.commercial.subscriptionStatus).toBe('UNKNOWN');
    expect(profile.body.commercial.billingAuthority).toBe('UNAVAILABLE');
    expect(profile.body.commercial.contractedRecurringMinor).toBeNull();

    const filtered = await c.http().get(`${B}?subscription=UNKNOWN&pageSize=1`).set(h);
    expect(filtered.status).toBe(200);
    expect(filtered.body.queryPath).toBe('ORG_INDEX_PAGE');
    expect(filtered.body.organisations).toHaveLength(1);
    expect(filtered.body.pagination).toEqual(expect.objectContaining({ page: 1, pageSize: 1 }));
    expect(filtered.body.pagination.total).toBeGreaterThanOrEqual(1);
    expect(filtered.body.organisations.every((o: { subscriptionStatus: string }) => o.subscriptionStatus === 'UNKNOWN')).toBe(true);
    expect(filtered.body.portfolioScope?.capped).toBe(false);

    const never = await c.http().get(`${B}?subscription=NEVER_SUBSCRIBED`).set(h);
    expect(never.status).toBe(200);
    expect(never.body.queryPath).toBe('ORG_INDEX_PAGE');
    // Without a completeness proof, absence is UNKNOWN — NEVER_SUBSCRIBED filter must not invent never-subscribed orgs.
    expect(never.body.organisations).toEqual([]);
    expect(never.body.pagination.total).toBe(0);
  });

  it('PROV-AT13: out-of-scope profile → 404 ORG_NOT_FOUND and audited access_denied', async () => {
    const h = await tok(['business_super_admin']);
    const denied = await c.http().get(`${B}/prov_org_sa`).set(h);
    expect([denied.status, denied.body.code]).toEqual([404, 'ORG_NOT_FOUND']);
    expect(
      await c.prisma.auditLog.count({ where: { action: 'provider_360.access_denied', resourceId: 'prov_org_sa' } }),
    ).toBe(1);

    const ok = await c.http().get(`${B}/prov_org_live`).set(h);
    expect(ok.status).toBe(200);
    expect(ok.body.clinical).toBe('DENIED');
    expect(ok.body.allowedTabs).toEqual(expect.arrayContaining(['overview', 'activity']));
  });

  it('PROV-AT14: ACTIVITY_UNKNOWN for lastLogin when ActivitySignalPort unavailable; meaningful usage from ops timestamps', async () => {
    const h = await tok(['kiorly_ops']);
    const r = await c.http().get(`${B}/prov_org_live`).set(h);
    expect(r.status).toBe(200);
    // Default ActivitySignalPort is UNAVAILABLE → honest ACTIVITY_UNKNOWN (R10-02; no invented login).
    expect(r.body.activity.lastLogin.status).toBe('ACTIVITY_UNKNOWN');
    expect(r.body.activity.lastLogin.sourceDetail).toBe('LOGIN_SOURCE_UNAVAILABLE');
    expect(r.body.activity.lastLogin.coverage).toBe('UNKNOWN');
    expect(r.body.activity.signalSource).toBe('UNAVAILABLE');
    // LIVE connection supplies meaningful usage via CONNECTION_LIVE
    expect(r.body.activity.lastMeaningfulUsage.status).toBe('KNOWN');
    expect(r.body.activity.lastMeaningfulUsage.eventKinds).toEqual(expect.arrayContaining(['CONNECTION_LIVE']));
    expect(r.body.overview.activitySummary.lastLoginAt).toBeNull();
  });

  it('PROV-AT15: Marketplace seats denied; filter activity=ACTIVITY_UNKNOWN is server-side', async () => {
    const mkt = await c.http().get(B).set(await tok(['marketplace_super_admin']));
    expect(mkt.status).toBe(403);

    // Org with only connection LIVE has known meaningful usage — filter ACTIVITY_UNKNOWN yields empty for EG live.
    const filtered = await c.http().get(`${B}?activity=ACTIVITY_UNKNOWN`).set(await tok(['business_super_admin']));
    expect(filtered.status).toBe(200);
    expect(filtered.body.organisations).toEqual([]);
    expect(filtered.body.pagination.total).toBe(0);
  });

  it('PROV-AT16: governed bulk forbids financial action; ASSIGN_OWNER stays in scope (eligible self)', async () => {
    const h = await tok(['kiorly_admin'], 'prov_admin');
    const bad = await c.http().post(`${B}/bulk`).set(h).send({ action: 'REFUND', orgRefs: ['prov_org_live'] });
    expect([bad.status, bad.body.code]).toEqual([400, 'BULK_ACTION_FORBIDDEN']);

    const ok = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'ASSIGN_OWNER',
      orgRefs: ['prov_org_live', 'prov_org_sa'],
      ownerSub: 'prov_admin',
      // Fixture token — short / non-secret-shaped (avoids gitleaks generic-api-key).
      idempotencyKey: 'fx-idem-a',
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual(expect.objectContaining({ processed: 1, denied: 1, ownerValidated: true }));
    expect(ok.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ orgRef: 'prov_org_live', status: 'ok' }),
        expect.objectContaining({ orgRef: 'prov_org_sa', status: 'denied', code: 'ORG_NOT_IN_SCOPE' }),
      ]),
    );
    const acc = await c.prisma.customerSuccessAccount.findUnique({ where: { orgRef: 'prov_org_live' } });
    expect(acc?.ownerSub).toBe('prov_admin');

    // Idempotent replay returns the same durable result.
    const replay = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'ASSIGN_OWNER',
      orgRefs: ['prov_org_live'],
      ownerSub: 'prov_admin',
      idempotencyKey: 'fx-idem-a',
    });
    expect(replay.status).toBe(201);
    expect(replay.body.idempotencyKey ?? replay.body.ownerValidated).toBeTruthy();
    expect(replay.body.processed).toBe(1);
  });

  it('PROV-AT17 R10-05: reject arbitrary ownerSub and ineligible (offboarded) assignee', async () => {
    const h = await tok(['kiorly_admin'], 'prov_admin2');
    const arbitrary = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'ASSIGN_OWNER',
      orgRefs: ['prov_org_live'],
      ownerSub: 'ghost-owner-not-in-workforce',
    });
    expect([arbitrary.status, arbitrary.body.code]).toEqual([400, 'OWNER_OUT_OF_SCOPE']);

    await c.prisma.internalStaffMember.create({
      data: {
        brand: 'kiorly',
        department: 'cs',
        displayName: 'Offboarded CS',
        workEmail: 'offboarded-cs@example.test',
        passportSub: 'offboarded_cs_1',
        roles: ['kiorly_ops'],
        status: 'OFFBOARDED',
        onboardedBy: 'prov_admin2',
        offboardedBy: 'prov_admin2',
        offboardedAt: new Date(),
        offboardReason: 'left',
      },
    });
    const ineligible = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'ASSIGN_OWNER',
      orgRefs: ['prov_org_live'],
      ownerSub: 'offboarded_cs_1',
    });
    expect([ineligible.status, ineligible.body.code]).toEqual([400, 'OWNER_OUT_OF_SCOPE']);

    await c.prisma.internalStaffMember.create({
      data: {
        brand: 'kiorly',
        department: 'cs',
        displayName: 'Eligible CS',
        workEmail: 'eligible-cs@example.test',
        passportSub: 'eligible_cs_1',
        roles: ['kiorly_ops'],
        status: 'ACTIVE',
        onboardedBy: 'prov_admin2',
      },
    });
    const happy = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'ASSIGN_OWNER',
      orgRefs: ['prov_org_live'],
      ownerSub: 'eligible_cs_1',
      idempotencyKey: 'fx-idem-b',
    });
    expect(happy.status).toBe(201);
    expect(happy.body).toEqual(expect.objectContaining({ processed: 1, ownerValidated: true }));
    const acc = await c.prisma.customerSuccessAccount.findUnique({ where: { orgRef: 'prov_org_live' } });
    expect(acc?.ownerSub).toBe('eligible_cs_1');
  });

  it('PROV-AT18 R10-06: EXPORT_SELECTION uses secure export (no inline orgs); unauthorized export denied', async () => {
    const h = await tok(['kiorly_admin'], 'prov_exporter');
    const deniedCols = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'EXPORT_SELECTION',
      orgRefs: ['prov_org_live'],
      columns: ['orgRef', 'phone'],
    });
    expect([deniedCols.status, deniedCols.body.code]).toEqual([400, 'FORBIDDEN_EXPORT_FIELD']);

    const mkt = await c.http().post(`${B}/bulk`).set(await tok(['marketplace_super_admin'], 'mkt_x')).send({
      action: 'EXPORT_SELECTION',
      orgRefs: ['prov_org_live'],
    });
    expect(mkt.status).toBe(403);

    const ok = await c.http().post(`${B}/bulk`).set(h).send({
      action: 'EXPORT_SELECTION',
      orgRefs: ['prov_org_live', 'prov_org_sa'],
      idempotencyKey: 'fx-idem-c',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.organisations).toBeUndefined();
    expect(ok.body.export).toEqual(
      expect.objectContaining({
        domain: 'provider_registry',
        status: 'READY',
        clinical: 'DENIED',
        contactFields: 'DENIED',
        financialFields: 'DENIED',
      }),
    );
    expect(ok.body.export.downloadToken).toBeTruthy();
    expect(ok.body.processed).toBe(1);
    expect(ok.body.denied).toBe(1);

    const dl = await c.http()
      .get(`${B}/exports/${ok.body.export.id}/download`)
      .query({ token: ok.body.export.downloadToken })
      .set(h);
    expect(dl.status).toBe(200);
    const body = typeof dl.text === 'string' && dl.text.length ? dl.text : String(dl.body ?? '');
    expect(body).toMatch(/orgRef/);
    expect(body).not.toMatch(/phone|email|diagnosis/i);

    const stored = await c.prisma.controlCenterExportRequest.findUnique({ where: { id: ok.body.export.id } });
    expect(stored?.domain).toBe('provider_registry');
    expect((stored?.filters as { domain?: string } | null)?.domain).toBe('provider_registry');
  });

  it('R11-18: download is denied after assignment scope reduction and after offboarding', async () => {
    const seat = (tenants: string[]) => ({
      kx_role_assignments: [{
        role: 'kiorly_admin', productScope: 'business', countries: ['EG'], verticals: ['*'], tenants, status: 'ACTIVE',
      }],
    });
    const exporter = await tok(['kiorly_admin'], 'prov_scope_exporter', seat(['prov_org_live']));
    const created = await c.http().post(`${B}/bulk`).set(exporter).send({
      action: 'EXPORT_SELECTION',
      orgRefs: ['prov_org_live'],
    });
    expect(created.status).toBe(201);
    const id = created.body.export.id as string;
    const token = created.body.export.downloadToken as string;
    const ok = await c.http().get(`${B}/exports/${id}/download`).query({ token }).set(exporter);
    expect(ok.status).toBe(200);

    const reduced = await tok(['kiorly_admin'], 'prov_scope_exporter', seat(['prov_org_sa']));
    const denied = await c.http().get(`${B}/exports/${id}/download`).query({ token }).set(reduced);
    const deniedBody = denied.body?.code ? denied.body : JSON.parse(denied.text || '{}');
    expect(denied.status).toBe(403);
    expect(['FORBIDDEN_SCOPE', 'FORBIDDEN_COUNTRY', 'ORG_NOT_FOUND']).toContain(deniedBody.code);

    // The generic reporting download does not re-check organisation scope. It must not serve this artifact.
    const prevReporting = process.env.CONTROL_CENTER_REPORTING_ENABLED;
    process.env.CONTROL_CENTER_REPORTING_ENABLED = 'true';
    try {
      const viaReporting = await c.http()
        .get(`/api/v1/admin/internal/control-center/reporting/exports/${id}/download`)
        .query({ token })
        .set(reduced);
      const reportingBody = viaReporting.body?.code ? viaReporting.body : JSON.parse(viaReporting.text || '{}');
      expect([viaReporting.status, reportingBody.code]).toEqual([403, 'PROVIDER_EXPORT_ROUTE_REQUIRED']);
      const reportingCreate = await c.http()
        .post('/api/v1/admin/internal/control-center/reporting/exports')
        .set(exporter)
        .send({ domain: 'provider_registry', columns: ['orgRef', 'market'] });
      const createBody = reportingCreate.body?.code ? reportingCreate.body : JSON.parse(reportingCreate.text || '{}');
      expect([reportingCreate.status, createBody.code]).toEqual([403, 'PROVIDER_EXPORT_ROUTE_REQUIRED']);
    } finally {
      if (prevReporting === undefined) delete process.env.CONTROL_CENTER_REPORTING_ENABLED;
      else process.env.CONTROL_CENTER_REPORTING_ENABLED = prevReporting;
    }

    await c.prisma.internalStaffMember.create({
      data: {
        brand: 'kiorly', department: 'cs', displayName: 'Export Admin', workEmail: 'export-admin@example.test',
        passportSub: 'prov_offboard_exporter', roles: ['kiorly_admin'], status: 'ACTIVE', onboardedBy: 'seed',
      },
    });
    const live = await tok(['kiorly_admin'], 'prov_offboard_exporter');
    const exp = await c.http().post(`${B}/bulk`).set(live).send({ action: 'EXPORT_SELECTION', orgRefs: ['prov_org_live'] });
    expect(exp.status).toBe(201);
    await c.prisma.internalStaffMember.updateMany({
      where: { passportSub: 'prov_offboard_exporter' },
      data: { status: 'OFFBOARDED', offboardedBy: 'seed', offboardedAt: new Date(), offboardReason: 'left' },
    });
    const afterOffboard = await c.http()
      .get(`${B}/exports/${exp.body.export.id}/download`)
      .query({ token: exp.body.export.downloadToken })
      .set(live);
    const offboardBody = afterOffboard.body?.code ? afterOffboard.body : JSON.parse(afterOffboard.text || '{}');
    expect([afterOffboard.status, offboardBody.code]).toEqual([403, 'OFFBOARDED']);
  });

  it('R11-19: self-assign stays scoped; offboarded or expired assignee is denied', async () => {
    await c.prisma.internalStaffMember.create({
      data: {
        brand: 'kiorly', department: 'cs', displayName: 'Self Admin', workEmail: 'self-admin@example.test',
        passportSub: 'prov_self_admin', roles: ['kiorly_admin'], status: 'ACTIVE', onboardedBy: 'seed',
      },
    });
    const self = await tok(['kiorly_admin'], 'prov_self_admin');
    const assigned = await c.http().post(`${B}/bulk`).set(self).send({
      action: 'ASSIGN_OWNER', orgRefs: ['prov_org_live'], ownerSub: 'prov_self_admin',
    });
    expect(assigned.status).toBe(201);
    expect(assigned.body.processed).toBe(1);

    await c.prisma.internalStaffMember.updateMany({
      where: { passportSub: 'prov_self_admin' },
      data: { status: 'OFFBOARDED', offboardedBy: 'seed', offboardedAt: new Date(), offboardReason: 'left' },
    });
    const selfOff = await c.http().post(`${B}/bulk`).set(self).send({
      action: 'ASSIGN_OWNER', orgRefs: ['prov_org_live'], ownerSub: 'prov_self_admin',
    });
    expect([selfOff.status, selfOff.body.code]).toEqual([400, 'OWNER_OUT_OF_SCOPE']);

    await c.prisma.internalStaffMember.create({
      data: {
        brand: 'kiorly', department: 'cs', displayName: 'Expired CS', workEmail: 'expired-cs@example.test',
        passportSub: 'expired_cs_1', roles: ['kiorly_ops'], status: 'ACTIVE', onboardedBy: 'seed',
      },
    });
    await c.prisma.opsStaffContact.create({
      data: {
        sub: 'expired_cs_1',
        roles: ['kiorly_ops'],
        roleAssignments: [{
          role: 'kiorly_ops', productScope: 'business', countries: ['EG'], verticals: ['*'],
          status: 'ACTIVE', effectiveUntil: '2020-01-01T00:00:00.000Z',
        }],
      },
    });
    const admin = await tok(['kiorly_admin'], 'prov_admin_r11');
    const expired = await c.http().post(`${B}/bulk`).set(admin).send({
      action: 'ASSIGN_OWNER', orgRefs: ['prov_org_live'], ownerSub: 'expired_cs_1',
    });
    expect([expired.status, expired.body.code]).toEqual([400, 'OWNER_OUT_OF_SCOPE']);
  });
});
