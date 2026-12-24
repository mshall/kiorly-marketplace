import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { PayControlPlaneService } from '@kiorly/platform/pay/orchestration/pay-control-plane.service';
import { PayOrchestratorService } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
import { GrowthConfigService } from '../src/growth/growth-public';
import { account, activate, API, baseDoc, signed, stepUp } from './pay-orchestration-fixtures';
import type { PayControlPlaneDoc } from '@kiorly/platform/pay/orchestration/types';

/**
 * Kiorly Pay acceptance scenarios A-I (mandate section 37), WS2. Everything runs in SIMULATED mode against the platform's sandbox-fake Paymob adapter and the synthetic reference
 * provider: these are FIXTURE_TESTED / SIMULATED results, never sandbox or production evidence. Scenario J (cloud portability) belongs to WS4.
 */
describe('Kiorly Pay acceptance scenarios (mandate section 37)', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const flush = async () => { for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200); };
  const create = (org: string, amountMinor: number, o: Record<string, unknown> = {}, idem?: string) => signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: org }, subject: { type: 'appointment', id: `ap_${amountMinor}_${Math.random().toString(36).slice(2, 8)}` }, amount: { amountMinor, currency: 'EGP' }, method: 'card', ...o }, idem);
  const intent = (id: string) => c.prisma.paymentIntent.findUniqueOrThrow({ where: { id }, include: { attempts: { orderBy: { seq: 'asc' } } } });
  /** The provider confirms the capture with a correctly signed webhook (paymob = sandbox-fake signature; synthetic = its own HMAC). */
  const captured = async (paymentId: string) => {
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: paymentId } });
    const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: p.currency, occurredAt: new Date().toISOString() });
    const synth = p.psp === 'synth' || p.psp === 'synth2';
    const r = await c.http().post(`/api/v1/pay/webhooks/${p.psp}`).set('content-type', 'application/json').set(synth ? 'x-synthetic-signature' : 'x-psp-signature', synth ? SyntheticPspAdapter.sign(ev) : FakePspAdapter.sign(ev)).send(ev);
    expect(r.status).toBe(200);
    await flush();
    return r.body;
  };
  const refund = (org: string, id: string, amountMinor?: number, idem?: string) => signed(c, P, 'POST', `${API}/payment-intents/${id}/refunds`, { orgId: org, amountMinor, reason: 'patient cancelled' }, idem);
  const balancedPerCurrency = async () => {
    const g = await c.prisma.ledgerEntry.groupBy({ by: ['currency'], _sum: { debitMinor: true, creditMinor: true } });
    for (const x of g) expect(x._sum.debitMinor).toBe(x._sum.creditMinor);
    return g;
  };
  const withDoc = (f: (d: PayControlPlaneDoc) => void) => { const d = baseDoc(); f(d); return d; };

  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });

  it('the product API is off by default and needs the product-key signature', async () => {
    delete process.env.KX_PAY_ORCHESTRATION;
    expect((await create('org_1', 1000)).status).toBe(404);
    process.env.KX_PAY_ORCHESTRATION = 'true';
    await c.http().post(`${API}/payment-intents`).send({}).expect(401);
    await activate(c, baseDoc());
    expect((await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'a1' }, amount: { amountMinor: 100, currency: 'EGP' } }, 'x')).status).toBe(400); // Idempotency-Key too short
  });

  it('A: a new provider is added by adapter + configuration only, and takes payments, refunds and webhooks', async () => {
    await activate(c, withDoc((d) => { d.providers = d.providers.filter((p) => p.id === 'paymob'); d.providerAccounts = d.providerAccounts.filter((a) => a.id === 'acct_paymob_eg'); d.merchants[0].accounts = [{ providerAccountId: 'acct_paymob_eg', status: 'ACTIVE' }]; }));
    const before = await create('org_1', 15000).expect(201);
    expect((await intent(before.body.id)).providerAccountId).toBe('acct_paymob_eg');
    // the change: register provider + account + merchant link, route to it first (approved by a second person); no product, booking, order or ledger change
    const vA = await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'eg_card', match: { country: 'EG' }, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; }));
    const r = await create('org_1', 20000).expect(201);
    expect(r.body).toMatchObject({ status: 'REQUIRES_ACTION', nextAction: { type: 'redirect', url: expect.stringContaining('synthetic.invalid') } });
    const p = await intent(r.body.id);
    expect(p).toMatchObject({ providerAccountId: 'acct_synth_eg', psp: 'synth' });
    expect(p.attempts[0]).toMatchObject({ providerId: 'synth', adapterVersion: '1.0.0', configVersion: vA, state: 'SUCCEEDED', routingDecisionId: expect.any(String) });
    await captured(p.id);
    expect((await signed(c, P, 'GET', `${API}/payment-intents/${p.id}?orgId=org_1`).expect(200)).body.status).toBe('SUCCEEDED');
    await refund('org_1', p.id, 5000).expect(201); await flush();
    expect(SyntheticPspAdapter.calls.map((x) => x.op)).toEqual(['checkout', 'refund']);
    await balancedPerCurrency();
  });

  it('B: switching providers is a configuration change; history stays with its original provider', async () => {
    await activate(c, baseDoc()); // paymob first by priority
    const a = (await create('org_1', 10000).expect(201)).body.id;
    expect((await intent(a)).providerAccountId).toBe('acct_paymob_eg');
    await captured(a);
    await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'switch', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; }));
    const b = (await create('org_1', 11000).expect(201)).body.id;
    expect((await intent(b)).providerAccountId).toBe('acct_synth_eg');
    await refund('org_1', a, 10000).expect(201); await flush();
    expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'refund')).toHaveLength(0); // the paymob payment is refunded at paymob, never at the new provider
    expect((await c.prisma.refund.findFirstOrThrow({ where: { paymentId: a } })).status).toBe('SETTLED');
  });

  it('C: a disabled provider takes no new payments, but its refunds, disputes and reconciliation still work', async () => {
    await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'route_all', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; }));
    const old = (await create('org_1', 30000).expect(201)).body.id;
    await captured(old);
    await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'route_all', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; d.providerAccounts[1].lifecycle = 'DISABLED'; }));
    const fresh = (await create('org_1', 12000).expect(201)).body.id;
    expect((await intent(fresh)).providerAccountId).toBe('acct_paymob_eg');
    await refund('org_1', old, 10000).expect(201); await flush();
    expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'refund')).toHaveLength(1);
    const p = await intent(old);
    const dv = JSON.stringify({ eventId: 'dsp1', type: 'dispute.opened', pspRef: p.pspRef, paymentId: p.id, disputeRef: 'cb_1', amountMinor: 5000, occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(dv)).send(dv).expect(200);
    expect(await c.prisma.paymentDispute.count({ where: { paymentId: old } })).toBe(1);
    expect((await c.get(PayService).reconcileDaily()).status).toBeDefined();
  });

  it('D: a synthetic second country (three-decimal currency) with an existing provider needs configuration only', async () => {
    await activate(c, withDoc((d) => {
      d.legalEntities.push({ id: 'le_kw', name: 'Synthetic test entity KW', country: 'KW' });
      d.providerAccounts.push(account('acct_synth_kw', 'synth', { legalEntityId: 'le_kw', countries: ['KW'], currencies: ['KWD'] }));
      d.countryProfiles.push({ country: 'KW', currencies: ['KWD'], defaultCurrency: 'KWD', settlementCurrencies: ['KWD'], methods: ['card'], timeZone: 'Asia/Kuwait', legalEntityIds: ['le_kw'], refundWindowDays: 90 });
      d.merchants.push({ id: 'm_kw', tenantRef: 'org_kw', product: P, country: 'KW', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'APPROVED', accounts: [{ providerAccountId: 'acct_synth_kw', status: 'ACTIVE' }] });
    }));
    const r = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_kw' }, subject: { type: 'appointment', id: 'kw1' }, amount: { amountMinor: 12_345, currency: 'KWD' }, method: 'card', country: 'KW' }).expect(201);
    const p = await intent(r.body.id);
    expect(p).toMatchObject({ providerAccountId: 'acct_synth_kw', currency: 'KWD', amountMinor: 12_345 });
    expect(SyntheticPspAdapter.calls[0].amountMinor).toBe(12_345); // 12.345 KWD in integer minor units (three decimals), never a float
    await captured(p.id);
    expect((await c.prisma.ledgerEntry.findMany({ where: { tx: { paymentId: p.id } } })).every((e) => e.currency === 'KWD')).toBe(true);
    const methods = await signed(c, P, 'GET', `${API}/methods?orgId=org_kw&country=KW&currency=KWD&amountMinor=1000`).expect(200);
    expect(methods.body.methods.map((m: { method: string }) => m.method)).toEqual(['card']);
    expect(JSON.stringify(methods.body)).not.toMatch(/synth|paymob/i); // no provider names without a branding requirement
  });

  it('E: two merchants in one country on different provider accounts are isolated (routing, data, ledger)', async () => {
    await activate(c, withDoc((d) => {
      d.providerAccounts.push(account('acct_synth_m2', 'synth', { ownership: 'MERCHANT', secretRefs: { apiKey: 'secret:/kiorly/test/merchant-two-synth-key' } }));
      d.merchants[0].accounts = [{ providerAccountId: 'acct_paymob_eg', status: 'ACTIVE' }];
      d.merchants.push({ id: 'm_org2', tenantRef: 'org_2', product: P, country: 'EG', operatingModel: 'STANDALONE', status: 'ACTIVE', kybStatus: 'APPROVED', accounts: [{ providerAccountId: 'acct_synth_m2', status: 'ACTIVE' }] });
    }));
    const a = (await create('org_1', 10000).expect(201)).body.id; const b = (await create('org_2', 20000).expect(201)).body.id;
    expect((await intent(a)).providerAccountId).toBe('acct_paymob_eg'); expect((await intent(b)).providerAccountId).toBe('acct_synth_m2');
    await signed(c, P, 'GET', `${API}/payment-intents/${a}?orgId=org_2`).expect(404); // never another tenant's payment
    await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_2', merchantId: 'm_org1' }, subject: { type: 'appointment', id: 'y1' }, amount: { amountMinor: 100, currency: 'EGP' } }).expect(403);
    await refund('org_2', a, 100).expect(404);
    await signed(c, 'kiorly-pharmacy', 'GET', `${API}/payment-intents/${a}?orgId=org_1`).expect(404); // another product cannot read it either
    await captured(a); await captured(b);
    const accts = (await c.prisma.ledgerEntry.findMany({ where: { tx: { paymentId: b } } })).map((e) => e.account);
    expect(accts.every((x) => x.startsWith('STANDALONE:m_org2:'))).toBe(true); // the merchant's own money never enters marketplace accounts
    expect(await c.prisma.ledgerEntry.count({ where: { account: { startsWith: 'HELD:org_2' } } })).toBe(0);
    const doc = (await c.get(PayControlPlaneService).inForce()).doc;
    expect(doc.providerAccounts.find((x) => x.id === 'acct_synth_m2')!.secretRefs.apiKey).not.toBe(doc.providerAccounts.find((x) => x.id === 'acct_paymob_eg')!.secretRefs.apiKey);
    await balancedPerCurrency();
  });

  it('F: an unknown outcome is never failed over; only the original provider resolves it; no double charge', async () => {
    await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'route_all', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; d.failoverPolicy = { version: 'fp-test-1', pairs: [{ from: 'acct_synth_eg', to: 'acct_paymob_eg' }] }; })); // W65 gap 3: failover happens only through an approved pair (default none)
    SyntheticPspAdapter.script.set('acct_synth_eg', ['timeout']);
    const r = await create('org_1', 15000).expect(201);
    expect(r.body).toMatchObject({ status: 'UNKNOWN', nextAction: { type: 'pending' } });
    let p = await intent(r.body.id);
    expect(p.attempts).toHaveLength(1);
    expect(p.attempts[0]).toMatchObject({ state: 'UNKNOWN', failureClass: 'UNKNOWN', providerAccountId: 'acct_synth_eg' });
    // a retry of the confirmation sends nothing anywhere
    await signed(c, P, 'POST', `${API}/payment-intents/${p.id}/confirm`, { orgId: 'org_1', method: 'card' }).expect(200);
    expect(await c.prisma.paymentAttempt.count({ where: { paymentId: p.id } })).toBe(1);
    // the provider still cannot tell: stays UNKNOWN
    expect(await c.get(PayOrchestratorService).resolveUnknown()).toMatchObject({ checked: 1, resolved: 0 });
    // the provider now reports the session it did create: resolved through the ORIGINAL account only
    SyntheticPspAdapter.state.set(p.id, { state: 'PENDING', pspRef: `syn_acct_synth_eg_${p.id}` });
    expect(await c.get(PayOrchestratorService).resolveUnknown()).toMatchObject({ resolved: 1 });
    p = await intent(p.id);
    expect(p).toMatchObject({ status: 'CREATED', pspRef: `syn_acct_synth_eg_${p.id}` });
    expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'status').every((x) => x.account === 'acct_synth_eg')).toBe(true);
    await captured(p.id); await captured(p.id); // a duplicate delivery
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
    // a definitive refusal BEFORE acting allows the next account; a decline does not
    SyntheticPspAdapter.script.set('acct_synth_eg', ['bad_request']);
    const f = await intent((await create('org_1', 16000).expect(201)).body.id);
    expect(f.attempts.map((x) => [x.providerAccountId, x.state, x.failureClass])).toEqual([['acct_synth_eg', 'FAILED', 'DEFINITIVE'], ['acct_paymob_eg', 'SUCCEEDED', null]]);
    SyntheticPspAdapter.script.set('acct_synth_eg', ['reject']);
    const d = await intent((await create('org_1', 17000).expect(201)).body.id);
    expect(d.status).toBe('FAILED'); expect(d.attempts).toHaveLength(1);
    // a 5xx may have acted: unknown, not failed over
    SyntheticPspAdapter.script.set('acct_synth_eg', ['unavailable']);
    const u = await intent((await create('org_1', 18000).expect(201)).body.id);
    expect(u.status).toBe('UNKNOWN'); expect(u.attempts).toHaveLength(1);
  });

  it('G: invalid or unsafe configuration is refused, the version in force keeps serving, kill switches need two people to lift', async () => {
    const v1 = await activate(c, baseDoc());
    const cp = c.get(PayControlPlaneService);
    const bad = withDoc((d) => { d.merchants[0].accounts.push({ providerAccountId: 'acct_ghost', status: 'ACTIVE' }); });
    await expect(cp.propose({ sub: 'super_a', roles: ['super_admin'] }, bad, { reason: 'adds a ghost account' })).rejects.toMatchObject({ response: { code: 'PAY_CONTROL_PLANE_INVALID' } });
    await expect(cp.propose({ sub: 'super_a', roles: ['super_admin'] }, withDoc((d) => { d.providerAccounts[0].secretRefs = { apiKey: ['sk', 'live', 'x'.repeat(24)].join('_') /* a raw-key-shaped value, built at runtime so no key-shaped literal is committed */ }; }), { reason: 'raw secret pasted' })).rejects.toBeTruthy();
    await expect(cp.propose({ sub: 'super_a', roles: ['super_admin'] }, withDoc((d) => { d.providerAccounts.push(account('acct_live', 'paymob', { environment: 'LIVE', lifecycle: 'CONFIGURED' })); }), { reason: 'live account without certification' })).resolves.toBeTruthy(); // registering is fine ...
    c.get(GrowthConfigService).invalidate();
    const pending = await c.prisma.growthConfigVersion.findFirstOrThrow({ where: { kind: 'PAY_CONTROL_PLANE', status: 'PENDING_APPROVAL' } });
    await expect(cp.approve({ sub: 'super_a', roles: ['super_admin'] }, pending.id)).rejects.toBeTruthy(); // ... the maker cannot approve
    await c.get(GrowthConfigService).reject({ sub: 'super_b', roles: ['super_admin'] }, pending.id, 'not now');
    const dry = await cp.dryRun(withDoc((d) => { d.providerAccounts.push(account('acct_live', 'paymob', { environment: 'LIVE', lifecycle: 'ACTIVE' })); }));
    expect(dry.valid).toBe(false); // ... but a LIVE account cannot be ACTIVE without certification and commercial approval
    expect((await cp.inForce()).version).toBe(v1);
    // nothing eligible: safe rejection, nothing sent
    await activate(c, withDoc((d) => { d.providerAccounts.forEach((a) => (a.lifecycle = 'SUSPENDED')); }));
    const none = await create('org_1', 1000);
    expect(none.status).toBe(422); expect(none.body.code).toBe('NO_ELIGIBLE_PROVIDER');
    expect(SyntheticPspAdapter.calls).toHaveLength(0);
    // rollback = a new version copying the old payload, through the same approval
    const back = await c.get(GrowthConfigService).rollback({ sub: 'super_a', roles: ['super_admin'] }, { kind: 'PAY_CONTROL_PLANE', scope: 'GLOBAL', scopeId: '', toVersion: v1, reason: 'restore eg-v1 after incident' });
    await c.get(GrowthConfigService).approve({ sub: 'super_b', roles: ['super_admin'] }, back.id);
    c.get(GrowthConfigService).invalidate();
    expect((await intent((await create('org_1', 1000).expect(201)).body.id)).providerAccountId).toBe('acct_paymob_eg');
    // kill switch: one person stops new payments on an account; lifting needs a different second person
    const ops = (s: string) => c.as(s, { roles: ['ops_admin'] });
    expect((await c.http().post('/api/v1/admin/payments/control-plane/kill-switches').set(await ops('ops_1')).send({ target: 'acct_paymob_eg', reason: 'provider incident INC-1 reported' }).expect(401)).body.code).toBe('STEP_UP_REQUIRED');
    const ks = await c.http().post('/api/v1/admin/payments/control-plane/kill-switches').set(await stepUp(c, 'ops_1', ['ops_admin'])).send({ target: 'acct_paymob_eg', reason: 'provider incident INC-1 reported' }).expect(201);
    expect((await intent((await create('org_1', 2000).expect(201)).body.id)).providerAccountId).toBe('acct_synth_eg');
    await c.http().post(`/api/v1/admin/payments/control-plane/kill-switches/${ks.body.id}/request-lift`).set(await ops('ops_1')).expect(200);
    await c.http().post(`/api/v1/admin/payments/control-plane/kill-switches/${ks.body.id}/lift`).set(await ops('ops_2')).expect(401); // a lift needs a fresh MFA step-up
    await c.http().post(`/api/v1/admin/payments/control-plane/kill-switches/${ks.body.id}/lift`).set(await stepUp(c, 'ops_1', ['ops_admin'])).expect(403);
    await c.http().post(`/api/v1/admin/payments/control-plane/kill-switches/${ks.body.id}/lift`).set(await stepUp(c, 'ops_2', ['ops_admin'])).expect(200);
    expect((await intent((await create('org_1', 3000).expect(201)).body.id)).providerAccountId).toBe('acct_paymob_eg');
    // last-known-good: a stored version that no longer validates is never applied
    const good = await cp.inForce();
    // stored versions are immutable (database trigger), so a bad stored document can only come from out-of-band tampering or a stricter validator in newer code: simulated here by a table owner
    await c.prisma.$executeRawUnsafe(`ALTER TABLE "GrowthConfigVersion" DISABLE TRIGGER growth_config_version_immutable`);
    await c.prisma.$executeRawUnsafe(`UPDATE "GrowthConfigVersion" SET payload = jsonb_set(payload, '{routing,defaultStrategy}', '"RANDOM"') WHERE id = '${good.versionId}'`);
    await c.prisma.$executeRawUnsafe(`ALTER TABLE "GrowthConfigVersion" ENABLE TRIGGER growth_config_version_immutable`);
    c.get(GrowthConfigService).invalidate();
    const lkg = await cp.inForce();
    expect(lkg).toMatchObject({ source: 'LAST_KNOWN_GOOD', version: good.version });
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.control_plane_invalid' } })).toBeGreaterThan(0);
  });

  it('H: payments, partial and concurrent refunds and duplicate events keep every currency balanced and idempotent', async () => {
    await activate(c, baseDoc());
    const ids: string[] = [];
    for (const amt of [10000, 25000, 9999]) { const id = (await create('org_1', amt).expect(201)).body.id; ids.push(id); await captured(id); }
    const k = 'refund-key-0001';
    await refund('org_1', ids[0], 4000, k).expect(201);
    expect((await refund('org_1', ids[0], 4000, k).expect(201)).body.id).toBe((await c.prisma.refund.findFirstOrThrow({ where: { paymentId: ids[0] } })).id); // same key, same refund
    await refund('org_1', ids[0], 7000).expect(400); // cumulative refunds never exceed the capture
    const par = await Promise.all(Array.from({ length: 5 }, (_, i) => refund('org_1', ids[1], 10000, `par-refund-${i}-xx`)));
    expect(par.filter((r) => r.status === 201)).toHaveLength(2);
    await flush();
    const p1 = await intent(ids[1]); expect(p1.refundedMinor).toBe(20000);
    await captured(ids[2]);
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${ids[2]}` } })).toBe(1);
    await balancedPerCurrency();
    const held = await c.prisma.ledgerEntry.aggregate({ where: { account: 'HELD:org_1' }, _sum: { debitMinor: true, creditMinor: true } });
    expect((held._sum.creditMinor ?? 0) - (held._sum.debitMinor ?? 0)).toBe(10000 + 25000 + 9999 - 4000 - 20000);
  });

  it('I: draining stops new payments but keeps refunds; retirement waits for obligations; history is preserved', async () => {
    const vI = await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'route_all', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; }));
    const old = (await create('org_1', 40000).expect(201)).body.id;
    await captured(old);
    const drain = withDoc((d) => { d.routing.rules = [{ id: 'route_all', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; d.providerAccounts[1].lifecycle = 'DRAINING'; });
    await activate(c, drain);
    expect((await intent((await create('org_1', 1000).expect(201)).body.id)).providerAccountId).toBe('acct_paymob_eg');
    const cp = c.get(PayControlPlaneService);
    // an open refund is an obligation: retirement refused
    const ref = await c.get(PayService).refund(old, { reason: 'x', amountMinor: 1000, idempotencyKey: 'drain-refund-1' });
    expect(ref.status).toBe('REQUESTED');
    const disabled = withDoc((d) => { d.routing.rules = drain.routing.rules; d.providerAccounts[1].lifecycle = 'DISABLED'; });
    await activate(c, disabled);
    const retire = withDoc((d) => { d.routing.rules = drain.routing.rules; d.providerAccounts[1].lifecycle = 'RETIRED'; });
    const blocked = await cp.dryRun(retire);
    expect(blocked.valid).toBe(false); expect(blocked.errors.join()).toContain('openRefunds=1');
    await flush(); // the refund settles at the ORIGINAL provider, which is DISABLED but still serves refunds
    expect((await c.prisma.refund.findUniqueOrThrow({ where: { id: ref.id } })).status).toBe('SETTLED');
    expect((await cp.dryRun(retire)).valid).toBe(true);
    await activate(c, retire);
    await expect(c.get(PayService).refund(old, { reason: 'late', amountMinor: 1000, idempotencyKey: 'late-refund-1' }).then(() => flush())).resolves.toBeUndefined();
    expect((await c.prisma.refund.findFirstOrThrow({ where: { idempotencyKey: 'late-refund-1' } })).status).toBe('REQUESTED'); // a retired account refuses new provider calls: the refund waits for ops (another way to pay back)
    // removal is refused: history keeps the reference
    await expect(cp.propose({ sub: 'super_a', roles: ['super_admin'] }, withDoc((d) => { d.providerAccounts = d.providerAccounts.filter((a) => a.id !== 'acct_synth_eg'); d.merchants[0].accounts = d.merchants[0].accounts.filter((a) => a.providerAccountId !== 'acct_synth_eg'); }), { reason: 'try to delete it' })).rejects.toBeTruthy();
    const hist = await intent(old);
    expect(hist.attempts[0]).toMatchObject({ providerAccountId: 'acct_synth_eg', providerId: 'synth', configVersion: vI });
    await expect(c.prisma.paymentAttempt.update({ where: { id: hist.attempts[0].id }, data: { providerAccountId: 'acct_paymob_eg' } })).rejects.toThrow(/HISTORY_FIXED/);
    await expect(c.prisma.paymentAttempt.delete({ where: { id: hist.attempts[0].id } })).rejects.toThrow(/HISTORY_FIXED/);
    // late webhooks of a retired account are still recorded
    const dv = JSON.stringify({ eventId: 'late_dsp', type: 'dispute.opened', pspRef: hist.pspRef, paymentId: old, disputeRef: 'cb_late', amountMinor: 1000, occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(dv)).send(dv).expect(200);
  });
});
