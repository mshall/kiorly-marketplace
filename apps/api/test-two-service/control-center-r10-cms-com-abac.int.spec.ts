import { createCtx, TestCtx } from '../test/harness';

/**
 * R10-03 CMS resource ABAC + R10-04 Commercial resource ABAC — negative HTTP.
 *
 * Proves: Egypt editor cannot read/modify SA content; omitted filters never broaden;
 * invalid commercial product rejects; default EG does not authorize SA-only seats;
 * Cognito / flags unchanged (CMS publish still OFF unless suite enables it).
 */
const CMS = '/api/v1/admin/internal/control-center/cms';
const COM = '/api/v1/admin/internal/control-center/commercial-management';
const CMS_ENV = 'CONTROL_CENTER_CMS_PUBLISH_ENABLED';
const COM_ENV = 'CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED';

describe('R10-03/R10-04 CMS + Commercial resource ABAC (negative HTTP)', () => {
  let c: TestCtx;
  const prev = {
    cms: process.env[CMS_ENV],
    com: process.env[COM_ENV],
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

  const mxEg = (over: Record<string, unknown> = {}) => ({
    role: 'marketing',
    productScope: 'marketplace',
    countries: ['EG'],
    verticals: ['*'],
    status: 'ACTIVE',
    ...over,
  });

  // Must use a Business-scoped role: ops_admin is marketplace-bound, so productScope:'business'
  // is refused as PRODUCT_BROADENS_ROLE → FORBIDDEN_ASSIGNMENT_CLAIM (403) before INVALID_PRODUCT.
  const bizSa = (over: Record<string, unknown> = {}) => ({
    role: 'business_super_admin',
    productScope: 'business',
    countries: ['SA'],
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
      [COM_ENV, prev.com],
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
    process.env[CMS_ENV] = 'true';
    // R10-25 / #278: COM defaults OFF — enable explicitly for ABAC tests only.
    process.env[COM_ENV] = 'true';
    delete process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED;
  });

  it('R10-03: Egypt marketplace editor cannot list/get/edit SA content; ops-summary omits SA', async () => {
    const owner = await auth('r10_cms_owner', ['platform_owner']);
    const egEditor = await auth('r10_cms_eg', ['marketing'], [mxEg()]);

    const saDoc = await c.http().post(`${CMS}/documents`).set(owner).send({
      type: 'MARKETPLACE_PAGE',
      slug: 'sa-home',
      surface: 'marketplace',
      market: 'SA',
      reason: 'seed SA page',
      payload: { locales: { en: { title: 'SA home', bodyHtml: '<p>sa</p>' } } },
    });
    expect(saDoc.status).toBe(201);
    const saId = saDoc.body.document.id as string;

    const egDoc = await c.http().post(`${CMS}/documents`).set(owner).send({
      type: 'MARKETPLACE_PAGE',
      slug: 'eg-home',
      surface: 'marketplace',
      market: 'EG',
      reason: 'seed EG page',
      payload: { locales: { en: { title: 'EG home', bodyHtml: '<p>eg</p>' } } },
    });
    expect(egDoc.status).toBe(201);
    const egId = egDoc.body.document.id as string;

    const list = await c.http().get(`${CMS}/documents`).set(egEditor);
    expect(list.status).toBe(200);
    const ids = (list.body.items as Array<{ id: string; market: string }>).map((d) => d.id);
    expect(ids).toContain(egId);
    expect(ids).not.toContain(saId);
    expect(list.body.markets).toEqual(['EG']);

    // Omitted market filter must not broaden to SA.
    const summary = await c.http().get(`${CMS}/ops-summary`).set(egEditor);
    expect(summary.status).toBe(200);
    expect(summary.body.markets).toEqual(['EG']);
    expect(summary.body.byMarket?.SA ?? 0).toBe(0);

    const getSa = await c.http().get(`${CMS}/documents/${saId}`).set(egEditor);
    expect(getSa.status).toBe(403);
    expect(getSa.body.code).toMatch(/FORBIDDEN_/);

    const patchSa = await c.http().patch(`${CMS}/documents/${saId}`).set(egEditor).send({
      reason: 'cross border',
      payload: { locales: { en: { title: 'Hijack', bodyHtml: '<p>no</p>' } } },
    });
    expect(patchSa.status).toBe(403);
    expect(patchSa.body.code).toMatch(/FORBIDDEN_/);

    // Explicit SA filter fails closed to empty (never unrestricted).
    const listSa = await c.http().get(`${CMS}/documents?market=SA`).set(egEditor);
    expect(listSa.status).toBe(200);
    expect(listSa.body.items).toEqual([]);
  });

  it('R10-03/R10-25: CMS + COM flags remain OFF by default when env absent', async () => {
    delete process.env[CMS_ENV];
    delete process.env[COM_ENV];
    const cms = await c.http().get(`${CMS}/catalogue`).set(await auth('r10_cms_off', ['platform_owner']));
    expect([cms.status, cms.body.code, cms.body.key]).toEqual([403, 'FEATURE_DISABLED', CMS_ENV]);
    const com = await c.http().get(`${COM}/catalogue`).set(await auth('r10_com_off', ['platform_owner']));
    expect([com.status, com.body.code, com.body.key]).toEqual([403, 'FEATURE_DISABLED', COM_ENV]);
  });

  it('R10-04: invalid product filter ⇒ 400; SA-only seat denied on default EG dental', async () => {
    const saOps = await auth('r10_com_sa', ['business_super_admin'], [bizSa()]);
    // JWT country ABAC evaluates missing header as EG; SA-only seats must send SA to reach the handler
    // so product validation (400 INVALID_PRODUCT) runs before resource ABAC — not FORBIDDEN_COUNTRY.
    const saHdr = { ...saOps, 'X-Kiorly-Market': 'SA' };

    const bad = await c.http().get(`${COM}/change-history?product=WIDGET`).set(saHdr);
    expect({ status: bad.status, code: bad.body?.code }).toEqual({ status: 400, code: 'INVALID_PRODUCT' });

    const radiology = await c.http().get(`${COM}/change-history?product=RADIOLOGY`).set(saHdr);
    // Authorized product filter (may be empty history) — not 400, not unrestricted widen.
    expect(radiology.status).toBe(200);
    expect(Array.isArray(radiology.body)).toBe(true);

    // No market header ⇒ JWT defaults to EG ⇒ SA-only seat denied before/at resource ABAC.
    const dentalEg = await c.http().get(`${COM}/dental`).set(saOps);
    expect(dentalEg.status).toBe(403);
    expect(dentalEg.body.code).toMatch(/FORBIDDEN_/);

    const dentalSa = await c.http().get(`${COM}/dental?market=SA`).set(saHdr);
    expect(dentalSa.status).toBe(200);
    expect(dentalSa.body.priceStatus).toBe('NO_ACTIVE_PRICE');
    expect(dentalSa.body.marketCode).toBe('SA');

    const cat = await c.http().get(`${COM}/catalogue`).set(saHdr);
    expect(cat.status).toBe(200);
    expect(cat.body.historyProducts).toEqual(expect.arrayContaining(['RADIOLOGY', 'NURSE', 'DENTAL']));
    expect(cat.body.allowedMarkets).toEqual(['SA']);
  });

  it('R10-04: marketplace-only structured seat cannot propose commercial drafts', async () => {
    const mx = await auth('r10_com_mx', ['marketplace_super_admin'], [
      mxEg({ role: 'marketplace_super_admin', productScope: 'marketplace' }),
    ]);
    // marketplace_super_admin is not in COM_WRITE_ROLES — 403 at @Roles or service.
    const r = await c.http().post(`${COM}/proposals`).set(mx).send({
      product: 'CLINIC',
      marketCode: 'EG',
      planRef: 'plan_x',
      interval: 'MONTHLY',
      unit: 'PER_TENANT',
      currency: 'EGP',
      amount: '100.00',
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toMatch(/FORBIDDEN_/);
  });
});
