import { createCtx, TestCtx } from './harness';

/**
 * P0 support ticket isolation (13 Dec 2026). Synthetic tickets only. Proves that list / read-through-patch / create / inbox counts
 * are bounded by the caller's role-derived productScope and authorized markets, and that query params and market headers never widen them.
 */
const B = '/api/v1/admin/internal/control-center/support-tickets';

describe('Control Center support tickets: product + country isolation', () => {
  let c: TestCtx;
  const prevMarkets = process.env.CONTROL_CENTER_MARKETS;
  const tok = async (roles: string[], sub?: string) => ({ Authorization: `Bearer ${await c.token({ sub: sub ?? `cc_${roles.join('_')}`, roles })}` });
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });
  afterAll(async () => {
    if (prevMarkets === undefined) delete process.env.CONTROL_CENTER_MARKETS; else process.env.CONTROL_CENTER_MARKETS = prevMarkets;
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    const owner = await tok(['platform_owner'], 'cc_owner');
    for (const [key, productScope, market] of [['mxEG', 'marketplace', 'EG'], ['bzEG', 'business', 'EG'], ['mxSA', 'marketplace', 'SA'], ['bzSA', 'business', 'SA']] as const) {
      const r = await c.http().post(B).set(owner).send({ subject: `Synthetic ${key} ticket`, productScope, market, ref: `ref_${key}` });
      expect([key, r.status]).toEqual([key, 201]);
      expect(r.body).toMatchObject({ productScope, market });
      ids[key] = r.body.id;
    }
    // Pre-scoping row: the column default makes it break-glass only.
    ids.legacy = (await c.prisma.controlCenterSupportTicket.create({ data: { subject: 'Legacy unscoped ticket', createdBy: 'seed', market: 'EG' } })).id;
  });

  const listIds = async (h: { Authorization: string }, qs = '') => {
    const r = await c.http().get(`${B}${qs}`).set(h);
    expect(r.status).toBe(200);
    return (r.body as Array<{ id: string }>).map((t) => t.id).sort();
  };

  it('platform_owner sees every product and authorized country, including legacy rows', async () => {
    expect(await listIds(await tok(['platform_owner'], 'cc_owner'))).toEqual([ids.mxEG, ids.bzEG, ids.mxSA, ids.bzSA, ids.legacy].sort());
  });

  it('business_super_admin lists BUSINESS EG tickets only; marketplace_super_admin never sees BUSINESS rows', async () => {
    expect(await listIds(await tok(['business_super_admin']))).toEqual([ids.bzEG]);
    const mx = await tok(['marketplace_super_admin']);
    const seen = await listIds(mx);
    expect(seen).toEqual([ids.mxEG]);
    expect(seen).not.toContain(ids.bzEG);
    const widen = await c.http().get(`${B}?productScope=business`).set(mx);
    expect([widen.status, widen.body.code]).toEqual([403, 'FORBIDDEN_PRODUCT_SCOPE']);
  });

  it('kiorly_support reaches BUSINESS tickets; legacy support / ops_admin stay on MARKETPLACE', async () => {
    expect(await listIds(await tok(['kiorly_support']))).toEqual([ids.bzEG]);
    expect(await listIds(await tok(['support']))).toEqual([ids.mxEG]);
    expect(await listIds(await tok(['ops_admin']))).toEqual([ids.mxEG]);
  });

  it('cross-product and cross-country mutation answers 404 (existence not leaked) and is audited', async () => {
    const mx = await tok(['marketplace_super_admin'], 'cc_mx');
    for (const id of [ids.bzEG, ids.mxSA, ids.legacy]) {
      const r = await c.http().patch(`${B}/${id}`).set(mx).send({ status: 'RESOLVED' });
      expect([id, r.status, r.body.code]).toEqual([id, 404, 'TICKET_NOT_FOUND']);
    }
    const bz = await tok(['business_super_admin'], 'cc_bz');
    expect((await c.http().patch(`${B}/${ids.mxEG}`).set(bz).send({ status: 'RESOLVED' })).status).toBe(404);
    expect((await c.http().patch(`${B}/${ids.bzEG}`).set(bz).send({ status: 'RESOLVED' })).body.status).toBe('RESOLVED');
    expect((await c.prisma.controlCenterSupportTicket.findUniqueOrThrow({ where: { id: ids.mxEG } })).status).toBe('OPEN');
    expect(await c.prisma.auditLog.count({ where: { actor: 'cc_mx', action: 'internal.support_ticket_denied' } })).toBe(3);
  });

  it('scope fields are immutable and create cannot target another product or country', async () => {
    const bz = await tok(['business_super_admin']);
    expect((await c.http().patch(`${B}/${ids.bzEG}`).set(bz).send({ productScope: 'marketplace' })).body.code).toBe('SCOPE_IMMUTABLE');
    expect((await c.http().post(B).set(bz).send({ subject: 'Wrong product', productScope: 'marketplace' })).body.code).toBe('FORBIDDEN_PRODUCT_SCOPE');
    expect((await c.http().post(B).set(bz).send({ subject: 'Wrong country', market: 'SA' })).body.code).toBe('FORBIDDEN_COUNTRY');
    const ok = await c.http().post(B).set(bz).send({ subject: 'Business default scope' });
    expect([ok.status, ok.body.productScope, ok.body.market]).toEqual([201, 'business', 'EG']);
  });

  it('a market header cannot widen country scope', async () => {
    const h = { ...(await tok(['support'])), 'X-Kiorex-Market': 'SA' };
    const r = await c.http().get(B).set(h);
    expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN_COUNTRY']);
  });

  it('assignment is limited to principals whose DB roles cover the ticket scope', async () => {
    await c.prisma.opsStaffContact.create({ data: { sub: 'cc_mx_agent', roles: ['support'] } });
    await c.prisma.opsStaffContact.create({ data: { sub: 'cc_bz_agent', roles: ['kiorly_support'] } });
    const owner = await tok(['platform_owner'], 'cc_owner');
    expect((await c.http().patch(`${B}/${ids.bzEG}`).set(owner).send({ assigneeSub: 'cc_mx_agent' })).body.code).toBe('ASSIGNEE_OUT_OF_SCOPE');
    expect((await c.http().patch(`${B}/${ids.bzEG}`).set(owner).send({ assigneeSub: 'cc_unknown' })).body.code).toBe('ASSIGNEE_OUT_OF_SCOPE');
    expect((await c.http().patch(`${B}/${ids.bzEG}`).set(owner).send({ assigneeSub: 'cc_bz_agent' })).body.assigneeSub).toBe('cc_bz_agent');
  });

  it('approvals inbox counts only in-scope open tickets', async () => {
    const count = async (roles: string[]) => {
      const r = await c.http().get('/api/v1/admin/internal/control-center/approvals-inbox').set(await tok(roles));
      expect(r.status).toBe(200);
      return (r.body.items as Array<{ id: string; count: number }>).find((x) => x.id === 'support-tickets')?.count ?? null;
    };
    // approvals-inbox itself is a GLOBAL-classified route (product supers are refused there by the workspace gate).
    expect(await count(['ops_admin'])).toBe(1);
    expect(await count(['platform_owner'])).toBe(5);
  });
});

