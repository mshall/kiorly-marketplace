import { createCtx, TestCtx } from './harness';

/**
 * R11-11 — CRM conversion links existing org identity; duplicate investigation
 * does not merge; cross-market deny; acquisition history survives conversion;
 * Provider 360 acquisition tab reads the Growth CRM SoR.
 */
const PAC = '/api/v1/admin/internal/control-center/provider-acquisition/prospects';
const PROV = '/api/v1/admin/internal/control-center/providers';
const PAC_ENV = 'GROWTH_PROVIDER_ACQUISITION_CRM_ENABLED';
const PROV_ENV = 'CONTROL_CENTER_PROVIDER_360_ENABLED';

describe('R11-11 CRM ↔ Provider 360', () => {
  let c: TestCtx;
  const prev = {
    pac: process.env[PAC_ENV],
    prov: process.env[PROV_ENV],
    markets: process.env.CONTROL_CENTER_MARKETS,
  };

  const auth = async (sub: string, roles: string[], assignments?: unknown) => ({
    Authorization: `Bearer ${await c.token({
      sub,
      roles,
      claims: assignments === undefined ? undefined : { kx_role_assignments: assignments },
    })}`,
  });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });
  afterAll(async () => {
    for (const [k, v] of [
      [PAC_ENV, prev.pac],
      [PROV_ENV, prev.prov],
      ['CONTROL_CENTER_MARKETS', prev.markets],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    process.env[PAC_ENV] = 'true';
    process.env[PROV_ENV] = 'true';
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_r11_11_eg',
        kind: 'CLINIC',
        orgRef: 'org_r11_11_eg',
        name: 'R11 Nile Clinic',
        market: 'EG',
        statusTokenHash: 'h',
        status: 'LIVE',
        liveAt: new Date(),
        readiness: { steps: [] },
      },
    });
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_r11_11_sa',
        kind: 'CLINIC',
        orgRef: 'org_r11_11_sa',
        name: 'R11 Riyadh Clinic',
        market: 'SA',
        statusTokenHash: 'h',
        status: 'IN_REVIEW',
        readiness: { steps: [] },
      },
    });
  });

  async function advanceToConverting(owner: Record<string, string>, id: string) {
    const steps: Array<Record<string, unknown>> = [
      { stage: 'QUALIFYING' },
      { stage: 'QUALIFIED' },
      { stage: 'DEMO_SCHEDULED' },
      { stage: 'PROPOSAL' },
      { stage: 'OFFER' },
      { stage: 'CONVERTING' },
    ];
    let rev = 0;
    const created = await c.http().get(`${PAC}/${id}`).set(owner);
    rev = created.body.revision as number;
    for (const step of steps) {
      const r = await c.http().patch(`${PAC}/${id}`).set(owner).send({ ...step, revision: rev });
      expect(r.status).toBe(200);
      rev = r.body.revision as number;
    }
    return rev;
  }

  it('conversion links existing org identity and does not create a duplicate organisation', async () => {
    const owner = await auth('r11_11_owner', ['platform_owner']);
    const beforeConn = await c.prisma.partnerConnection.count();
    const beforeApp = await c.prisma.providerApplication.count();
    const beforeMap = await c.prisma.identityMapping.count();

    const created = await c.http().post(PAC).set(owner).send({
      displayName: 'R11 Convert Clinic',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    expect([200, 201]).toContain(created.status);
    const id = created.body.id as string;
    const rev = await advanceToConverting(owner, id);

    const missing = await c.http().patch(`${PAC}/${id}`).set(owner).send({
      stage: 'CONVERTED',
      linkedOrgRef: 'org_does_not_exist',
      revision: rev,
    });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('LINKED_ORG_NOT_FOUND');

    const converted = await c.http().patch(`${PAC}/${id}`).set(owner).send({
      stage: 'CONVERTED',
      linkedOrgRef: 'org_r11_11_eg',
      revision: rev,
    });
    expect(converted.status).toBe(200);
    expect(converted.body.linkedOrgRef).toBe('org_r11_11_eg');
    expect(converted.body.registrationState).toBe('PENDING_VERIFICATION');
    expect(converted.body.lifecyclePhase).toBe('CONVERSION');

    expect(await c.prisma.partnerConnection.count()).toBe(beforeConn);
    expect(await c.prisma.providerApplication.count()).toBe(beforeApp);
    expect(await c.prisma.identityMapping.count()).toBe(beforeMap);
    expect(await c.prisma.partnerConnection.count({ where: { orgRef: 'org_r11_11_eg' } })).toBe(1);
  });

  it('duplicate investigation returns candidates + reason codes and does not merge', async () => {
    const owner = await auth('r11_11_dup', ['platform_owner']);
    const a = await c.http().post(PAC).set(owner).send({
      displayName: 'Twin Nile Clinic',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    const b = await c.http().post(PAC).set(owner).send({
      displayName: 'Twin Nile Clinic',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'INBOUND',
    });
    expect([200, 201]).toContain(a.status);
    expect([200, 201]).toContain(b.status);
    const before = await c.prisma.growthProviderProspect.count();

    const inv = await c.http().get(`${PAC}/${a.body.id}/duplicates`).set(owner);
    expect(inv.status).toBe(200);
    expect(inv.body.merged).toBe(false);
    expect(inv.body.candidates.length).toBeGreaterThanOrEqual(1);
    expect(inv.body.candidates[0].reasonCodes).toEqual(expect.arrayContaining(['NAME_NORMALIZED_MATCH']));
    expect(await c.prisma.growthProviderProspect.count()).toBe(before);
    const stillA = await c.prisma.growthProviderProspect.findUnique({ where: { id: a.body.id } });
    const stillB = await c.prisma.growthProviderProspect.findUnique({ where: { id: b.body.id } });
    expect(stillA).toBeTruthy();
    expect(stillB).toBeTruthy();
    expect(stillA?.linkedOrgRef).toBeNull();
    expect(stillB?.linkedOrgRef).toBeNull();
  });

  it('cross-market deny: SA seat cannot convert or read EG CRM / 360 CRM timeline', async () => {
    const owner = await auth('r11_11_x_owner', ['platform_owner']);
    const created = await c.http().post(PAC).set(owner).send({
      displayName: 'EG Only Prospect',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    const id = created.body.id as string;
    const sa = await auth('r11_11_sa', ['kiorly_sales'], [
      { role: 'kiorly_sales', productScope: 'business', countries: ['SA'], verticals: ['*'], status: 'ACTIVE' },
    ]);
    const getEg = await c.http().get(`${PAC}/${id}`).set(sa);
    expect(getEg.status).toBe(403);
    const patchEg = await c.http().patch(`${PAC}/${id}`).set(sa).send({ stage: 'QUALIFYING', revision: created.body.revision });
    expect(patchEg.status).toBe(403);

    const profile = await c.http().get(`${PROV}/org_r11_11_eg`).set(sa);
    expect([403, 404]).toContain(profile.status);
  });

  it('history is preserved after conversion through registration and activation', async () => {
    const owner = await auth('r11_11_hist', ['platform_owner']);
    const created = await c.http().post(PAC).set(owner).send({
      displayName: 'History Keep Clinic',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    const id = created.body.id as string;
    let rev = await advanceToConverting(owner, id);
    const converted = await c.http().patch(`${PAC}/${id}`).set(owner).send({
      stage: 'CONVERTED',
      linkedOrgRef: 'org_r11_11_eg',
      revision: rev,
    });
    expect(converted.status).toBe(200);
    rev = converted.body.revision as number;
    for (const stage of ['REGISTERING', 'REGISTERED', 'ONBOARDING', 'ACTIVATED'] as const) {
      const r = await c.http().patch(`${PAC}/${id}`).set(owner).send({ stage, revision: rev });
      expect(r.status).toBe(200);
      rev = r.body.revision as number;
    }
    const got = await c.http().get(`${PAC}/${id}`).set(owner);
    expect(got.status).toBe(200);
    const stages = (got.body.history as Array<{ to: string }>).map((h) => h.to);
    expect(stages).toEqual(expect.arrayContaining(['PROSPECT', 'QUALIFYING', 'DEMO_SCHEDULED', 'PROPOSAL', 'CONVERTED', 'ACTIVATED']));
    expect(got.body.stage).toBe('ACTIVATED');
    expect(got.body.lifecyclePhase).toBe('ACTIVATION');
  });

  it('Provider 360 acquisition tab shows CRM timeline when linked; unlinked and CRM-off stay explicit', async () => {
    const owner = await auth('r11_11_360', ['platform_owner']);
    const unlinked = await c.http().get(`${PROV}/org_r11_11_eg`).set(owner);
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.acquisition.crm.linkStatus).toBe('UNLINKED');
    expect(unlinked.body.acquisition.crm.timeline).toEqual([]);
    expect(unlinked.body.acquisition.crm.availability).toBe('AVAILABLE');

    const created = await c.http().post(PAC).set(owner).send({
      displayName: 'Linked 360 Clinic',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    const id = created.body.id as string;
    let rev = await advanceToConverting(owner, id);
    const converted = await c.http().patch(`${PAC}/${id}`).set(owner).send({
      stage: 'CONVERTED',
      linkedOrgRef: 'org_r11_11_eg',
      revision: rev,
    });
    expect(converted.status).toBe(200);

    const linked = await c.http().get(`${PROV}/org_r11_11_eg`).set(owner);
    expect(linked.status).toBe(200);
    expect(linked.body.acquisition.crm.linkStatus).toBe('LINKED');
    expect(linked.body.acquisition.crm.prospect.id).toBe(id);
    expect(linked.body.acquisition.crm.timeline.length).toBeGreaterThan(1);
    expect(linked.body.acquisition.crm.actions).toEqual(expect.arrayContaining(['REGISTERING']));
    expect(linked.body.acquisition.crm.navigation.commercial.opsPath).toBe('/control-center/commercial-management');
    expect(linked.body.acquisition.crm.navigation.onboarding.opsPath).toBe('/partner-onboarding');

    delete process.env[PAC_ENV];
    const off = await c.http().get(`${PROV}/org_r11_11_eg`).set(owner);
    expect(off.status).toBe(200);
    expect(off.body.acquisition.crm.availability).toBe('CRM_DISABLED');
    expect(off.body.acquisition.crm.linkStatus).toBe('UNAVAILABLE');
    expect(off.body.acquisition.crm.timeline).toEqual([]);
  });
});
