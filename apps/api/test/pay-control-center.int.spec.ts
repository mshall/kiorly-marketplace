import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, API, baseDoc, signed, stepUp } from './pay-orchestration-fixtures';

/** WS6 Payment Control Center read API and role matrix (WS2). */
describe('Kiorly Pay Control Center API', () => {
  let c: TestCtx;
  const B = '/api/v1/admin/payments';
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; process.env.KX_TEST_SYNTH_KEY = 'synthetic-key-fixture'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_TEST_SYNTH_KEY; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });
  const as = (sub: string, role: string) => c.as(sub, { roles: [role] });
  const asNoMfa = (sub: string, role: string) => c.as(sub, { roles: [role], noStepUp: true });

  it('summary, transactions, detail and lists are aggregates or masked rows; finance reads money detail, ops reads summary only; credentials show state, never a value', async () => {
    const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }]; d.providerAccounts[1].secretRefs = { apiKey: 'env:KX_TEST_SYNTH_KEY', webhook: 'env:KX_TEST_MISSING_KEY' };
    await activate(c, d);
    const r = await signed(c, 'kiorly-clinic', 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_cc1' }, amount: { amountMinor: 15000, currency: 'EGP' }, method: 'card' }).expect(201);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
    const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: 15000, currency: 'EGP', occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
    await c.get(OutboxService).processBatch(200);
    const fin = await as('fin_1', 'finance'); const ops = await as('ops_1', 'ops_admin');
    const s = (await c.http().get(`${B}/control-center/summary?days=7`).set(ops).expect(200)).body;
    expect(s.volume).toEqual([{ currency: 'EGP', capturedMinor: 15000, intents: 1, amountMinor: 15000, count: 1 }]);
    expect(s.byProviderAccount).toEqual([expect.objectContaining({ providerAccountId: 'acct_synth_eg', succeeded: 1, successRate: 1 })]);
    expect(s.byCountry[0]).toMatchObject({ country: 'EG', total: 1 });
    await c.http().get(`${B}/transactions`).set(ops).expect(403); // money detail: finance and super admin
    const list = (await c.http().get(`${B}/transactions?status=CAPTURED`).set(fin).expect(200)).body;
    expect(list.items).toEqual([expect.objectContaining({ id: p.id, state: 'SUCCEEDED', providerAccountId: 'acct_synth_eg', country: 'EG' })]);
    expect((await c.http().get(`${B}/transactions?q=apt_cc1`).set(fin).expect(200)).body.items).toHaveLength(1);
    const det = (await c.http().get(`${B}/transactions/${p.id}`).set(fin).expect(200)).body;
    expect(det.attempts[0]).toMatchObject({ seq: 1, state: 'SUCCEEDED', providerAccountId: 'acct_synth_eg' });
    expect(det.decisions).toHaveLength(1); expect(det.ledger[0].postings.length).toBeGreaterThan(0);
    expect(JSON.stringify({ list, det })).not.toMatch(/sub_|phone|"sub"/);
    expect((await c.http().get(`${B}/payouts`).set(fin).expect(200)).body).toMatchObject({ items: [], nextCursor: null });
    await c.http().get(`${B}/refunds`).set(fin).expect(200);
    await c.http().get(`${B}/reconciliation/exceptions`).set(fin).expect(200);
    // control plane: finance may read; only ops and super admin may stop an account; proposals need a step-up super admin
    await c.http().get(`${B}/control-plane`).set(fin).expect(200);
    await c.http().post(`${B}/control-plane/kill-switches`).set(fin).send({ target: 'acct_synth_eg', reason: 'finance cannot stop providers' }).expect(403);
    await c.http().post(`${B}/control-plane/proposals`).set(await asNoMfa('sa_1', 'super_admin')).send({ doc: d, reason: 'no step-up on this token' }).expect(401);
    await c.http().post(`${B}/control-plane/proposals`).set(await stepUp(c, 'sa_1', ['super_admin'])).send({ doc: d, reason: 'step-up present, valid proposal' }).expect(201);
    const cred = (await c.http().get(`${B}/control-plane/accounts/acct_synth_eg/credentials`).set(fin).expect(200)).body;
    expect(cred.credentials).toEqual([expect.objectContaining({ name: 'apiKey', ref: 'env:KX_TEST_SYNTH_KEY', store: 'env', state: 'SET', resolved: true }), expect.objectContaining({ name: 'webhook', state: 'MISSING', resolved: false })]);
    expect(JSON.stringify(cred)).not.toContain('synthetic-key-fixture');
    const sim = (await c.http().post(`${B}/control-plane/simulate`).set(ops).send({ contexts: [{ product: 'kiorly-clinic', tenantRef: 'org_1', country: 'EG', currency: 'EGP', amountMinor: 1000, method: 'card', environment: 'SIMULATED' }, { product: 'kiorly-clinic', tenantRef: 'org_1', country: 'EG', currency: 'USD', amountMinor: 1000, method: 'card', environment: 'SIMULATED' }] }).expect(200)).body;
    expect(sim.decisions[0]).toMatchObject({ chosen: 'acct_synth_eg', strategy: 'PRIORITY', ruleId: 'synth_first' });
    expect(sim.decisions[1]).toMatchObject({ chosen: null, rejection: 'NO_ELIGIBLE_ACCOUNT' }); expect(sim.decisions[1].candidates[0].reasons).toContain('CURRENCY');
    expect(await c.prisma.payRoutingDecision.count({ where: { mode: 'SIMULATION' } })).toBe(0); // writes nothing
    expect(s.byProvider[0]).toMatchObject({ key: 'acct_synth_eg', count: 1, successRate: 1 }); expect(s.refundsTotal).toMatchObject({ count: 0 });
  });
});
