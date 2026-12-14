import { createCtx, TestCtx } from './harness';

/**
 * FINAL-012: Customer Success assignment-tuple isolation over real HTTP + Prisma.
 *
 * Seats bind complete tuples (business × country × Org × Tenant). CS universe is keyed by
 * orgRef (= tenant local id) with canonical org from IdentityMapping — so org×tenant mixes are
 * distinct orgRefs. A ∪org ∩ ∪tenant filter would show swapped pairs; tuple matching must not.
 * Flag is env-on only inside this suite (production default remains OFF).
 */
const B = '/api/v1/admin/internal/control-center/customer-success';
const ENV = 'CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED';
type Seat = Record<string, unknown>;

describe('FINAL-012 customer success tuple isolation (HTTP + persistence)', () => {
  let c: TestCtx;
  const prev = {
    markets: process.env.CONTROL_CENTER_MARKETS,
    cs: process.env[ENV],
    writes: process.env.CONTROL_CENTER_ADMIN_WRITES_ENABLED,
  };

  const tok = async (o: { roles: string[]; sub: string; seats?: Seat[] }) => ({
    Authorization: `Bearer ${await c.token({
      sub: o.sub,
      roles: o.roles,
      claims: o.seats?.length ? { kx_role_assignments: o.seats } : undefined,
    })}`,
  });

  const bizSeat = (countries: string[], extra: Seat = {}): Seat => ({
    role: 'kiorly_support',
    productScope: 'business',
    countries,
    verticals: ['*'],
    status: 'ACTIVE',
    ...extra,
  });

  /** OrgA+TenantA and OrgB+TenantB — swapped pairs must stay invisible. */
  const twoSeats = (sub = 'cs_final012_tuple') =>
    tok({
      roles: ['kiorly_support'],
      sub,
      seats: [
        bizSeat(['EG'], { organizations: ['org_a'], tenants: ['tn_a'] }),
        bizSeat(['EG'], { organizations: ['org_b'], tenants: ['tn_b'] }),
      ],
    });

  const orgRefs = (body: { organisations: Array<{ orgRef: string }> }) =>
    body.organisations.map((o) => o.orgRef).sort();

  beforeAll(async () => {
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    c = await createCtx();
  });
  afterAll(async () => {
    for (const [k, v] of [
      ['CONTROL_CENTER_MARKETS', prev.markets],
      [ENV, prev.cs],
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

    for (const id of ['org_a', 'org_b'] as const) {
      await c.prisma.masterOrganization.create({
        data: {
          id,
          market: 'EG',
          legalName: `Synthetic ${id}`,
          legalNameAr: `منظمة ${id}`,
          registrationAuthority: 'SYN',
          registrationNumber: `R-${id}`,
          status: 'VERIFIED',
          createdBy: 'seed',
        },
      });
    }

    const map = (localId: string, canonicalId: string) =>
      c.prisma.identityMapping.create({
        data: {
          entityType: 'ORGANIZATION',
          product: 'KIORLY_CLINIC',
          localId,
          canonicalId,
          originalCanonicalId: canonicalId,
          status: 'ACTIVE',
          createdBy: 'seed',
        },
      });
    // In-seat pairs:
    await map('tn_a', 'org_a');
    await map('tn_b', 'org_b');
    // Cartesian swaps (∪org ∩ ∪tenant would allow; no single seat covers these pairs):
    await map('tn_b_on_org_a', 'org_a'); // OrgA + tenant-id not tn_a
    await map('tn_a_on_org_b', 'org_b'); // OrgB + tenant-id not tn_b
    // True swapped tenant ids that appear in the seat tenant union with the other org:
    // localId tn_a cannot map to two orgs — use seat tenants list membership via aliases that
    // ownership-union thinking would treat as "tn_a/tn_b family". Instead bind exact seat tenant
    // ids to the wrong org by using separate localIds that seats do not list, PLUS rows whose
    // localId IS in the seat tenant union but canonical is the other org — impossible for one
    // localId. So the exploitable union case is: seat tenants [tn_a,tn_b], seat orgs [org_a,org_b],
    // row localId=tn_a canonical=org_b. That requires remapping tn_a → org_b (losing tn_a→org_a).
    // Covered in the dedicated remap test below; here aliases prove fail-closed on unlisted tenants.

    const conn = (id: string, orgRef: string) =>
      c.prisma.partnerConnection.create({
        data: {
          id,
          kind: 'DENTAL',
          orgRef,
          name: `Synthetic ${orgRef}`,
          nameAr: `منشأة ${orgRef}`,
          market: 'EG',
          statusTokenHash: 'h',
          status: 'LIVE',
          liveAt: new Date(Date.now() - 60 * 86_400_000),
          readiness: { steps: [{ key: 'a', status: 'done' }] },
        },
      });
    await conn('pc_tn_a', 'tn_a');
    await conn('pc_tn_b', 'tn_b');
    await conn('pc_swap_1', 'tn_b_on_org_a');
    await conn('pc_swap_2', 'tn_a_on_org_b');

    await c.prisma.customerSuccessTask.create({
      data: {
        id: 'kx_cst_tn_a', orgRef: 'tn_a', market: 'EG', category: 'ADOPTION', title: 'Synthetic A',
        createdBy: 'seed', updatedBy: 'seed',
      },
    });
    await c.prisma.customerSuccessTask.create({
      data: {
        id: 'kx_cst_tn_b', orgRef: 'tn_b', market: 'EG', category: 'ADOPTION', title: 'Synthetic B',
        createdBy: 'seed', updatedBy: 'seed',
      },
    });
    await c.prisma.customerSuccessTask.create({
      data: {
        id: 'kx_cst_swap_1', orgRef: 'tn_b_on_org_a', market: 'EG', category: 'ADOPTION', title: 'Synthetic swap 1',
        createdBy: 'seed', updatedBy: 'seed',
      },
    });
    await c.prisma.customerSuccessTask.create({
      data: {
        id: 'kx_cst_swap_2', orgRef: 'tn_a_on_org_b', market: 'EG', category: 'ADOPTION', title: 'Synthetic swap 2',
        createdBy: 'seed', updatedBy: 'seed',
      },
    });
  });

  it('overview returns only OrgA+TenantA and OrgB+TenantB', async () => {
    const r = await c.http().get(`${B}/overview`).set(await twoSeats());
    expect(r.status).toBe(200);
    expect(orgRefs(r.body)).toEqual(['tn_a', 'tn_b']);
  });

  it('HTTP org/task/report paths deny aliases outside seat tenant ids; allow in-seat (persisted)', async () => {
    const h = await twoSeats();

    expect((await c.http().get(`${B}/orgs/tn_a`).set(h)).body.organisation).toEqual(
      expect.objectContaining({ orgRef: 'tn_a', canonicalOrgId: 'org_a' }),
    );
    expect((await c.http().get(`${B}/orgs/tn_b`).set(h)).body.organisation).toEqual(
      expect.objectContaining({ orgRef: 'tn_b', canonicalOrgId: 'org_b' }),
    );
    for (const ref of ['tn_b_on_org_a', 'tn_a_on_org_b']) {
      const d = await c.http().get(`${B}/orgs/${ref}`).set(h);
      expect([ref, d.status, d.body.code]).toEqual([ref, 404, 'ORG_NOT_FOUND']);
    }
    expect(await c.prisma.auditLog.count({
      where: { actor: 'cs_final012_tuple', action: 'customer_success.access_denied' },
    })).toBe(2);

    const created = await c.http().post(`${B}/tasks`).set(h).send({ orgRef: 'tn_a', title: 'Synthetic follow-up A' });
    expect(created.status).toBe(201);
    expect(await c.prisma.customerSuccessTask.findUnique({ where: { id: created.body.id } })).toEqual(
      expect.objectContaining({ orgRef: 'tn_a', createdBy: 'cs_final012_tuple' }),
    );
    expect((await c.http().post(`${B}/tasks`).set(h).send({ orgRef: 'tn_b_on_org_a', title: 'Synthetic deny' })).status).toBe(404);
    expect(await c.prisma.customerSuccessTask.count({ where: { orgRef: 'tn_b_on_org_a', createdBy: 'cs_final012_tuple' } })).toBe(0);

    const list = await c.http().get(`${B}/tasks?status=all`).set(h);
    expect(list.status).toBe(200);
    const ids = (list.body as Array<{ id: string }>).map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['kx_cst_tn_a', 'kx_cst_tn_b', created.body.id]));
    expect(ids).not.toContain('kx_cst_swap_1');
    expect(ids).not.toContain('kx_cst_swap_2');

    expect((await c.http().patch(`${B}/tasks/kx_cst_swap_1`).set(h).send({ revision: 0, status: 'DONE' })).status).toBe(404);
    expect((await c.prisma.customerSuccessTask.findUniqueOrThrow({ where: { id: 'kx_cst_swap_1' } })).status).toBe('OPEN');
    expect((await c.http().patch(`${B}/tasks/kx_cst_tn_b`).set(h).send({ revision: 0, status: 'IN_PROGRESS' })).body.status).toBe('IN_PROGRESS');
    expect((await c.prisma.customerSuccessTask.findUniqueOrThrow({ where: { id: 'kx_cst_tn_b' } })).status).toBe('IN_PROGRESS');
  });

  it('remapped OrgA+TenantB / OrgB+TenantA pairs are denied (union would allow; tuples do not)', async () => {
    // Remap seat tenant ids onto the opposite org — the exact ∪org ∩ ∪tenant exploit.
    await c.prisma.partnerConnection.deleteMany({});
    await c.prisma.identityMapping.deleteMany({});
    await c.prisma.customerSuccessTask.deleteMany({});

    await c.prisma.identityMapping.create({
      data: {
        entityType: 'ORGANIZATION', product: 'KIORLY_CLINIC', localId: 'tn_a', canonicalId: 'org_b',
        originalCanonicalId: 'org_b', status: 'ACTIVE', createdBy: 'seed',
      },
    });
    await c.prisma.identityMapping.create({
      data: {
        entityType: 'ORGANIZATION', product: 'KIORLY_CLINIC', localId: 'tn_b', canonicalId: 'org_a',
        originalCanonicalId: 'org_a', status: 'ACTIVE', createdBy: 'seed',
      },
    });
    // Legitimate in-seat pairs use fresh tenant ids listed on the seats below:
    await c.prisma.identityMapping.create({
      data: {
        entityType: 'ORGANIZATION', product: 'KIORLY_CLINIC', localId: 'tn_a_ok', canonicalId: 'org_a',
        originalCanonicalId: 'org_a', status: 'ACTIVE', createdBy: 'seed',
      },
    });
    await c.prisma.identityMapping.create({
      data: {
        entityType: 'ORGANIZATION', product: 'KIORLY_CLINIC', localId: 'tn_b_ok', canonicalId: 'org_b',
        originalCanonicalId: 'org_b', status: 'ACTIVE', createdBy: 'seed',
      },
    });

    const conn = (id: string, orgRef: string) =>
      c.prisma.partnerConnection.create({
        data: {
          id, kind: 'LAB', orgRef, name: orgRef, nameAr: orgRef, market: 'EG', statusTokenHash: 'h',
          status: 'LIVE', liveAt: new Date(), readiness: { steps: [] },
        },
      });
    await conn('pc_cross_a', 'tn_a'); // OrgB + tn_a
    await conn('pc_cross_b', 'tn_b'); // OrgA + tn_b
    await conn('pc_ok_a', 'tn_a_ok');
    await conn('pc_ok_b', 'tn_b_ok');

    const h = await tok({
      roles: ['kiorly_support'],
      sub: 'cs_final012_cross',
      seats: [
        // tn_a is listed on OrgA seat but mapped to OrgB — tuple miss; ∪org∩∪tenant hit.
        bizSeat(['EG'], { organizations: ['org_a'], tenants: ['tn_a_ok', 'tn_a'] }),
        bizSeat(['EG'], { organizations: ['org_b'], tenants: ['tn_b_ok', 'tn_b'] }),
      ],
    });
    // Cross rows: tn_a→org_b and tn_b→org_a match no complete tuple.
    // Ownership-id unions: orgs={org_a,org_b}, tenants={tn_a_ok,tn_a,tn_b_ok,tn_b} → would show all four.

    const overview = await c.http().get(`${B}/overview`).set(h);
    expect(overview.status).toBe(200);
    expect(orgRefs(overview.body)).toEqual(['tn_a_ok', 'tn_b_ok']);

    for (const ref of ['tn_a', 'tn_b']) {
      const d = await c.http().get(`${B}/orgs/${ref}`).set(h);
      expect([ref, d.status, d.body.code]).toEqual([ref, 404, 'ORG_NOT_FOUND']);
    }
    expect(await c.prisma.auditLog.count({
      where: { actor: 'cs_final012_cross', action: 'customer_success.access_denied' },
    })).toBe(2);

    const deny = await c.http().post(`${B}/tasks`).set(h).send({ orgRef: 'tn_a', title: 'Synthetic cross create' });
    expect([deny.status, deny.body.code]).toEqual([404, 'ORG_NOT_FOUND']);
    expect(await c.prisma.customerSuccessTask.count({ where: { createdBy: 'cs_final012_cross' } })).toBe(0);

    const ok = await c.http().post(`${B}/tasks`).set(h).send({ orgRef: 'tn_b_ok', title: 'Synthetic B ok' });
    expect(ok.status).toBe(201);
    expect(await c.prisma.customerSuccessTask.findUniqueOrThrow({ where: { id: ok.body.id } })).toEqual(
      expect.objectContaining({ orgRef: 'tn_b_ok', createdBy: 'cs_final012_cross' }),
    );
  });

  it('reports stay inside OrgA+TenantA / OrgB+TenantB tuples', async () => {
    const admin = await tok({
      roles: ['kiorly_admin'],
      sub: 'cs_final012_admin',
      seats: [
        { role: 'kiorly_admin', productScope: 'business', countries: ['EG'], organizations: ['org_a'], tenants: ['tn_a'], status: 'ACTIVE' },
        { role: 'kiorly_admin', productScope: 'business', countries: ['EG'], organizations: ['org_b'], tenants: ['tn_b'], status: 'ACTIVE' },
      ],
    });
    const j = await c.http().get(`${B}/reports/portfolio`).set(admin);
    expect(j.status).toBe(200);
    expect((j.body.rows as Array<{ orgRef: string }>).map((r) => r.orgRef).sort()).toEqual(['tn_a', 'tn_b']);
    const csv = await c.http().get(`${B}/reports/portfolio/export.csv`).set(admin);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('tn_a');
    expect(csv.text).toContain('tn_b');
    expect(csv.text).not.toContain('tn_b_on_org_a');
    expect(csv.text).not.toContain('tn_a_on_org_b');
  });
});
