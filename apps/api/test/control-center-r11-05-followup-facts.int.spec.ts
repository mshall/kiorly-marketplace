import { createCtx, TestCtx } from './harness';

/**
 * R11-05 — Authoritative automation facts (negative HTTP + provenance).
 *
 * Proves: simulation with client facts does not create tasks; execution ignores
 * client facts; unauthorized target denied; provenance fields present.
 * Synthetic orgs only — no PHI. Cognito default. Flag OFF unless suite enables it.
 */
const B = '/api/v1/admin/internal/control-center/provider-followups';
const ENV = 'CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED';

describe('R11-05 provider follow-up authoritative facts (negative HTTP)', () => {
  let c: TestCtx;
  const prev = {
    flag: process.env[ENV],
    markets: process.env.CONTROL_CENTER_MARKETS,
    writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED,
  };

  const auth = async (sub: string, roles: string[], assignments?: unknown) => ({
    Authorization: `Bearer ${await c.token({
      sub,
      roles,
      claims: assignments === undefined ? undefined : { kx_role_assignments: assignments },
    })}`,
  });

  const bizEg = (over: Record<string, unknown> = {}) => ({
    role: 'business_super_admin',
    productScope: 'business',
    countries: ['EG'],
    verticals: ['*'],
    status: 'ACTIVE',
    ...over,
  });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA,AE';
    c = await createCtx();
  });

  afterAll(async () => {
    for (const [k, v] of [
      [ENV, prev.flag],
      ['CONTROL_CENTER_MARKETS', prev.markets],
      ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', prev.writes],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });

  beforeEach(async () => {
    await c.reset();
    process.env[ENV] = 'true';
    delete process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED;
    const now = Date.now();
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_fu_eg',
        kind: 'CLINIC',
        orgRef: 'fu_org_eg',
        name: 'Synthetic FU EG',
        nameAr: 'عيادة',
        market: 'EG',
        statusTokenHash: 'h',
        status: 'LIVE',
        liveAt: new Date(now - 10 * 86_400_000),
        readiness: { steps: [{ key: 'a', status: 'done' }] },
      },
    });
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_fu_sa',
        kind: 'CLINIC',
        orgRef: 'fu_org_sa',
        name: 'Synthetic FU SA',
        nameAr: 'عيادة',
        market: 'SA',
        statusTokenHash: 'h',
        status: 'LIVE',
        liveAt: new Date(now - 10 * 86_400_000),
        readiness: { steps: [{ key: 'a', status: 'done' }] },
      },
    });
  });

  it('flag OFF → 403 FEATURE_DISABLED', async () => {
    delete process.env[ENV];
    const r = await c.http().post(`${B}/evaluate`).set(await auth('fu_owner', ['platform_owner'])).send({
      targetRef: 'fu_org_eg',
      facts: { registrationComplete: false },
    });
    expect([r.status, r.body.code, r.body.key]).toEqual([403, 'FEATURE_DISABLED', ENV]);
  });

  it('simulation with client facts does not create runs or CS tasks', async () => {
    const h = await auth('fu_sim', ['platform_owner']);
    await c.http().post(`${B}/rules`).set(h).send({
      key: 'r11-sim-reg',
      triggerKind: 'REGISTRATION_INCOMPLETE',
      title: 'Sim registration incomplete',
      enabled: true,
      requiresApproval: false,
      actionKind: 'INTERNAL_TASK',
    }).expect(201);

    const beforeTasks = await c.prisma.customerSuccessTask.count();
    const beforeRuns = await c.prisma.growthProviderFollowUpRun.count();

    const sim = await c.http().post(`${B}/simulate`).set(h).send({
      targetRef: 'fu_org_eg',
      facts: { registrationComplete: false, paying: true, activityAvailable: true, lastMeaningfulUsageAt: '2020-01-01T00:00:00Z' },
    });
    expect(sim.status).toBe(201);
    expect(sim.body.mode).toBe('simulation');
    expect(sim.body.durableSideEffects).toBe(false);
    expect(sim.body.provenance).toEqual(
      expect.objectContaining({
        mode: 'simulation',
        basis: 'CLIENT_SYNTHETIC',
        clientFactsIgnored: false,
        sources: expect.arrayContaining(['CLIENT_SYNTHETIC']),
      }),
    );
    expect(sim.body.results.some((r: { status: string }) => r.status === 'WOULD_MATCH')).toBe(true);
    expect(sim.body.results.every((r: { wouldCreateTask: boolean }) => r.wouldCreateTask === false)).toBe(true);

    expect(await c.prisma.customerSuccessTask.count()).toBe(beforeTasks);
    expect(await c.prisma.growthProviderFollowUpRun.count()).toBe(beforeRuns);
  });

  it('execution ignores forged client facts; provenance is AUTHORITATIVE_SOR', async () => {
    const h = await auth('fu_exe', ['platform_owner']);
    // Org has LIVE connection but no ACTIVATED application → SoR registrationComplete=false.
    // Forged client facts claim registrationComplete=true (would skip REGISTRATION_INCOMPLETE).
    await c.http().post(`${B}/rules`).set(h).send({
      key: 'r11-exe-reg',
      triggerKind: 'REGISTRATION_INCOMPLETE',
      title: 'Exe registration incomplete',
      enabled: true,
      requiresApproval: true,
      actionKind: 'INTERNAL_TASK',
    }).expect(201);

    const forged = await c.http().post(`${B}/evaluate`).set(h).send({
      targetRef: 'fu_org_eg',
      mode: 'execution',
      facts: {
        registrationComplete: true,
        paying: true,
        activityAvailable: true,
        lastMeaningfulUsageAt: '2020-01-01T00:00:00Z',
      },
    });
    expect(forged.status).toBe(201);
    expect(forged.body.mode).toBe('execution');
    expect(forged.body.guards.clientFactsIgnored).toBe(true);
    expect(forged.body.provenance).toEqual(
      expect.objectContaining({
        mode: 'execution',
        basis: 'AUTHORITATIVE_SOR',
        clientFactsIgnored: true,
      }),
    );
    expect(forged.body.facts.registrationComplete).toBe(false);
    // Forged "complete" registration must not suppress the SoR-backed match.
    const reg = forged.body.results.find((r: { ruleKey: string }) => r.ruleKey === 'r11-exe-reg');
    expect(reg.status).toBe('PENDING_APPROVAL');
    expect(typeof reg.runId).toBe('string');

    // No CS task yet (requires approval).
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'fu_org_eg' } })).toBe(0);

    const run = await c.prisma.growthProviderFollowUpRun.findUnique({ where: { id: reg.runId } });
    expect(run?.metadata).toEqual(
      expect.objectContaining({
        mode: 'execution',
        provenance: expect.objectContaining({ basis: 'AUTHORITATIVE_SOR' }),
      }),
    );
  });

  it('unauthorized target (SA org with EG-only principal) is denied; omitted market never broadens', async () => {
    // Same pattern as Provider 360: bare business_super_admin is EG-scoped under CONTROL_CENTER_MARKETS.
    const egOnly = await auth('fu_eg', ['business_super_admin']);
    const egSeat = await auth('fu_eg_seat', ['business_super_admin'], [bizEg()]);
    // Ensure a rule exists so failure is authz, not empty rules.
    await c.http()
      .post(`${B}/rules`)
      .set(await auth('fu_owner2', ['platform_owner']))
      .send({
        key: 'r11-authz-reg',
        triggerKind: 'REGISTRATION_INCOMPLETE',
        title: 'Authz check',
        enabled: true,
        requiresApproval: true,
      })
      .expect(201);

    const denied = await c.http().post(`${B}/evaluate`).set(egOnly).send({
      targetRef: 'fu_org_sa',
      // Omit market filter — must still fail closed for SA when principal is EG-only.
      facts: { registrationComplete: false },
    });
    expect(denied.status).toBe(404);
    expect(denied.body.code).toBe('TARGET_NOT_FOUND');

    const simDenied = await c.http().post(`${B}/simulate`).set(egOnly).send({
      targetRef: 'fu_org_sa',
      facts: { registrationComplete: false },
    });
    expect(simDenied.status).toBe(404);
    expect(simDenied.body.code).toBe('TARGET_NOT_FOUND');

    // Assignment-preserving seat: EG-only countries cannot evaluate SA even with forged facts.
    const seatDenied = await c.http().post(`${B}/evaluate`).set(egSeat).send({
      targetRef: 'fu_org_sa',
      facts: { registrationComplete: false },
    });
    expect([404, 403]).toContain(seatDenied.status);
    expect([
      'TARGET_NOT_FOUND',
      'FORBIDDEN_ASSIGNMENT_CLAIM',
      'FORBIDDEN_ROLE',
      'FORBIDDEN',
      'FORBIDDEN_WORKSPACE',
    ]).toContain(seatDenied.body.code);
  });

  it('evaluate mode=simulation via evaluate endpoint also never creates tasks', async () => {
    const h = await auth('fu_mode', ['platform_owner']);
    await c.http().post(`${B}/rules`).set(h).send({
      key: 'r11-mode-sim',
      triggerKind: 'REGISTRATION_INCOMPLETE',
      title: 'Mode sim',
      enabled: true,
      requiresApproval: false,
    }).expect(201);
    const before = await c.prisma.growthProviderFollowUpRun.count();
    const r = await c.http().post(`${B}/evaluate`).set(h).send({
      targetRef: 'fu_org_eg',
      mode: 'simulation',
      facts: { registrationComplete: false },
    });
    expect(r.status).toBe(201);
    expect(r.body.mode).toBe('simulation');
    expect(r.body.durableSideEffects).toBe(false);
    expect(await c.prisma.growthProviderFollowUpRun.count()).toBe(before);
  });
});
