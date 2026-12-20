import { createCtx, TestCtx } from './harness';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { PayOrchestratorService } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
import { GrowthConfigService } from '../src/growth/growth-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { activate, baseDoc } from './pay-orchestration-fixtures';

/**
 * WS5, patient side of Kiorly Pay (SIMULATED: synthetic provider only). Own payment view with its checkout action, capability-driven methods without provider
 * names, confirm with a method family (safe to repeat, never a second session), own saved methods (list, revoke), own refund status. Flag KX_PAY_ORCHESTRATION.
 */
describe('patient-pay: me/payments, me/saved-methods, me/refunds (WS5)', () => {
  let c: TestCtx;
  let me: { Authorization: string }; let other: { Authorization: string };
  const P = 'kiorex';
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.close(); });
  beforeEach(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true';
    await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate();
    me = await c.as('sub_amira'); other = await c.as('sub_other');
  });
  /** The marketplace merchant of one partner (tenantRef = the partner, as the legacy clinicId), synthetic account only. */
  const doc = () => {
    const d = baseDoc();
    d.merchants.push({ id: 'm_kx_cl1', tenantRef: 'cl_1', product: P, country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] } as never);
    return d;
  };
  const payment = async (sub = 'sub_amira', key = 'kx-pay-0001') => {
    const p = await c.get(PayOrchestratorService).create({ product: P, tenantRef: 'cl_1', subject: { type: 'BOOKING_DEPOSIT', id: 'bk_1' }, amountMinor: 15000, currency: 'EGP', idempotencyKey: key, requestHash: key });
    await c.prisma.paymentIntent.update({ where: { id: p.id }, data: { sub } });
    return p.id;
  };
  const http = () => c.http();

  it('flag off: every route answers 403 FEATURE_DISABLED with the flag key; today\'s pay routes are untouched', async () => {
    delete process.env.KX_PAY_ORCHESTRATION;
    for (const path of ['/api/v1/me/payments/pay_x', '/api/v1/me/payments/pay_x/methods', '/api/v1/me/saved-methods', '/api/v1/me/refunds']) {
      expect((await http().get(path).set(me).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'KX_PAY_ORCHESTRATION' });
    }
    expect((await http().post('/api/v1/me/payments/pay_x/confirm').set(me).send({ method: 'card' }).expect(403)).body.code).toBe('FEATURE_DISABLED');
  });

  it('own payment: methods without provider names, an unavailable method refused, confirm gives one redirect session (repeat-safe); another patient gets 404', async () => {
    await activate(c, doc());
    const id = await payment();
    const v = (await http().get(`/api/v1/me/payments/${id}`).set(me).expect(200)).body;
    expect(v).toMatchObject({ id, orchestrated: true, state: 'REQUIRES_METHOD', nextAction: { type: 'none' }, amount: { amountMinor: 15000, currency: 'EGP' }, subject: { kind: 'BOOKING_DEPOSIT', id: 'bk_1' } });
    expect((await http().get(`/api/v1/me/payments/${id}`).set(other).expect(404)).body.code).toBe('PAYMENT_NOT_FOUND');
    expect((await http().get(`/api/v1/me/payments/${id}/methods`).set(other).expect(404)).body.code).toBe('PAYMENT_NOT_FOUND');

    const m = (await http().get(`/api/v1/me/payments/${id}/methods`).set(me).expect(200)).body;
    expect(m.methods.map((x: { method: string }) => x.method).sort()).toEqual(['card', 'wallet']);
    expect(JSON.stringify(m)).not.toMatch(/synth|paymob|acct_/i); // capability-driven, no provider in a generic flow

    expect((await http().post(`/api/v1/me/payments/${id}/confirm`).set(me).send({ method: 'qr' }).expect(400)).body.code).toBe('METHOD_NOT_AVAILABLE');
    expect((await http().post(`/api/v1/me/payments/${id}/confirm`).set(me).send({ method: 'nope' }).expect(400)).status).toBe(400);
    expect((await http().post(`/api/v1/me/payments/${id}/confirm`).set(other).send({ method: 'card' }).expect(404)).body.code).toBe('PAYMENT_NOT_FOUND');

    const a = (await http().post(`/api/v1/me/payments/${id}/confirm`).set(me).send({ method: 'card' }).expect(200)).body;
    expect(a).toMatchObject({ state: 'REQUIRES_ACTION', method: 'card', nextAction: { type: 'redirect' } });
    const b = (await http().post(`/api/v1/me/payments/${id}/confirm`).set(me).send({ method: 'card' }).expect(200)).body;
    expect(b.nextAction).toEqual(a.nextAction);
    expect(await c.prisma.paymentAttempt.count({ where: { paymentId: id, operation: 'CREATE_SESSION' } })).toBe(1);
    expect((await http().get(`/api/v1/me/payments/${id}/methods`).set(me).expect(200)).body.methods).toEqual([]); // a session exists: nothing more to choose

    // the redirect return proves nothing: the state stays REQUIRES_ACTION until a verified event or an inquiry changes it
    expect((await http().get(`/api/v1/me/payments/${id}`).set(me).expect(200)).body.state).toBe('REQUIRES_ACTION');
  });

  it('a payment from today\'s checkout (not orchestrated) is shown with its redirect but cannot be confirmed here', async () => {
    await c.prisma.paymentIntent.create({ data: { id: 'pay_legacy_1', sub: 'sub_amira', clinicId: 'cl_1', amountMinor: 9000, currency: 'EGP', psp: 'fake', checkoutUrl: 'https://example.test/checkout', bookingId: 'bk_9' } });
    const v = (await http().get('/api/v1/me/payments/pay_legacy_1').set(me).expect(200)).body;
    expect(v).toMatchObject({ orchestrated: false, state: 'REQUIRES_ACTION', nextAction: { type: 'redirect', url: 'https://example.test/checkout' }, subject: { kind: 'BOOKING_DEPOSIT', id: 'bk_9' } });
    expect((await http().get('/api/v1/me/payments/pay_legacy_1/methods').set(me).expect(200)).body.methods).toEqual([]);
    expect((await http().post('/api/v1/me/payments/pay_legacy_1/confirm').set(me).send({ method: 'card' }).expect(400)).body.code).toBe('NOT_ORCHESTRATED');
  });

  it('a marketplace deposit bound to the orchestrator (purpose kept) shows its stored checkout action and its booking; nothing to choose once the session exists', async () => {
    process.env.KX_PAY_MARKETPLACE_ORCHESTRATED = 'true';
    try {
      await activate(c, doc());
      const p = await c.get(PayService).createDepositIntent({ bookingId: 'bk_bound_1', sub: 'sub_amira', clinicId: 'cl_1', amountMinor: 15000, currency: 'EGP' });
      expect(p).toMatchObject({ purpose: 'DEPOSIT', product: 'kiorex' });
      const v = (await http().get(`/api/v1/me/payments/${p.id}`).set(me).expect(200)).body;
      expect(v).toMatchObject({ orchestrated: true, state: 'REQUIRES_ACTION', nextAction: { type: 'redirect' }, subject: { kind: 'BOOKING_DEPOSIT', id: 'bk_bound_1' } });
      expect((await http().get(`/api/v1/me/payments/${p.id}/methods`).set(me).expect(200)).body.methods).toEqual([]);
      expect((await http().get(`/api/v1/me/payments/${p.id}`).set(other).expect(404)).body.code).toBe('PAYMENT_NOT_FOUND');
    } finally { delete process.env.KX_PAY_MARKETPLACE_ORCHESTRATED; }
  });

  it('saved methods: own patient tokens only, never the provider token; another patient cannot revoke; a revoked method disappears', async () => {
    await activate(c, doc());
    const orch = c.get(PayOrchestratorService);
    const t = await orch.registerToken({ ownerKind: 'PATIENT', ownerRef: 'sub_amira', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_secret_1', brand: 'VISA', last4: '4242', expMonth: 12, expYear: 2030 });
    await orch.registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'sub_amira', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_org_1' }); // same ref, not a patient token
    const list = (await http().get('/api/v1/me/saved-methods').set(me).expect(200)).body;
    expect(list.savedMethods).toEqual([expect.objectContaining({ id: t.id, brand: 'VISA', last4: '4242', expMonth: 12, expYear: 2030, status: 'ACTIVE' })]);
    expect(JSON.stringify(list)).not.toMatch(/syn_token|acct_synth/);
    expect((await http().get('/api/v1/me/saved-methods').set(other).expect(200)).body.savedMethods).toEqual([]);
    expect((await http().post(`/api/v1/me/saved-methods/${t.id}/revoke`).set(other).expect(404)).body.code).toBe('SAVED_METHOD_NOT_FOUND');
    expect((await http().post(`/api/v1/me/saved-methods/${t.id}/revoke`).set(me).expect(200)).body).toEqual({ id: t.id, status: 'REVOKED' });
    expect((await http().get('/api/v1/me/saved-methods').set(me).expect(200)).body.savedMethods).toEqual([]);
    expect((await c.prisma.paymentMethodToken.findUniqueOrThrow({ where: { id: t.id } })).revokedBy).toBe('patient:sub_amira');
  });

  it('refund status: own refunds with their status and what they were for; another patient sees none', async () => {
    await activate(c, doc());
    const id = await payment();
    await c.prisma.paymentIntent.update({ where: { id }, data: { status: 'PARTIALLY_REFUNDED', refundedMinor: 5000 } });
    await c.prisma.refund.create({ data: { id: 'rf_1', paymentId: id, amountMinor: 5000, reason: 'cancelled by clinic', status: 'REQUESTED', idempotencyKey: 'rf-key-1' } });
    await c.prisma.refund.create({ data: { id: 'rf_2', paymentId: id, amountMinor: 2000, reason: 'fee correction', status: 'SETTLED', idempotencyKey: 'rf-key-2', settledAt: new Date() } });
    const r = (await http().get('/api/v1/me/refunds').set(me).expect(200)).body.refunds;
    expect(r).toHaveLength(2);
    expect(r).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'rf_1', paymentId: id, amountMinor: 5000, currency: 'EGP', status: 'REQUESTED', settledAt: null, subject: { kind: 'BOOKING_DEPOSIT', id: 'bk_1' } }), expect.objectContaining({ id: 'rf_2', status: 'SETTLED' })]));
    expect(JSON.stringify(r)).not.toContain('cancelled by clinic'); // internal reasons stay internal
    expect((await http().get('/api/v1/me/refunds').set(other).expect(200)).body.refunds).toEqual([]);
    const v = (await http().get(`/api/v1/me/payments/${id}`).set(me).expect(200)).body;
    expect(v).toMatchObject({ state: 'PARTIALLY_REFUNDED', refundedMinor: 5000 });
    expect(v.refunds).toHaveLength(2);
  });
});
