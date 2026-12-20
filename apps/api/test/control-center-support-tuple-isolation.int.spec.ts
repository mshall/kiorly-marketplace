import { createCtx, TestCtx } from './harness';

/**
 * CC-SUP-002 + CC-SUP-005 (13 Dec 2026): assignment tuple isolation and org ↔ tenant relationship on Control Center
 * support tickets (and provider-backed admin lists). Synthetic ids only. Every principal holds TWO seats; any
 * product × market × org × tenant mix that is not inside ONE seat must be refused on list, detail, patch, create,
 * counts and search.
 */
const B = '/api/v1/admin/internal/control-center/support-tickets';
type Seat = Record<string, unknown>;

describe('CC-SUP-002 / CC-SUP-005 support ticket tuple isolation', () => {
  let c: TestCtx;
  const prevMarkets = process.env.CONTROL_CENTER_MARKETS;
  const ids: Record<string, string> = {};

  const tok = async (o: { roles: string[]; sub: string; seats?: Seat[] }) => ({
    Authorization: `Bearer ${await c.token({
      sub: o.sub,
      roles: o.roles,
      claims: o.seats?.length ? { kx_role_assignments: o.seats } : undefined,
    })}`,
  });
  const mxSeat = (countries: string[], extra: Seat = {}): Seat => ({ role: 'support', productScope: 'marketplace', countries, verticals: ['*'], status: 'ACTIVE', ...extra });
  // Seats: marketplace × EG × org_a and marketplace × SA × org_b. Naive set union would allow EG × org_b and SA × org_a.
  const twoSeats = () => tok({ roles: ['support'], sub: 'cc_tuple_mx', seats: [mxSeat(['EG'], { organizations: ['org_a'] }), mxSeat(['SA'], { organizations: ['org_b'] })] });
  const owner = () => tok({ roles: ['platform_owner'], sub: 'cc_tuple_owner' });

  const org = (id: string, market = 'EG') => c.prisma.masterOrganization.create({
    data: { id, market, legalName: `Synthetic ${id}`, legalNameAr: `منظمة ${id}`, registrationAuthority: 'SYN', registrationNumber: `R-${id}`, status: 'VERIFIED', createdBy: 'seed' },
  });
  const provider = (id: string, tenantId: string, market: string, clinicId = `cl_${id}`) => c.prisma.provider.create({
    data: { id, clinicId, clinicianId: `dr_${id}`, tenantId, market, status: 'LIVE', sourceVersion: '1', raw: {}, subSpecialties: [], languages: [], searchText: 'synthetic' } as never,
  });
  const ticket = async (key: string, data: { productScope: string; market: string; organizationId?: string | null; tenantId?: string | null }) => {
    ids[key] = (await c.prisma.controlCenterSupportTicket.create({ data: { subject: `Synthetic tuple ${key}`, createdBy: 'seed', ...data } })).id;
  };
  const listIds = async (h: Record<string, string>, qs = '') => {
    const r = await c.http().get(`${B}${qs}`).set(h);
    expect(r.status).toBe(200);
    return (r.body as Array<{ id: string }>).map((t) => t.id).sort();
  };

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
    for (const k of Object.keys(ids)) delete ids[k];
    await org('org_a');
    await org('org_b');
    await org('org_sa', 'SA');
    await provider('lst_a', 'tn_a', 'EG');
    await provider('lst_b', 'tn_b', 'EG');
    await provider('lst_c', 'tn_c', 'EG', 'cl_shared_c');
    await ticket('egA', { productScope: 'marketplace', market: 'EG', organizationId: 'org_a' });
    await ticket('egB', { productScope: 'marketplace', market: 'EG', organizationId: 'org_b' });
    await ticket('saA', { productScope: 'marketplace', market: 'SA', organizationId: 'org_a' });
    await ticket('saB', { productScope: 'marketplace', market: 'SA', organizationId: 'org_b' });
    await ticket('egNone', { productScope: 'marketplace', market: 'EG' });
  });

  it('CC-SUP-SEC-006: list returns only rows inside ONE seat (no market × org cross-product)', async () => {
    expect(await listIds(await twoSeats())).toEqual([ids.egA, ids.saB].sort());
  });

  it('CC-SUP-SEC-007: detail and patch of a Cartesian mix answer 404 and are audited', async () => {
    const h = await twoSeats();
    for (const key of ['egB', 'saA']) {
      const get = await c.http().get(`${B}/${ids[key]}`).set(h);
      expect([key, get.status, get.body.code]).toEqual([key, 404, 'TICKET_NOT_FOUND']);
      const patch = await c.http().patch(`${B}/${ids[key]}`).set(h).send({ status: 'RESOLVED' });
      expect([key, patch.status, patch.body.code]).toEqual([key, 404, 'TICKET_NOT_FOUND']);
    }
    const ok = await c.http().get(`${B}/${ids.saB}`).set(h);
    expect([ok.status, ok.body.organizationId]).toEqual([200, 'org_b']);
    expect((await c.http().patch(`${B}/${ids.egA}`).set(h).send({ status: 'IN_PROGRESS' })).body.status).toBe('IN_PROGRESS');
    expect(await c.prisma.auditLog.count({ where: { actor: 'cc_tuple_mx', action: 'internal.support_ticket_denied' } })).toBe(4);
  });

  it('CC-SUP-SEC-008: create of a Cartesian mix is refused; a wildcard seat does not lift another seat', async () => {
    const h = await twoSeats();
    const mix = await c.http().post(B).set(h).send({ subject: 'Cartesian create', productScope: 'marketplace', market: 'SA', organizationId: 'org_a' });
    expect([mix.status, mix.body.code]).toEqual([403, 'FORBIDDEN_ORGANIZATION']);
    const own = await c.http().post(B).set(h).send({ subject: 'In-seat create', productScope: 'marketplace', market: 'EG', organizationId: 'org_a' });
    expect([own.status, own.body.organizationId]).toEqual([201, 'org_a']);

    // Seat 1 is org-wildcard but EG-only; seat 2 is SA but org_b-only. SA × org_a must stay invisible.
    const wild = await tok({ roles: ['support'], sub: 'cc_tuple_wild', seats: [mxSeat(['EG'], { organizations: ['*'] }), mxSeat(['SA'], { organizations: ['org_b'] })] });
    expect(await listIds(wild)).toEqual([ids.egA, ids.egB, ids.egNone, own.body.id, ids.saB].sort());
    expect((await c.http().get(`${B}/${ids.saA}`).set(wild)).status).toBe(404);
  });

  it('CC-SUP-SEC-014: org-restricted seats never reach unowned tickets and cannot create without ownership', async () => {
    const h = await twoSeats();
    expect(await listIds(h)).not.toContain(ids.egNone);
    expect((await c.http().get(`${B}/${ids.egNone}`).set(h)).status).toBe(404);
    expect((await c.http().patch(`${B}/${ids.egNone}`).set(h).send({ status: 'CLOSED' })).status).toBe(404);
    const noOrg = await c.http().post(B).set(h).send({ subject: 'Missing org', productScope: 'marketplace', market: 'EG' });
    expect([noOrg.status, noOrg.body.code]).toEqual([400, 'ORGANIZATION_REQUIRED']);

    const tn = await tok({ roles: ['kiorly_support'], sub: 'cc_tuple_tn', seats: [{ role: 'kiorly_support', productScope: 'business', countries: ['EG'], tenants: ['tn_a'], status: 'ACTIVE' }] });
    const noTenant = await c.http().post(B).set(tn).send({ subject: 'Missing tenant', productScope: 'business', market: 'EG' });
    expect([noTenant.status, noTenant.body.code]).toEqual([400, 'TENANT_REQUIRED']);
    const otherTenant = await c.http().post(B).set(tn).send({ subject: 'Other tenant', productScope: 'business', market: 'EG', tenantId: 'tn_b' });
    expect([otherTenant.status, otherTenant.body.code]).toEqual([403, 'FORBIDDEN_TENANT']);
    const okTenant = await c.http().post(B).set(tn).send({ subject: 'Own tenant', productScope: 'business', market: 'EG', tenantId: 'tn_a' });
    expect([okTenant.status, okTenant.body.tenantId]).toEqual([201, 'tn_a']);
    expect(await c.prisma.auditLog.count({ where: { actor: 'cc_tuple_tn', action: 'internal.support_ticket_create_denied' } })).toBe(2);
  });

  it('CC-SUP-SEC-015: tenant must belong to the organization (registry mapping), and both must sit in the ticket market', async () => {
    const h = await owner();
    const body = (o: Record<string, unknown>) => ({ subject: 'Org tenant ticket', productScope: 'business', market: 'EG', ...o });
    const unlinked = await c.http().post(B).set(h).send(body({ organizationId: 'org_a', tenantId: 'tn_b' }));
    expect([unlinked.status, unlinked.body.code]).toEqual([400, 'TENANT_ORG_MISMATCH']);

    const mapping = (localId: string, status = 'ACTIVE') => c.prisma.identityMapping.create({
      data: { entityType: 'ORGANIZATION', canonicalId: 'org_a', originalCanonicalId: 'org_a', product: 'KIORLY_CLINIC', localId, status, createdBy: 'seed' },
    });
    await mapping('tn_b', 'SUSPENDED');
    expect((await c.http().post(B).set(h).send(body({ organizationId: 'org_a', tenantId: 'tn_b' }))).body.code).toBe('TENANT_ORG_MISMATCH');
    await mapping('tn_a');
    const direct = await c.http().post(B).set(h).send(body({ organizationId: 'org_a', tenantId: 'tn_a' }));
    expect([direct.status, direct.body.tenantId]).toEqual([201, 'tn_a']);
    await mapping('cl_shared_c');
    expect((await c.http().post(B).set(h).send(body({ organizationId: 'org_a', tenantId: 'tn_c' }))).status).toBe(201);
    // The same tenant under another organization stays refused.
    expect((await c.http().post(B).set(h).send(body({ organizationId: 'org_b', tenantId: 'tn_a' }))).body.code).toBe('TENANT_ORG_MISMATCH');

    expect((await c.http().post(B).set(h).send(body({ organizationId: 'org_sa' }))).body.code).toBe('ORG_MARKET_MISMATCH');
    expect((await c.http().post(B).set(h).send(body({ market: 'SA', tenantId: 'tn_a' }))).body.code).toBe('TENANT_MARKET_MISMATCH');
  });

  it('CC-SUP-SEC-016: assignee needs a seat covering the exact ticket scope, not a flat role match', async () => {
    await c.prisma.opsStaffContact.create({ data: { sub: 'cc_as_flat', roles: ['support'] } });
    await c.prisma.opsStaffContact.create({ data: { sub: 'cc_as_org_b', roles: ['support'], roleAssignments: [mxSeat(['EG'], { organizations: ['org_b'] })] as never } });
    await c.prisma.opsStaffContact.create({ data: { sub: 'cc_as_live', roles: ['support'] } });
    const h = await owner();
    const assign = (sub: string) => c.http().patch(`${B}/${ids.egA}`).set(h).send({ assigneeSub: sub });

    const flat = await assign('cc_as_flat');
    expect([flat.status, flat.body.code, flat.body.details?.reason ?? flat.body.reason]).toEqual([400, 'ASSIGNEE_OUT_OF_SCOPE', 'ASSIGNMENT_EVIDENCE_REQUIRED']);
    const wrongOrg = await assign('cc_as_org_b');
    expect([wrongOrg.status, wrongOrg.body.code]).toEqual([400, 'ASSIGNEE_OUT_OF_SCOPE']);
    expect((await assign('cc_unknown')).body.code).toBe('ASSIGNEE_OUT_OF_SCOPE');
    // A flat role still reaches an unowned ticket in its product + market.
    expect((await c.http().patch(`${B}/${ids.egNone}`).set(h).send({ assigneeSub: 'cc_as_flat' })).body.assigneeSub).toBe('cc_as_flat');

    // The live seat snapshot is captured from the assignee's own signed-in request.
    const live = await tok({ roles: ['support'], sub: 'cc_as_live', seats: [mxSeat(['EG'], { organizations: ['org_a'] })] });
    expect((await c.http().get(B).set(live)).status).toBe(200);
    const stored = await c.prisma.opsStaffContact.findUniqueOrThrow({ where: { sub: 'cc_as_live' } });
    expect(stored.roleAssignments).toEqual([expect.objectContaining({ role: 'support', organizations: ['org_a'] })]);
    expect((await assign('cc_as_live')).body.assigneeSub).toBe('cc_as_live');
    expect(await c.prisma.auditLog.count({ where: { actor: 'cc_tuple_owner', action: 'internal.support_ticket_assignee_denied' } })).toBe(3);
  });

  it('CC-SUP-SEC-017: approvals-inbox count uses the same tuples', async () => {
    const h = await tok({
      roles: ['ops_admin'], sub: 'cc_tuple_ops',
      seats: [
        { role: 'ops_admin', productScope: 'marketplace', countries: ['EG'], organizations: ['org_a'], status: 'ACTIVE' },
        { role: 'ops_admin', productScope: 'marketplace', countries: ['SA'], organizations: ['org_b'], status: 'ACTIVE' },
      ],
    });
    const r = await c.http().get('/api/v1/admin/internal/control-center/approvals-inbox').set(h);
    expect(r.status).toBe(200);
    expect((r.body.items as Array<{ id: string; count: number }>).find((x) => x.id === 'support-tickets')?.count).toBe(2);
  });

  it('CC-SUP-SEC-018: admin search returns tickets inside one seat only', async () => {
    const r = await c.http().get('/api/v1/admin/internal/control-center/admin-search?q=tuple&category=tickets').set(await twoSeats());
    expect(r.status).toBe(200);
    expect((r.body.results as Array<{ id: string }>).map((x) => x.id).sort()).toEqual([ids.egA, ids.saB].sort());
  });

  it('CC-SUP-SEC-018: provider directory applies market × tenant tuples (no cross-product)', async () => {
    await provider('lst_sa_a', 'tn_a', 'SA');
    await provider('lst_sa_b', 'tn_b', 'SA');
    const h = await tok({
      roles: ['business_super_admin'], sub: 'cc_tuple_bz',
      seats: [
        { role: 'business_super_admin', productScope: 'business', countries: ['EG'], tenants: ['tn_a'], status: 'ACTIVE' },
        { role: 'business_super_admin', productScope: 'business', countries: ['SA'], tenants: ['tn_b'], status: 'ACTIVE' },
      ],
    });
    const r = await c.http().get('/api/v1/admin/providers').set(h);
    expect(r.status).toBe(200);
    expect((r.body.items as Array<{ id: string }>).map((x) => x.id).sort()).toEqual(['lst_a', 'lst_sa_b']);
    expect(r.body.total).toBe(2);
    const sa = await c.http().get('/api/v1/admin/providers?market=SA').set({ ...h, 'X-Kiorly-Market': 'SA' });
    expect((sa.body.items as Array<{ id: string }>).map((x) => x.id)).toEqual(['lst_sa_b']);
    // Legacy flat role: unchanged market-only scope.
    const flat = await c.http().get('/api/v1/admin/providers').set(await tok({ roles: ['business_super_admin'], sub: 'cc_tuple_bz_flat' }));
    expect((flat.body.items as Array<{ id: string }>).map((x) => x.id).sort()).toEqual(['lst_a', 'lst_b', 'lst_c']);
  });
});
