import { createCtx, TestCtx } from '../test/harness';

/**
 * R11-14..17 Commercial Management lifecycle — negative HTTP + fail-closed residuals.
 * Flag OFF by default; marketplace seats denied; Radiology create UNAVAILABLE;
 * Dental host unset ⇒ NO_ACTIVE_PRICE; client amounts ignored on checkout quote.
 */
const COM = '/api/v1/admin/internal/control-center/commercial-management';
const COM_ENV = 'CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED';

describe('R11-14..17 Commercial lifecycle (HTTP)', () => {
  let c: TestCtx;
  const prev = {
    com: process.env[COM_ENV],
    markets: process.env.CONTROL_CENTER_MARKETS,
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
    for (const [k, v] of [[COM_ENV, prev.com], ['CONTROL_CENTER_MARKETS', prev.markets]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await c.close();
  });

  beforeEach(async () => {
    await c.reset();
    process.env[COM_ENV] = 'true';
    c.kiorly.plansAdmin = {
      markets: [{ id: 'mk_EG', code: 'EG', defaultCurrency: 'EGP' }],
      plans: [{ id: 'pl_lite', key: 'LITE', nameEn: 'Lite', nameAr: 'لايت', isPublic: true, sortOrder: 10, entitlements: [{ key: 'max_clinicians', value: 2 }], prices: [] }],
    };
    c.kiorly.plansPublic = {
      market: { code: 'EG', currency: 'EGP' },
      plans: [{ key: 'LITE', nameEn: 'Lite', nameAr: 'لايت', sortOrder: 10, entitlements: [], prices: [{ interval: 'MONTHLY', unit: 'PER_TENANT', amount: '10.00', currency: 'EGP', includedClinicians: 1, extraClinicianAmount: null }] }],
    };
  });

  it('flag OFF ⇒ FEATURE_DISABLED on lifecycle; marketplace-only seat cannot mutate', async () => {
    delete process.env[COM_ENV];
    const owner = await auth('r11_com_off', ['platform_owner']);
    const off = await c.http().get(`${COM}/lifecycle`).set(owner);
    expect([off.status, off.body.code, off.body.key]).toEqual([403, 'FEATURE_DISABLED', COM_ENV]);

    process.env[COM_ENV] = 'true';
    const mx = await auth('r11_com_mx', ['marketplace_super_admin'], [{
      role: 'marketplace_super_admin', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE',
    }]);
    const denied = await c.http().post(`${COM}/packages/actions`).set(mx).send({ verb: 'hide', product: 'CLINIC', planRef: 'pl_lite', marketCode: 'EG' });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toMatch(/FORBIDDEN_/);
  });

  it('SA-only seat denied on EG packages; Radiology create stays UNAVAILABLE; Dental NO_ACTIVE_PRICE', async () => {
    const sa = await auth('r11_com_sa', ['business_super_admin'], [bizEg({ countries: ['SA'] })]);
    const saHdr = { ...sa, 'X-Kiorly-Market': 'SA' };
    const eg = await c.http().get(`${COM}/packages?market=EG`).set(sa);
    expect(eg.status).toBe(403);

    const biz = await auth('r11_com_eg', ['business_super_admin'], [bizEg()]);
    const pkgs = await c.http().get(`${COM}/packages?market=EG`).set(biz);
    expect(pkgs.status).toBe(200);
    expect(pkgs.body.radiology).toMatchObject({ code: 'UNAVAILABLE', faked: false });
    expect(pkgs.body.dental.priceStatus).toBe('NO_ACTIVE_PRICE');
    expect(JSON.stringify(pkgs.body)).not.toMatch(/"amount":\s*"\d+"/);

    const createRad = await c.http().post(`${COM}/packages/actions`).set(biz).send({
      verb: 'create', product: 'RADIOLOGY', marketCode: 'EG',
    });
    expect(createRad.status).toBe(503);
    expect(createRad.body.code).toMatch(/UNAVAILABLE|DOMAIN_COMMAND_UNAVAILABLE/);
    expect(createRad.body.faked).toBe(false);

    const dental = await c.http().get(`${COM}/dental?market=EG`).set(biz);
    expect(dental.status).toBe(200);
    expect(dental.body.priceStatus).toBe('NO_ACTIVE_PRICE');

    const createClinic = await c.http().post(`${COM}/packages/actions`).set(biz).send({
      verb: 'create', product: 'CLINIC', marketCode: 'EG', key: 'PRO', nameEn: 'Pro synthetic', amount: '1.00',
    });
    expect(createClinic.status).toBe(200);
    expect(createClinic.body.key).toBe('PRO');
    expect(createClinic.body.isPublic).toBe(false);
    expect(createClinic.body.visibility).toBe('DRAFT');
    expect(c.kiorly.plansAdmin.plans.find((p) => p.key === 'PRO')?.prices ?? []).toEqual([]);
    expect(c.kiorly.planWrites.some((w) => w.method === 'POST' && w.path === '/plans' && w.body?.amount === undefined)).toBe(true);

    const publisher = await auth('r11_com_pub', ['pricing_publisher'], [bizEg({ role: 'pricing_publisher' })]);
    const publisherCreate = await c.http().post(`${COM}/packages/actions`).set(publisher).send({
      verb: 'create', product: 'CLINIC', marketCode: 'EG', key: 'CLINIC', nameEn: 'Clinic synthetic',
    });
    expect(publisherCreate.status).toBe(403);

    c.kiorly.plansMode = 'legacy-door';
    const missingDoor = await c.http().post(`${COM}/packages/actions`).set(biz).send({
      verb: 'create', product: 'CLINIC', marketCode: 'EG', key: 'ENTERPRISE', nameEn: 'Enterprise synthetic',
    });
    expect(missingDoor.status).toBe(503);
    expect(missingDoor.body.code).toBe('DOMAIN_COMMAND_UNAVAILABLE');
    expect(missingDoor.body.faked).toBe(false);
    c.kiorly.plansMode = undefined;

    const offerOk = await c.http().post(`${COM}/offers/validate`).set(biz).send({
      kind: 'PERCENT_OFF', value: 1000,
      label: { en: 'Fixture percent', ar: 'نسبة تجريبية' },
      scope: { countries: ['EG'], currencies: ['EGP'], sectors: ['clinic'], channels: [], plans: [], periods: ['monthly'] },
      effectiveFrom: '2027-01-01T00:00:00.000Z', effectiveTo: null,
    });
    expect(offerOk.status).toBe(200);
    expect(offerOk.body.ok).toBe(true);

    const offerBad = await c.http().post(`${COM}/offers/validate`).set(biz).send({ kind: 'PERCENT_OFF', value: 0 });
    expect(offerBad.status).toBe(400);
    void saHdr;
  });

  it('pause Clinic new sales sets isPublic false and does not touch subscription rows; checkout ignores client amount', async () => {
    const biz = await auth('r11_com_pause', ['business_super_admin'], [bizEg()]);
    const paused = await c.http().post(`${COM}/packages/actions`).set(biz).send({
      verb: 'pauseNewSales', product: 'CLINIC', planRef: 'pl_lite', marketCode: 'EG',
    });
    expect(paused.status).toBe(200);
    expect(paused.body.pauseDoesNotInterruptSubscribers).toBe(true);
    expect(paused.body.existingSubscribers).toBe('untouched');
    expect(c.kiorly.plansAdmin.plans[0].isPublic).toBe(false);
    expect(c.kiorly.planWrites.some((w) => w.body?.isPublic === false)).toBe(true);

    const authority = await c.http().get(`${COM}/checkout-authority?market=EG`).set(biz);
    expect(authority.status).toBe(200);
    expect(authority.body.frontendPriceAuthority).toBe(false);
    expect(authority.body.catalogRevision).toMatch(/^[a-f0-9]{16}$/);
    expect(authority.body.modules.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining(['clinic', 'dental', 'radiology', 'nurse']));

    const quote = await c.http().post(`${COM}/checkout-quote`).set(biz).send({
      country: 'EG', currency: 'EGP', product: 'clinic', plan: 'lite', cadence: 'monthly', intent: 'subscription',
      catalogRevision: authority.body.catalogRevision,
      expiresAt: authority.body.expiresAt,
      amount: '1.00',
      amountMinor: 1,
    });
    expect(quote.status).toBe(200);
    expect(quote.body.clientAmountIgnored).toBe(true);
    if (quote.body.ok && quote.body.preview) {
      expect(quote.body.preview.amountMinor).not.toBe(1);
      expect(quote.body.preview.charged).toBe(false);
    }

    const sub = await c.http().post(`${COM}/subscription-transition`).set(biz).send({
      intent: 'trial', product: 'CLINIC', market: 'EG',
    });
    expect(sub.status).toBe(503);
    expect(sub.body.code).toBe('UNAVAILABLE');
    expect(sub.body.faked).toBe(false);
  });

  it('lifecycle matrix is readable; invalid product on packages is 400', async () => {
    const biz = await auth('r11_com_life', ['business_super_admin'], [bizEg()]);
    const life = await c.http().get(`${COM}/lifecycle`).set(biz);
    expect(life.status).toBe(200);
    expect(life.body.competingCatalogue).toBe(false);
    expect(life.body.verticals).toHaveLength(6);
    const bad = await c.http().get(`${COM}/packages?product=WIDGET`).set(biz);
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_PRODUCT');
  });
});
