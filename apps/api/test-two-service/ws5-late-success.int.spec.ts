import { createCtx, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { activate, baseDoc } from '../test/pay-orchestration-fixtures';

/**
 * WS5 (mandate section 32), the cases that cross the two services. The other four cases of the original file (pharmacy and lab closed orders on the sandbox PSP, the live-booking deposit
 * and the sandbox payment page CSP) run in-process in kiorly-provider-services (apps/api/test/ws5-late-success.int.spec.ts, green in its main run). Here the order is made and cancelled
 * through the HTTP routes, the payment configuration goes in through the provider's own control-plane routes, and the refund is read from the provider's own records.
 */
describe('WS5 late success: closed orders and bookings are refunded, never fulfilled', () => {
  let c: TestCtx; let auth: { Authorization: string }; let admin: { Authorization: string };
  const ph = new FakePartner('pharmacy');
  beforeAll(async () => { await ph.start(); c = await createCtx(); });
  afterAll(async () => { await c.close(); await ph.stop(); });
  beforeEach(async () => {
    await c.reset(); ph.reset();
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    await c.http().put('/api/v1/admin/flags/kiorly.pharmacy_orders/gate').set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  });
  const until = async <T>(f: () => Promise<T>, ok: (v: T) => boolean) => { let v = await f(); for (let i = 0; i < 60 && !ok(v); i++) { await new Promise((r) => setTimeout(r, 250)); v = await f(); } return v; }; // the provider's own outbox delivers on its timer

  it('pharmacy, orchestrated (bound, purpose kept): cancelled while open, then the synthetic provider charged: refunded in full once at the same provider', async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.KX_PAY_MARKETPLACE_ORCHESTRATED = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    try {
      SyntheticPspAdapter.reset();
      const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }] as never;
      d.merchants.push({ id: 'm_ph1', tenantRef: 'ph:ph_1', product: 'kiorly', country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] } as never);
      await activate(c, d);
      await c.http().put('/api/v1/pharmacy/cart').set(auth).send({ pharmacyId: 'ph_1', items: [{ sku: 'PARA500', qty: 2 }] }).expect(200);
      await c.http().put('/api/v1/pharmacy/cart/delivery').set(auth).send({ method: 'PICKUP' }).expect(200);
      const o = (await c.http().post('/api/v1/pharmacy/orders').set(auth).send({}).expect(201)).body;
      const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: o.payment.paymentId } });
      expect(p).toMatchObject({ purpose: 'PHARMACY', product: 'kiorly', providerAccountId: 'acct_synth_eg' });
      await c.http().post(`/api/v1/pharmacy/orders/${o.id}/cancel`).set(auth).expect(200); // the payment is still open: it is marked FAILED and the order is cancelled
      const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
      await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
      const refunds = await until(() => c.prisma.refund.findMany({ where: { paymentId: p.id } }), (r) => r.length >= 1 && r.every((x) => x.status === 'SETTLED'));
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ amountMinor: p.amountMinor, status: 'SETTLED' });
      expect(refunds[0].pspRefundRef).toBeTruthy(); // the synthetic provider ran in the provider process: its refund call is read from the provider's own record (one refund, settled at the payment's own account)
      expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).providerAccountId).toBe('acct_synth_eg');
      expect((await c.prisma.pharmacyOrder.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('CANCELLED');
      expect(ph.callsTo('POST', '/orders')).toHaveLength(0); // never sent to the pharmacy
    } finally { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PAY_MARKETPLACE_ORCHESTRATED; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; }
  });
});