/**
 * R-10: organization / tenant ownership on support tickets.
 * Structured kx_role_assignments with organizations/tenants restrict list + assert;
 * create refuses unknown MasterOrganization / Provider.tenantId; legacy flat roles stay product+country only.
 */
describe('Control Center support tickets: R-10 org/tenant ownership', () => {
  let c: TestCtx;
  const prevMarkets = process.env.CONTROL_CENTER_MARKETS;
  const B = '/api/v1/admin/internal/control-center/support-tickets';

  const tok = async (o: {
    roles: string[];
    sub?: string;
    assignments?: Array<Record<string, unknown>>;
  }) => ({
    Authorization: `Bearer ${await c.token({
      sub: o.sub ?? `cc_r10_${o.roles.join('_')}`,
      roles: o.roles,
      claims: o.assignments?.length ? { kx_role_assignments: o.assignments } : undefined,
    })}`,
  });

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });
  afterAll(async () => {
    if (prevMarkets === undefined) delete process.env.CONTROL_CENTER_MARKETS;
    else process.env.CONTROL_CENTER_MARKETS = prevMarkets;
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    await c.prisma.masterOrganization.create({
      data: {
        id: 'org_a',
        legalName: 'Synthetic Org A',
        legalNameAr: 'منظمة أ',
        registrationAuthority: 'SYN',
        registrationNumber: 'R-ORG-A',
        status: 'VERIFIED',
        createdBy: 'seed',
      },
    });
    await c.prisma.masterOrganization.create({
      data: {
        id: 'org_b',
        legalName: 'Synthetic Org B',
        legalNameAr: 'منظمة ب',
        registrationAuthority: 'SYN',
        registrationNumber: 'R-ORG-B',
        status: 'VERIFIED',
        createdBy: 'seed',
      },
    });
    await c.prisma.provider.create({
      data: {
        id: 'lst_tn_a',
        clinicId: 'cl_a',
        clinicianId: 'dr_a',
        tenantId: 'tn_a',
        status: 'LIVE',
        sourceVersion: '1',
        raw: {},
        subSpecialties: [],
        languages: [],
        searchText: 'synthetic',
      } as never,
    });
  });

  it('org-restricted seat lists and asserts only its organization tickets', async () => {
    const owner = await tok({ roles: ['platform_owner'], sub: 'cc_r10_owner' });
    const a = await c.http().post(B).set(owner).send({
      subject: 'Org A marketplace ticket',
      productScope: 'marketplace',
      market: 'EG',
      organizationId: 'org_a',
      ref: 'ref_org_a',
    });
    const b = await c.http().post(B).set(owner).send({
      subject: 'Org B marketplace ticket',
      productScope: 'marketplace',
      market: 'EG',
      organizationId: 'org_b',
      ref: 'ref_org_b',
    });
    expect([a.status, b.status]).toEqual([201, 201]);

    const restricted = await tok({
      roles: ['support'],
      sub: 'cc_r10_org_a',
      assignments: [{
        role: 'support',
        productScope: 'marketplace',
        countries: ['EG'],
        verticals: ['*'],
        organizations: ['org_a'],
        status: 'ACTIVE',
      }],
    });
    const list = await c.http().get(B).set(restricted);
    expect(list.status).toBe(200);
    const ids = (list.body as Array<{ id: string; organizationId: string }>).map((t) => t.id);
    expect(ids).toEqual([a.body.id]);
    expect(ids).not.toContain(b.body.id);

    const deny = await c.http().patch(`${B}/${b.body.id}`).set(restricted).send({ status: 'RESOLVED' });
    expect([deny.status, deny.body.code]).toEqual([404, 'TICKET_NOT_FOUND']);
    const ok = await c.http().patch(`${B}/${a.body.id}`).set(restricted).send({ status: 'IN_PROGRESS' });
    expect([ok.status, ok.body.status]).toEqual([200, 'IN_PROGRESS']);
  });

  it('create with unknown organizationId or tenantId fails; spoof strings are refused', async () => {
    const mx = await tok({ roles: ['support'], sub: 'cc_r10_create' });
    const unknownOrg = await c.http().post(B).set(mx).send({
      subject: 'Spoofed org ticket',
      productScope: 'marketplace',
      organizationId: 'org_does_not_exist',
    });
    expect([unknownOrg.status, unknownOrg.body.code]).toEqual([400, 'ORG_UNKNOWN']);

    const bz = await tok({ roles: ['kiorly_support'], sub: 'cc_r10_tn' });
    const unknownTn = await c.http().post(B).set(bz).send({
      subject: 'Spoofed tenant ticket',
      productScope: 'business',
      tenantId: 'tn_does_not_exist',
    });
    expect([unknownTn.status, unknownTn.body.code]).toEqual([400, 'TENANT_UNKNOWN']);

    const known = await c.http().post(B).set(mx).send({
      subject: 'Known org ticket ok',
      productScope: 'marketplace',
      organizationId: 'org_a',
      ref: 'ref_known_org',
    });
    expect([known.status, known.body.organizationId]).toEqual([201, 'org_a']);
  });

  it('legacy flat roles stay product+country only (see tickets without matching org filter)', async () => {
    const owner = await tok({ roles: ['platform_owner'], sub: 'cc_r10_owner2' });
    const seeded = await c.http().post(B).set(owner).send({
      subject: 'Org tagged marketplace ticket',
      productScope: 'marketplace',
      market: 'EG',
      organizationId: 'org_b',
      ref: 'ref_legacy_see',
    });
    expect(seeded.status).toBe(201);
    const legacy = await tok({ roles: ['support'], sub: 'cc_r10_legacy' });
    const list = await c.http().get(B).set(legacy);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ id: string }>).map((t) => t.id)).toContain(seeded.body.id);
  });
});
