import { createCtx, TestCtx } from './harness';
import { book, CC, marketplaceFixture, staff, V1, type Auth } from './control-center-ao-helpers';

/**
 * CC-SUP-007: finer emergency switches refuse real high-risk mutations over HTTP through the full AppModule
 * (JwtAuthGuard → FinanceScopeGuard → ControlCenterEmergencyGuard → controller), on a private per-run Postgres.
 * Shell stays ON throughout (Scenario J: the finer switches never need the shell kill). Synthetic data only.
 */
const SWITCHES = ['CONTROL_CENTER_ADMIN_WRITES_ENABLED', 'CONTROL_CENTER_ELEVATION_ENABLED', 'CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED', 'CONTROL_CENTER_ENABLED'];
const clear = () => { for (const k of SWITCHES) delete process.env[k]; };

describe('CC-SUP-007 emergency gates at real mutation boundaries (real API)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { clear(); await c.close(); });
  beforeEach(async () => { await c.reset(); clear(); });
  afterEach(clear);

  const frozen = (r: { status: number; body: Record<string, unknown> }, capability: string) =>
    expect({ status: r.status, code: r.body?.code, capability: r.body?.capability }).toEqual({ status: 403, code: 'FEATURE_DISABLED', capability });

  async function grantee(sub: string) {
    await c.prisma.internalStaffMember.create({
      data: { brand: 'marketplace', department: 'support', displayName: 'Synthetic Agent', workEmail: `${sub}@synthetic.invalid`, passportSub: sub, roles: ['support'], status: 'ACTIVE', onboardedBy: 'owner_1' },
    });
    return staff(c, sub, ['support']);
  }
  const jitBody = (granteeSub: string) => ({ granteeSub, roles: ['marketplace_super_admin'], reason: 'cc-sup-007 synthetic cover', ttlMinutes: 5, scope: { product: 'marketplace', market: 'EG' } });

  it('CC-SUP-SEC-021: elevation OFF refuses a real JIT approve / activate / request and staff role grants; reject still ends the request; ON restores', async () => {
    const owner = await staff(c, 'owner_1', ['platform_owner']);
    const approver = await staff(c, 'owner_2', ['platform_owner']);
    const agent = await grantee('agent_1');
    const req = await c.http().post(`${CC}/jit`).set(owner).send(jitBody('agent_1'));
    expect(req.status).toBeLessThan(300);

    process.env.CONTROL_CENTER_ELEVATION_ENABLED = 'false';
    frozen(await c.http().post(`${CC}/jit/${req.body.id}/approve`).set(approver).send({ note: 'freeze' }), 'elevation');
    expect((await c.prisma.controlCenterJitGrant.findUniqueOrThrow({ where: { id: req.body.id } })).status).toBe('PENDING_APPROVAL');
    frozen(await c.http().post(`${CC}/jit/${req.body.id}/activate`).set(agent).send({}), 'elevation');
    frozen(await c.http().post(`${CC}/jit/requests`).set(owner).send(jitBody('agent_1')), 'elevation');
    frozen(await c.http().post(`${V1}/admin/internal/staff`).set(owner).send({ brand: 'marketplace', department: 'support', displayName: 'X', workEmail: 'x@synthetic.invalid', roles: ['support'] }), 'elevation');
    expect(await c.prisma.auditLog.count({ where: { action: 'internal.emergency_gate_refused', metadata: { path: ['capability'], equals: 'elevation' } } })).toBe(4);
    // Ending elevation stays possible during the freeze.
    expect((await c.http().post(`${CC}/jit/${req.body.id}/reject`).set(approver).send({ note: 'freeze: refused' }).expect(200)).body.status).toBe('REJECTED');
    await c.http().get(`${CC}/jit`).set(owner).expect(200);

    process.env.CONTROL_CENTER_ELEVATION_ENABLED = 'true';
    const again = await c.http().post(`${CC}/jit`).set(owner).send(jitBody('agent_1'));
    expect(again.status).toBeLessThan(300);
    expect((await c.http().post(`${CC}/jit/${again.body.id}/approve`).set(approver).send({ note: 'restored' }).expect(200)).body.status).toBe('APPROVED');
  });

  it('CC-SUP-SEC-022: financialMutations OFF refuses commission publication, refunds and settlement runs; commercial-simulate stays 200', async () => {
    const owner = await staff(c, 'owner_1', ['platform_owner']);
    process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED = 'false';
    const sim = await c.http().post(`${CC}/commercial-simulate`).set(owner).send({ currentMrrMinor: 1000, proposedMrrMinor: 1100 }).expect(200);
    expect(sim.body).toMatchObject({ mode: 'SIMULATED' });
    const calls: Array<[string, object]> = [
      [`${V1}/admin/commissions/rates/cr_synthetic/decide`, { approve: true }],
      [`${V1}/admin/commissions/policy/versions/cpv_synthetic/decide`, { approve: true }],
      [`${V1}/admin/commissions/marketplace/mc_synthetic/decide`, { approve: true }],
      [`${V1}/admin/payments/refund`, { paymentId: 'pay_synthetic', amountMinor: 100, reason: 'freeze' }],
      [`${V1}/admin/payouts/run`, {}],
      [`${V1}/admin/commissions/runs/trigger`, {}],
      [`${CC}/commercial/apply`, { reason: 'freeze' }],
    ];
    for (const [path, body] of calls) {
      const r = await c.http().post(path).set(owner).send(body);
      expect({ path, status: r.status, code: r.body?.code }).toEqual({ path, status: 403, code: 'FEATURE_DISABLED' });
    }
    expect(await c.prisma.refund.count()).toBe(0);

    process.env.CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED = 'true';
    const after = await c.http().post(`${V1}/admin/commissions/rates/cr_synthetic/decide`).set(owner).send({ approve: true });
    expect(after.body?.code).not.toBe('FEATURE_DISABLED');
  });

  // CC-SUP-SEC-023 (bulk import commit is a provider-served route) and CC-SUP-SEC-027 (patient booking) run in the two-service job: test-two-service/control-center-emergency-gates.int.spec.ts
});
