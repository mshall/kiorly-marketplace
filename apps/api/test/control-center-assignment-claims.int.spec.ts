import { createCtx, TestCtx } from './harness';

/**
 * CC-SUP-003 / CC-SUP-004 over HTTP (synthetic rows only).
 * - Empty / malformed / invalid-date / revoked / expired `kx_role_assignments` fail closed on administrative surfaces
 *   (403 FORBIDDEN_ASSIGNMENT_CLAIM, audited) — never a fallback to flat kx_roles.
 * - Under a valid structured claim, flat kx_roles cannot widen access (CC-SUP-SEC-020).
 * - Ops provider list applies structured seats as complete market × tenant tuples (CC-SUP-002/004); legacy tokens keep today's behaviour.
 */
const TICKETS = '/api/v1/admin/internal/control-center/support-tickets';
const PROVIDERS = '/api/v1/admin/providers';

describe('Control Center assignment claims: fail closed + canonical seats (CC-SUP-003/004)', () => {
  let c: TestCtx;
  const prevMarkets = process.env.CONTROL_CENTER_MARKETS;
  const ids: Record<string, string> = {};
  const auth = async (sub: string, roles: string[], assignments?: unknown) => ({
    Authorization: `Bearer ${await c.token({ sub, roles, claims: assignments === undefined ? undefined : { kx_role_assignments: assignments } })}`,
  });
  const seat = (over: Record<string, unknown> = {}) => ({
    role: 'support', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', ...over,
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
    const owner = await auth('cc_sup_owner', ['platform_owner']);
    for (const [key, productScope, market] of [['mxEG', 'marketplace', 'EG'], ['bzEG', 'business', 'EG'], ['mxSA', 'marketplace', 'SA']] as const) {
      const r = await c.http().post(TICKETS).set(owner).send({ subject: `Synthetic ${key} ticket`, productScope, market, ref: `ref_${key}` });
      expect([key, r.status]).toEqual([key, 201]);
      ids[key] = r.body.id;
    }
    for (const [id, market, tenantId] of [['lst_sup_eg_a', 'EG', 'tn_a'], ['lst_sup_eg_b', 'EG', 'tn_b'], ['lst_sup_sa_a', 'SA', 'tn_a']] as const) {
      await c.prisma.provider.create({
        data: {
          id, market, tenantId, clinicId: `cl_${id}`, clinicianId: `dr_${id}`, status: 'LIVE', sourceVersion: '1', raw: {},
          subSpecialties: [], languages: [], searchText: 'synthetic',
        } as never,
      });
    }
  });

  const deniedClaim = async (sub: string, roles: string[], assignments: unknown, state: string) => {
    const r = await c.http().get(TICKETS).set(await auth(sub, roles, assignments));
    expect([sub, r.status, r.body.code]).toEqual([sub, 403, 'FORBIDDEN_ASSIGNMENT_CLAIM']);
    const row = await c.prisma.auditLog.findFirst({ where: { actor: sub, action: 'auth.denied.FORBIDDEN_ASSIGNMENT_CLAIM' } });
    expect((row?.metadata as Record<string, unknown> | null)?.claimState).toBe(state);
  };

  it('CC-SUP-SEC-009: an empty claim is denied even for a platform_owner kx_roles token', async () => {
    await deniedClaim('cc_sup_empty', ['platform_owner'], [], 'EMPTY');
  });

  it('CC-SUP-SEC-010: malformed claims are denied (unknown status, non-array, wildcard country on a department seat)', async () => {
    await deniedClaim('cc_sup_bad_status', ['platform_owner', 'support'], [seat({ status: 'GODMODE' })], 'INVALID');
    await deniedClaim('cc_sup_not_array', ['platform_owner'], { role: 'platform_owner' }, 'INVALID');
    await deniedClaim('cc_sup_wild', ['support'], [seat({ countries: ['*'] })], 'INVALID');
  });

  it('CC-SUP-SEC-011: invalid or inverted effective dates are denied', async () => {
    await deniedClaim('cc_sup_date', ['support'], [seat({ effectiveUntil: 'next-tuesday' })], 'INVALID');
    await deniedClaim('cc_sup_window', ['support'], [seat({ effectiveFrom: '2026-12-01T00:00:00Z', effectiveUntil: '2026-11-01T00:00:00Z' })], 'INVALID');
  });

  it('CC-SUP-SEC-012: revoked and expired claims are denied', async () => {
    await deniedClaim('cc_sup_revoked', ['support', 'platform_owner'], [seat({ status: 'REVOKED' })], 'REVOKED');
    await deniedClaim('cc_sup_expired', ['support'], [seat({ effectiveUntil: '2020-01-01T00:00:00Z' })], 'EXPIRED');
  });

  it('CC-SUP-SEC-020: flat kx_roles cannot override a structured seat (platform_owner in kx_roles, support@marketplace/EG seat)', async () => {
    const h = await auth('cc_sup_override', ['support', 'platform_owner'], [seat()]);
    const list = await c.http().get(TICKETS).set(h);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ id: string }>).map((t) => t.id)).toEqual([ids.mxEG]);
    const sa = await c.http().get(TICKETS).set({ ...h, 'X-Kiorly-Market': 'SA' });
    expect([sa.status, sa.body.code]).toEqual([403, 'FORBIDDEN_COUNTRY']);
    // Absent claim: governed legacy compatibility unchanged (platform_owner sees every product and authorized country).
    const legacy = await c.http().get(TICKETS).set(await auth('cc_sup_owner', ['platform_owner']));
    expect((legacy.body as Array<{ id: string }>).map((t) => t.id).sort()).toEqual([ids.mxEG, ids.bzEG, ids.mxSA].sort());
  });

  it('CC-SUP-004: provider list applies structured seats as market × tenant tuples; legacy tokens keep country-only scope', async () => {
    const listIds = async (h: { Authorization: string }) => {
      const r = await c.http().get(PROVIDERS).set(h);
      expect(r.status).toBe(200);
      return (r.body.items as Array<{ id: string }>).map((p) => p.id).filter((id) => id.startsWith('lst_sup_')).sort();
    };
    const tenantSeat = await auth('cc_sup_bz_tn', ['business_super_admin'], [
      seat({ role: 'business_super_admin', productScope: 'business', countries: ['EG'], tenants: ['tn_a'] }),
    ]);
    expect(await listIds(tenantSeat)).toEqual(['lst_sup_eg_a']);
    expect(await listIds(await auth('cc_sup_bz_legacy', ['business_super_admin']))).toEqual(['lst_sup_eg_a', 'lst_sup_eg_b']);
    expect(await listIds(await auth('cc_sup_ops_legacy', ['ops_admin']))).toEqual(['lst_sup_eg_a', 'lst_sup_eg_b']);
    // A structured seat only for SA reaches SA rows only; kx_roles cannot add EG back.
    const saSeat = await auth('cc_sup_bz_sa', ['business_super_admin', 'platform_owner'], [
      seat({ role: 'business_super_admin', productScope: 'business', countries: ['SA'] }),
    ]);
    const sa = await c.http().get(PROVIDERS).set({ ...saSeat, 'X-Kiorly-Market': 'SA' });
    expect(sa.status).toBe(200);
    expect((sa.body.items as Array<{ id: string }>).map((p) => p.id).filter((id) => id.startsWith('lst_sup_'))).toEqual(['lst_sup_sa_a']);
  });
});
