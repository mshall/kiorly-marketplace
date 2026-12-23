import { createCtx, TestCtx } from '../test/harness';

/**
 * FINAL-GAP-03 residual — negative HTTP for assignment-preserving ABAC call sites.
 *
 * Structured / claim seats stay product-bound even when LEGACY_BROAD role workspace
 * reach would otherwise open the other console. Legacy-absent tokens keep today's
 * product-unbound compatibility (do not flip CONTROL_CENTER_LEGACY_BROAD_WORKSPACE).
 */
const PROVIDERS = '/api/v1/admin/providers';
const BOOKINGS = '/api/v1/admin/bookings';
const LIQUIDITY = '/api/v1/admin/liquidity';
const PARTNERS = '/api/v1/admin/onboarding/partners';
const SEARCH = '/api/v1/admin/internal/control-center/admin-search';

describe('FINAL-GAP-03 residual: negative HTTP product isolation on ABAC call sites', () => {
  let c: TestCtx;
  const prevMarkets = process.env.CONTROL_CENTER_MARKETS;
  const prevLegacy = process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;

  const auth = async (sub: string, roles: string[], assignments?: unknown) => ({
    Authorization: `Bearer ${await c.token({
      sub,
      roles,
      claims: assignments === undefined ? undefined : { kx_role_assignments: assignments },
    })}`,
  });

  const seat = (over: Record<string, unknown> = {}) => ({
    role: 'ops_admin',
    productScope: 'marketplace',
    countries: ['EG'],
    verticals: ['*'],
    status: 'ACTIVE',
    ...over,
  });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    // Shared env must stay unflipped; delete so product default (legacy ON) applies for positive legacy control.
    delete process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
    c = await createCtx();
  });

  afterAll(async () => {
    if (prevMarkets === undefined) delete process.env.CONTROL_CENTER_MARKETS;
    else process.env.CONTROL_CENTER_MARKETS = prevMarkets;
    if (prevLegacy === undefined) delete process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE;
    else process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE = prevLegacy;
    await c.close();
  });

  beforeEach(async () => {
    await c.reset();
    await c.prisma.provider.create({
      data: {
        id: 'lst_gap03_eg',
        market: 'EG',
        tenantId: 'tn_gap03',
        clinicId: 'cl_gap03',
        clinicianId: 'dr_gap03',
        status: 'LIVE',
        sourceVersion: '1',
        raw: {},
        subSpecialties: [],
        languages: [],
        searchText: 'gap03 provider',
      } as never,
    });
    const starts = new Date(Date.now() + 86_400_000);
    await c.prisma.bookingIntent.create({
      data: {
        id: 'kx_bk_gap03',
        sub: 'sub_gap03',
        providerId: 'lst_gap03_eg',
        clinicId: 'cl_gap03',
        clinicianId: 'dr_gap03',
        typeId: 'typ_gap03',
        startsAt: starts,
        endsAt: new Date(starts.getTime() + 1_800_000),
        status: 'CONFIRMED',
        channel: 'MARKETPLACE',
        currency: 'EGP',
        feeMinor: 0,
        depositStatus: 'NONE',
        depositAmountMinor: 0,
      } as never,
    });
    await c.prisma.partnerConnection.create({
      data: {
        id: 'pc_gap03_nile',
        kind: 'CLINIC',
        orgRef: 'org_gap03',
        name: 'Gap03 Nile Clinic',
        market: 'EG',
        statusTokenHash: 'h'.repeat(64),
        status: 'LIVE',
      },
    });
    await c.prisma.lead.create({
      data: {
        id: 'ld_gap03',
        ref: 'KL-GAP03AA',
        status: 'NEW',
        mode: 'STANDALONE',
        intent: 'JOIN',
        providerType: 'CLINIC',
        legalName: 'Gap03 Lead Clinic LLC',
        contactNameEnc: 'enc',
        phoneEnc: 'enc',
        phoneHash: 'hash_gap03',
        market: 'EG',
        country: 'EG',
        specialties: [],
        modules: [],
        consentTextVersion: 'v1',
        consentAt: new Date(),
        idempotencyKey: 'idem_gap03',
        payloadHash: 'payload_gap03',
      } as never,
    });
  });

  it('marketplace structured ops_admin seat cannot list business providers (LEGACY_BROAD role reach alone)', async () => {
    const mx = await auth('cc_gap03_mx_prov', ['ops_admin'], [seat()]);
    const denied = await c.http().get(PROVIDERS).set(mx);
    expect(denied.status).toBe(200);
    expect((denied.body.items as Array<{ id: string }>).map((p) => p.id).filter((id) => id.startsWith('lst_gap03_'))).toEqual([]);

    // Legacy-absent ops_admin keeps product-unbound EG providers (governed compatibility).
    const legacy = await auth('cc_gap03_legacy_prov', ['ops_admin']);
    const ok = await c.http().get(PROVIDERS).set(legacy);
    expect(ok.status).toBe(200);
    expect((ok.body.items as Array<{ id: string }>).map((p) => p.id)).toContain('lst_gap03_eg');
  });

  it('business structured ops_admin seat cannot list marketplace bookings or liquidity aggregates', async () => {
    const bz = await auth('cc_gap03_bz_bk', ['ops_admin'], [
      seat({ productScope: 'business' }),
    ]);
    const bookings = await c.http().get(BOOKINGS).set(bz);
    // Deny = empty 200 from tuple gate, or an earlier scope/workspace 403 — never marketplace rows.
    if (bookings.status === 200) {
      expect(bookings.body).toEqual([]);
    } else {
      expect(bookings.status).toBe(403);
      expect(bookings.body.code).toMatch(/FORBIDDEN_/);
    }

    const liq = await c.http().get(LIQUIDITY).set(bz);
    if (liq.status === 200) {
      expect(liq.body.listedDoctors).toBe(0);
      expect(liq.body.liveDoctors).toBe(0);
    } else {
      expect(liq.status).toBe(403);
      expect(liq.body.code).toMatch(/FORBIDDEN_/);
    }

    // Same seat on marketplace product still reaches the booking via provider market.
    const mx = await auth('cc_gap03_mx_bk', ['ops_admin'], [seat()]);
    const ok = await c.http().get(BOOKINGS).set(mx);
    expect(ok.status).toBe(200);
    expect((ok.body as Array<{ id: string }>).map((b) => b.id)).toContain('kx_bk_gap03');
  });

  it('marketplace structured ops_admin seat cannot list or open partner connections', async () => {
    const mx = await auth('cc_gap03_mx_pc', ['ops_admin'], [seat()]);
    const list = await c.http().get(PARTNERS).set(mx);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ id: string }>).map((r) => r.id).filter((id) => id.startsWith('pc_gap03_'))).toEqual([]);

    const one = await c.http().get(`${PARTNERS}/pc_gap03_nile`).set(mx);
    expect([one.status, one.body.code]).toEqual([404, 'PARTNER_CONNECTION_NOT_FOUND']);

    const legacy = await auth('cc_gap03_legacy_pc', ['ops_admin']);
    const ok = await c.http().get(PARTNERS).set(legacy);
    expect(ok.status).toBe(200);
    expect((ok.body as Array<{ id: string }>).map((r) => r.id)).toContain('pc_gap03_nile');
  });

  it('marketplace structured ops_admin seat yields empty partners/leads admin-search (family tuple gate)', async () => {
    const idsOf = (body: { results?: Array<{ id: string }> }) => (body.results ?? []).map((r) => r.id);
    const mx = await auth('cc_gap03_mx_search', ['ops_admin'], [seat()]);
    const partners = await c.http().get(`${SEARCH}?q=Gap03&category=partners`).set(mx);
    expect(partners.status).toBe(200);
    expect(idsOf(partners.body)).not.toContain('pc_gap03_nile');

    const leads = await c.http().get(`${SEARCH}?q=Gap03&category=leads`).set(mx);
    expect(leads.status).toBe(200);
    expect(idsOf(leads.body)).not.toContain('ld_gap03');

    // Legacy-absent still finds the partner via search.
    const legacy = await auth('cc_gap03_legacy_search', ['ops_admin']);
    const legacyPartners = await c.http().get(`${SEARCH}?q=Gap03&category=partners`).set(legacy);
    expect(legacyPartners.status).toBe(200);
    expect(idsOf(legacyPartners.body)).toContain('pc_gap03_nile');
  });

  it('does not flip CONTROL_CENTER_LEGACY_BROAD_WORKSPACE for this suite', () => {
    expect(process.env.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE).toBeUndefined();
  });
});
