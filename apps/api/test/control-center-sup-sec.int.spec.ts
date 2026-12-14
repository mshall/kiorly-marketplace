import { createCtx, TestCtx } from './harness';

/**
 * CC-SUP-009 — HTTP proofs for the supplementary security cases in `src/auth/control-center-sup-sec-regression.unit.spec.ts`.
 * Real JWT guard, real ticket controller/service, private Postgres, synthetic organisations and values only.
 */
const B = '/api/v1/admin/internal/control-center/support-tickets';
const SYN_PHONE = '01012345678';
const SYN_EMAIL = 'synthetic.person@example.com';

type Assignment = {
  role: string;
  productScope: string;
  countries: string[];
  verticals: string[];
  organizations?: string[];
  tenants?: string[];
  status: string;
  effectiveFrom?: string;
  effectiveUntil?: string;
};

const supportSeat = (organizations: string[], extra: Partial<Assignment> = {}): Assignment => ({
  role: 'support',
  productScope: 'marketplace',
  countries: ['EG'],
  verticals: ['*'],
  organizations,
  status: 'ACTIVE',
  ...extra,
});

describe('CC-SUP-009 supplementary Control Center security (HTTP)', () => {
  let c: TestCtx;
  const tok = async (o: { roles: string[]; sub: string; assignments?: Assignment[] }) => ({
    Authorization: `Bearer ${await c.token({
      sub: o.sub,
      roles: o.roles,
      claims: o.assignments?.length ? { kx_role_assignments: o.assignments } : undefined,
    })}`,
  });

  beforeAll(async () => {
    c = await createCtx();
  });
  afterAll(async () => {
    await c.close();
  });
  beforeEach(async () => {
    await c.reset();
    for (const id of ['org_a', 'org_b']) {
      await c.prisma.masterOrganization.create({
        data: {
          id,
          legalName: `Synthetic ${id}`,
          legalNameAr: 'منظمة اصطناعية',
          registrationAuthority: 'SYN',
          registrationNumber: `R-${id}`,
          status: 'VERIFIED',
          createdBy: 'seed',
        },
      });
    }
  });

  it('CC-SUP-SEC-007 (HTTP): sensitive free text is refused on create and patch, nothing persisted, audit holds warnings only', async () => {
    const agent = await tok({ roles: ['support'], sub: 'cc_sup_http_agent' });
    const create = await c.http().post(B).set(agent).send({ subject: `Call ${SYN_PHONE}`, productScope: 'marketplace' });
    expect([create.status, create.body.code]).toEqual([400, 'FREE_TEXT_SENSITIVE']);
    expect(JSON.stringify(create.body)).not.toContain(SYN_PHONE);
    expect(await c.prisma.controlCenterSupportTicket.count()).toBe(0);

    const ok = await c.http().post(B).set(agent).send({ subject: 'Booking stuck in pending', productScope: 'marketplace', ref: 'ref_sup_http' });
    expect(ok.status).toBe(201);
    const patch = await c.http().patch(`${B}/${ok.body.id}`).set(agent).send({ note: `mail ${SYN_EMAIL}` });
    expect([patch.status, patch.body.code]).toEqual([400, 'FREE_TEXT_SENSITIVE']);
    expect((await c.prisma.controlCenterSupportTicket.findUniqueOrThrow({ where: { id: ok.body.id } })).note).toBeNull();

    const audits = await c.prisma.auditLog.findMany({ where: { actor: 'cc_sup_http_agent', action: 'internal.support_ticket_free_text_blocked' } });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain(SYN_PHONE);
    expect(JSON.stringify(audits)).not.toContain(SYN_EMAIL);
  });

  it('CC-SUP-SEC-011 (HTTP): org-restricted seat cannot create a ticket for a known organisation outside its scope', async () => {
    const orgA = await tok({ roles: ['support'], sub: 'cc_sup_http_org_a', assignments: [supportSeat(['org_a'])] });
    const other = await c.http().post(B).set(orgA).send({ subject: 'Other org ticket', productScope: 'marketplace', organizationId: 'org_b' });
    expect([other.status, other.body.code]).toEqual([403, 'FORBIDDEN_ORGANIZATION']);
    const own = await c.http().post(B).set(orgA).send({ subject: 'Own org ticket', productScope: 'marketplace', organizationId: 'org_a', ref: 'ref_own' });
    expect([own.status, own.body.organizationId]).toEqual([201, 'org_a']);
    expect(await c.prisma.controlCenterSupportTicket.count()).toBe(1);
  });

  it('CC-SUP-SEC-013 (HTTP): org-restricted seat gets the same answer for an unknown and an out-of-scope organisation', async () => {
    const orgA = await tok({ roles: ['support'], sub: 'cc_sup_http_probe', assignments: [supportSeat(['org_a'])] });
    const exists = await c.http().post(B).set(orgA).send({ subject: 'Probe existing org', productScope: 'marketplace', organizationId: 'org_b' });
    const ghost = await c.http().post(B).set(orgA).send({ subject: 'Probe ghost org', productScope: 'marketplace', organizationId: 'org_ghost' });
    expect([ghost.status, ghost.body.code]).toEqual([exists.status, exists.body.code]);
    expect([exists.status, exists.body.code]).toEqual([403, 'FORBIDDEN_ORGANIZATION']);
    expect(await c.prisma.controlCenterSupportTicket.count()).toBe(0);
  });

  it('CC-SUP-SEC-014 (HTTP): an expired assignment without an organisation list does not widen the ticket list', async () => {
    const owner = await tok({ roles: ['platform_owner'], sub: 'cc_sup_http_owner' });
    for (const organizationId of ['org_a', 'org_b']) {
      const r = await c.http().post(B).set(owner).send({ subject: `Ticket ${organizationId}`, productScope: 'marketplace', market: 'EG', organizationId, ref: `ref_${organizationId}` });
      expect(r.status).toBe(201);
    }
    const seat = await tok({
      roles: ['support'],
      sub: 'cc_sup_http_expired',
      assignments: [supportSeat(['org_a']), { role: 'support', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', effectiveUntil: '2020-01-01T00:00:00Z' }],
    });
    const list = await c.http().get(B).set(seat);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ organizationId: string }>).map((t) => t.organizationId)).toEqual(['org_a']);
  });
});
