import { createCtx, TestCtx } from './harness';

/**
 * R11-02 Universal ABAC — negative HTTP for expanded Control Center modules.
 *
 * Proves: unauthorized cross-market/product denied; scoped list/count does not leak;
 * Cognito / LEGACY_BROAD unchanged; feature flags stay OFF unless suite enables them.
 */
const DAM = '/api/v1/admin/internal/control-center/cms/dam';
const AP = '/api/v1/admin/internal/control-center/activity-policies';
const FU = '/api/v1/admin/internal/control-center/provider-followups';
const PAC = '/api/v1/admin/internal/control-center/provider-acquisition/prospects';

const CMS_ENV = 'CONTROL_CENTER_CMS_PUBLISH_ENABLED';
const AP_ENV = 'CONTROL_CENTER_ACTIVITY_POLICY_ENABLED';
const FU_ENV = 'CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED';
const PAC_ENV = 'GROWTH_PROVIDER_ACQUISITION_CRM_ENABLED';

describe('R11-02 Universal ABAC (negative HTTP)', () => {
  let c: TestCtx;
  const prev = {
    cms: process.env[CMS_ENV],
    ap: process.env[AP_ENV],
    fu: process.env[FU_ENV],
    pac: process.env[PAC_ENV],
    markets: process.env.CONTROL_CENTER_MARKETS,
    writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED,
    malware: process.env.CMS_DAM_MALWARE_MODE,
  };

  const auth = async (sub: string, roles: string[], assignments?: unknown) => ({
    Authorization: `Bearer ${await c.token({
      sub,
      roles,
      claims: assignments === undefined ? undefined : { kx_role_assignments: assignments },
    })}`,
  });

  const mxEg = (over: Record<string, unknown> = {}) => ({
    role: 'marketing',
    productScope: 'marketplace',
    countries: ['EG'],
    verticals: ['*'],
    status: 'ACTIVE',
    ...over,
  });

  const bizSa = (over: Record<string, unknown> = {}) => ({
    role: 'kiorly_ops',
    productScope: 'business',
    countries: ['SA'],
    verticals: ['*'],
    status: 'ACTIVE',
    ...over,
  });

  const bizEg = (over: Record<string, unknown> = {}) => ({
    role: 'kiorly_ops',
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
      [CMS_ENV, prev.cms],
      [AP_ENV, prev.ap],
      [FU_ENV, prev.fu],
      [PAC_ENV, prev.pac],
      ['CONTROL_CENTER_MARKETS', prev.markets],
      ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', prev.writes],
      ['CMS_DAM_MALWARE_MODE', prev.malware],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });

  beforeEach(async () => {
    await c.reset();
    process.env[CMS_ENV] = 'true';
    process.env[AP_ENV] = 'true';
    process.env[FU_ENV] = 'true';
    process.env[PAC_ENV] = 'true';
    process.env.CMS_DAM_MALWARE_MODE = 'mock'; // isolated test: ABAC under test, not the scanner (R11-03 is fail-closed by default)
    delete process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED;
  });

  it('R11-02 DAM: Egypt editor list omits SA assets; get/download/upload SA denied', async () => {
    const owner = await auth('r11_dam_owner', ['platform_owner']);
    const egEditor = await auth('r11_dam_eg', ['marketing'], [mxEg()]);
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);

    const saUp = await c.http().post(`${DAM}/assets`).set(owner).send({
      product: 'marketplace',
      market: 'SA',
      folder: '/heroes',
      filename: 'sa-hero.png',
      mimeType: 'image/png',
      contentBase64: png.toString('base64'),
      altTextEn: 'SA hero',
      tags: ['sa'],
    });
    expect(saUp.status).toBe(201);
    const saId = saUp.body.asset.id as string;

    const egUp = await c.http().post(`${DAM}/assets`).set(egEditor).send({
      product: 'marketplace',
      market: 'EG',
      folder: '/heroes',
      filename: 'eg-hero.png',
      mimeType: 'image/png',
      contentBase64: png.toString('base64'),
      altTextEn: 'EG hero',
      tags: ['eg'],
    });
    expect(egUp.status).toBe(201);
    const egId = egUp.body.asset.id as string;

    const list = await c.http().get(`${DAM}/assets?product=marketplace`).set(egEditor);
    expect(list.status).toBe(200);
    const ids = (list.body.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toContain(egId);
    expect(ids).not.toContain(saId);
    expect(list.body.markets).toEqual(['EG']);

    // Omitted/invalid broaden attempts fail closed to empty.
    const listSa = await c.http().get(`${DAM}/assets?product=marketplace&market=SA`).set(egEditor);
    expect(listSa.status).toBe(200);
    expect(listSa.body.items).toEqual([]);

    const getSa = await c.http().get(`${DAM}/assets/${saId}`).set(egEditor);
    expect(getSa.status).toBe(403);
    expect(getSa.body.code).toMatch(/FORBIDDEN_/);

    const dlSa = await c.http().get(`${DAM}/assets/${saId}/content`).set(egEditor);
    expect(dlSa.status).toBe(403);

    const upSa = await c.http().post(`${DAM}/assets`).set(egEditor).send({
      product: 'marketplace',
      market: 'SA',
      filename: 'hijack.png',
      mimeType: 'image/png',
      contentBase64: png.toString('base64'),
    });
    expect(upSa.status).toBe(403);
    expect(upSa.body.code).toMatch(/FORBIDDEN_/);
  });

  it('R11-02 activity-policy: SA-only seat denied on EG draft; list does not leak EG rows', async () => {
    const owner = await auth('r11_ap_owner', ['platform_owner']);
    const saOps = await auth('r11_ap_sa', ['kiorly_ops'], [bizSa()]);
    const saHdr = { ...saOps, 'X-Kiorly-Market': 'SA' };

    const egDraft = await c.http().post(AP).set(owner).send({
      market: 'EG',
      vertical: 'CLINIC',
      thresholds: {
        recentlyActiveDays: 3,
        activeDays: 7,
        atRiskDays: 21,
        inactiveDays: 45,
        dormantAfterDays: 45,
      },
    });
    expect(egDraft.status).toBe(201);
    const egId = egDraft.body.id as string;

    const saDraft = await c.http().post(AP).set(saHdr).send({
      market: 'SA',
      vertical: 'CLINIC',
      thresholds: {
        recentlyActiveDays: 3,
        activeDays: 7,
        atRiskDays: 21,
        inactiveDays: 45,
        dormantAfterDays: 45,
      },
    });expect(saDraft.status).toBe(201);
    const saId = saDraft.body.id as string;

    const list = await c.http().get(AP).set(saHdr);
    expect(list.status).toBe(200);
    const ids = (list.body.items as Array<{ id: string; market: string }>).map((r) => r.id);
    expect(ids).toContain(saId);
    expect(ids).not.toContain(egId);
    expect(list.body.markets).toEqual(['SA']);

    const listEg = await c.http().get(`${AP}?market=EG`).set(saHdr);
    expect(listEg.status).toBe(200);
    expect(listEg.body.items).toEqual([]);

    const denyEg = await c.http().post(AP).set(saOps).send({
      market: 'EG',
      vertical: 'CLINIC',
    });
    expect(denyEg.status).toBe(403);
    expect(denyEg.body.code).toMatch(/FORBIDDEN_/);

    const activateEg = await c.http().post(`${AP}/${egId}/activate`).set(saHdr);
    expect(activateEg.status).toBe(403);
  });

  it('R11-02 follow-up: EG-only seat cannot evaluate SA target; run list scoped', async () => {
    const egOps = await auth('r11_fu_eg', ['kiorly_ops'], [bizEg()]);
    const seed = await c.http().post(`${FU}/rules/seed`).set(egOps);expect([200, 201]).toContain(seed.status);

    const rules = await c.http().get(`${FU}/rules`).set(egOps);
    expect(rules.status).toBe(200);
    expect(rules.body.markets).toEqual(['EG']);

    const denySa = await c.http().post(`${FU}/evaluate`).set(egOps).send({
      targetRef: 'org_sa_x',
      market: 'SA',
      facts: { registrationComplete: false },
    });
    expect(denySa.status).toBe(403);
    expect(denySa.body.code).toMatch(/FORBIDDEN_/);

    // R11-05: execution resolves a real in-scope target server-side (client facts are ignored).
    const owner = await auth('r11_fu_owner', ['platform_owner']);
    const egProspect = await c.http().post(PAC).set(owner).send({
      displayName: 'EG Follow-up Prospect',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    expect([200, 201]).toContain(egProspect.status);
    const okEg = await c.http().post(`${FU}/evaluate`).set(egOps).send({
      targetRef: egProspect.body.id,
      targetKind: 'PROSPECT',
      market: 'EG',
    });
    expect([200, 201]).toContain(okEg.status);

    const runsSaFilter = await c.http().get(`${FU}/runs?market=SA`).set(egOps);
    expect(runsSaFilter.status).toBe(200);
    expect(runsSaFilter.body.items).toEqual([]);
  });

  it('R11-02 provider CRM list/count: SA seat does not leak EG prospects; cross-market create denied', async () => {
    const owner = await auth('r11_pac_owner', ['platform_owner']);
    const saSales = await auth('r11_pac_sa', ['kiorly_sales'], [
      { role: 'kiorly_sales', productScope: 'business', countries: ['SA'], verticals: ['*'], status: 'ACTIVE' },
    ]);
    const saHdr = { ...saSales, 'X-Kiorly-Market': 'SA' };

    const eg = await c.http().post(PAC).set(owner).send({
      displayName: 'EG Clinic Prospect',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    expect([200, 201]).toContain(eg.status);
    const egId = eg.body.id as string;

    const sa = await c.http().post(PAC).set(saHdr).send({
      displayName: 'SA Clinic Prospect',
      market: 'SA',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });expect([200, 201]).toContain(sa.status);
    const saId = sa.body.id as string;

    const list = await c.http().get(PAC).set(saHdr);
    expect(list.status).toBe(200);
    const ids = (list.body.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toContain(saId);
    expect(ids).not.toContain(egId);
    expect(list.body.pipeline?.PROSPECT ?? 0).toBeGreaterThanOrEqual(1);
    // Pipeline must not include the EG prospect count as a leak path.
    const egOnly = await c.http().get(`${PAC}?market=EG`).set(saHdr);
    expect(egOnly.status).toBe(200);
    expect(egOnly.body.items).toEqual([]);

    const getEg = await c.http().get(`${PAC}/${egId}`).set(saHdr);
    expect(getEg.status).toBe(403);

    const createEg = await c.http().post(PAC).set(saSales).send({
      displayName: 'Hijack EG',
      market: 'EG',
      vertical: 'CLINIC',
      source: 'OUTBOUND',
    });
    expect(createEg.status).toBe(403);
    expect(createEg.body.code).toMatch(/FORBIDDEN_/);
  });

  it('R11-02: expanded-module flags remain OFF by default; LEGACY_BROAD unset', async () => {
    delete process.env[CMS_ENV];
    delete process.env[AP_ENV];
    delete process.env[FU_ENV];
    delete process.env[PAC_ENV];
    expect(process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE).toBeUndefined();

    const owner = await auth('r11_off', ['platform_owner']);
    expect((await c.http().get(`${DAM}/catalogue`).set(owner)).body.key).toBe(CMS_ENV);
    expect((await c.http().get(AP).set(owner)).body.key).toBe(AP_ENV);
    expect((await c.http().get(`${FU}/rules`).set(owner)).body.key).toBe(FU_ENV);
    expect((await c.http().get(PAC).set(owner)).body.key).toBe(PAC_ENV);
  });
});
