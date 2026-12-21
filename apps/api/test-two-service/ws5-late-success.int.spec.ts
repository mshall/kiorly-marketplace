import { createCtx, TestCtx } from '../test/harness';
import { FakePartner } from '../test/fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PharmacyService } from '../src/pharmacy/pharmacy.service';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, baseDoc } from '../test/pay-orchestration-fixtures';

/**
 * WS5 (mandate section 32): late successes and closed reservations are handled safely. A provider may still charge after the order or booking was closed
 * (cancelled while waiting for payment, rejected, hold expired). Money taken for something that no longer exists is refunded in full, once; nothing is fulfilled.
 * Today's path (sandbox PSP): pharmacy and lab orders cannot bind to the orchestrator yet (the control plane refuses a ph:/lab: tenant reference; reported to WS2).
 * The fix sits in the order payment handlers, so it covers both paths.
 */
describe('WS5 late success: closed orders and bookings are refunded, never fulfilled', () => {
  let c: TestCtx;
  const flush = async () => { for (let i = 0; i < 6; i++) await c.get(OutboxService).processBatch(200); };
  const lab = new FakePartner('lab'); // the paid booking is handed to this lab, never to whatever listens on the dev default port
  beforeAll(async () => { await lab.start(); c = await createCtx(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  beforeEach(async () => { await c.reset(); lab.reset(); });
  const webhook = async (_type: 'payment.captured', id: string) => { await c.http().post(`/api/v1/pay/fake-checkout/${id}/complete`).send({ outcome: 'pay' }).expect(200); await flush(); };

  it('pharmacy: the order was cancelled while waiting for payment, then the provider charged: full refund once, the order stays cancelled and is never sent to the pharmacy', async () => {
    const pay = c.get(PayService);
    await c.prisma.pharmacyOrder.create({ data: { id: 'kx_ph_late1', sub: 'sub_amira', pharmacyId: 'ph_1', status: 'PENDING_PAYMENT', items: [], subtotalMinor: 8000, totalMinor: 8000, deliveryMethod: 'PICKUP' } as never });
    const p = await pay.createOrderIntent({ orderRef: 'kx_ph_late1', purpose: 'PHARMACY', sub: 'sub_amira', partnerId: 'ph:ph_1', amountMinor: 8000, currency: 'EGP' });
    await c.prisma.pharmacyOrder.update({ where: { id: 'kx_ph_late1' }, data: { paymentId: p.id } });
    await pay.refundOrder(p.id, 'CANCELLED'); // what the patient's cancel does while the payment is open: the payment is marked FAILED
    await c.prisma.pharmacyOrder.update({ where: { id: 'kx_ph_late1' }, data: { status: 'CANCELLED' } });
    await webhook('payment.captured', p.id); // the provider charged after all
    const refunds = await c.prisma.refund.findMany({ where: { paymentId: p.id } });
    expect(refunds).toHaveLength(1);
    expect(refunds[0].amountMinor).toBe(8000);
    expect((await c.prisma.pharmacyOrder.findUniqueOrThrow({ where: { id: 'kx_ph_late1' } })).status).toBe('CANCELLED');
    await c.get(PharmacyService).onPaid('kx_ph_late1'); // the outbox retries a handler: a second delivery refunds nothing more
    expect(await c.prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
    expect(await c.prisma.auditLog.count({ where: { action: 'pharmacy.payment_for_closed_order', resourceId: 'kx_ph_late1' } })).toBe(1);
  });

  it('lab: a payment captured for a booking already rejected is refunded in full once; a booking still waiting for payment is paid normally', async () => {
    const pay = c.get(PayService);
    const mk = (id: string, status: string) => c.prisma.labBooking.create({ data: { id, sub: 'sub_amira', labId: 'lab_1', tests: [{ code: 'CBC', name: 'Complete blood count', priceMinor: 5000 }], collectionType: 'WALK_IN', slotStartsAt: new Date(Date.now() + 86400_000), slotEndsAt: new Date(Date.now() + 90000_000), status, subtotalMinor: 5000, totalMinor: 5000 } as never });
    await mk('kx_lb_late1', 'PENDING_PAYMENT'); await mk('kx_lb_ok1', 'PENDING_PAYMENT');
    const late = await pay.createOrderIntent({ orderRef: 'kx_lb_late1', purpose: 'LAB', sub: 'sub_amira', partnerId: 'lab:lab_1', amountMinor: 5000, currency: 'EGP' });
    const ok = await pay.createOrderIntent({ orderRef: 'kx_lb_ok1', purpose: 'LAB', sub: 'sub_amira', partnerId: 'lab:lab_1', amountMinor: 5000, currency: 'EGP' });
    await c.prisma.labBooking.update({ where: { id: 'kx_lb_late1' }, data: { status: 'REJECTED', paymentId: late.id } as never });
    await c.prisma.labBooking.update({ where: { id: 'kx_lb_ok1' }, data: { paymentId: ok.id } as never });
    await webhook('payment.captured', late.id);
    await webhook('payment.captured', ok.id);
    expect(await c.prisma.refund.count({ where: { paymentId: late.id } })).toBe(1);
    expect((await c.prisma.labBooking.findUniqueOrThrow({ where: { id: 'kx_lb_late1' } })).status).toBe('REJECTED');
    expect(await c.prisma.refund.count({ where: { paymentId: ok.id } })).toBe(0);
    expect(await c.prisma.labBooking.findUniqueOrThrow({ where: { id: 'kx_lb_ok1' } })).toMatchObject({ status: 'SUBMITTED', partnerOrderId: expect.any(String), rejectionReason: null }); // paid, then handed on as before
    expect(lab.calls.filter((x) => x.method === 'POST' && x.path === '/orders').map((x) => x.body.sourceRef)).toEqual(['kx_lb_ok1']); // the rejected booking is never sent to the lab
    expect(lab.contractViolations).toEqual([]);
  });

  it('pharmacy, orchestrated (bound, purpose kept): cancelled while open, then the synthetic provider charged: refunded in full once at the same provider', async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.KX_PAY_MARKETPLACE_ORCHESTRATED = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    try {
      SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate();
      const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }] as never;
      d.merchants.push({ id: 'm_ph1', tenantRef: 'ph:ph_1', product: 'kiorly', country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] } as never);
      await activate(c, d);
      const pay = c.get(PayService);
      await c.prisma.pharmacyOrder.create({ data: { id: 'kx_ph_late2', sub: 'sub_amira', pharmacyId: 'ph_1', status: 'PENDING_PAYMENT', items: [], subtotalMinor: 6000, totalMinor: 6000, deliveryMethod: 'PICKUP' } as never });
      const p = await pay.createOrderIntent({ orderRef: 'kx_ph_late2', purpose: 'PHARMACY', sub: 'sub_amira', partnerId: 'ph:ph_1', amountMinor: 6000, currency: 'EGP' });
      expect(p).toMatchObject({ purpose: 'PHARMACY', product: 'kiorly', providerAccountId: 'acct_synth_eg' });
      await c.prisma.pharmacyOrder.update({ where: { id: 'kx_ph_late2' }, data: { paymentId: p.id } });
      await pay.refundOrder(p.id, 'CANCELLED');
      await c.prisma.pharmacyOrder.update({ where: { id: 'kx_ph_late2' }, data: { status: 'CANCELLED' } });
      const fresh = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } });
      const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: fresh.pspRef, paymentId: p.id, amountMinor: 6000, currency: 'EGP', occurredAt: new Date().toISOString() });
      await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
      await flush();
      expect(await c.prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
      expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'refund')).toHaveLength(1); // the payment's own provider account
      expect((await c.prisma.pharmacyOrder.findUniqueOrThrow({ where: { id: 'kx_ph_late2' } })).status).toBe('CANCELLED');
    } finally { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PAY_MARKETPLACE_ORCHESTRATED; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; }
  });

  it('booking deposit, orchestrated: the booking expired before a late capture: refunded once, and the Clinic is NOT told a deposit was paid (XP-PAY-O1)', async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.KX_PAY_MARKETPLACE_ORCHESTRATED = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    try {
      SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate();
      const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }] as never;
      d.merchants.push({ id: 'm_cl9', tenantRef: 'cl_9', product: 'kiorly', country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] } as never);
      await activate(c, d);
      const start = new Date(Date.now() + 2 * 86400_000);
      await c.prisma.bookingIntent.create({ data: { id: 'kx_bk_late1', sub: 'sub_amira', providerId: 'lst_x', clinicId: 'cl_9', clinicianId: 'dr_x', typeId: 'typ_x', startsAt: start, endsAt: new Date(start.getTime() + 1800_000), status: 'PENDING_CLINIC', depositStatus: 'REQUIRED', depositAmountMinor: 5000, currency: 'EGP' } as never });
      const p = await c.get(PayService).createDepositIntent({ bookingId: 'kx_bk_late1', sub: 'sub_amira', clinicId: 'cl_9', amountMinor: 5000, currency: 'EGP' });
      expect(p).toMatchObject({ purpose: 'DEPOSIT', product: 'kiorly' });
      await c.prisma.bookingIntent.update({ where: { id: 'kx_bk_late1' }, data: { status: 'EXPIRED', terminalAt: new Date(Date.now() - 1000) } }); // the Clinic's confirmation timeout (as BookingService.move records it)
      await c.get(PayService).refundForBooking('kx_bk_late1', 'BOOKING_EXPIRED'); // what expiry does to an open deposit: the payment is marked FAILED
      const fresh = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } });
      const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: fresh.pspRef, paymentId: p.id, amountMinor: 5000, currency: 'EGP', occurredAt: new Date().toISOString() });
      await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
      await flush();
      expect(await c.prisma.refund.count({ where: { paymentId: p.id } })).toBe(1); // money back once (unchanged)
      expect(c.kiorly.calls.filter((x) => x.path.endsWith('/deposit-paid'))).toHaveLength(0); // the Clinic is not told a deposit was paid for a dead booking
      expect(await c.prisma.auditLog.count({ where: { action: 'pay.deposit_paid_not_sent_inactive_booking', resourceId: p.id } })).toBe(1);
    } finally { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PAY_MARKETPLACE_ORCHESTRATED; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; }
  });

  it('booking deposit captured while the booking was live, then cancelled before the Clinic was told: deposit_paid is still sent (its refund or forfeit needs the deposit)', async () => {
    const start = new Date(Date.now() + 2 * 86400_000);
    await c.prisma.bookingIntent.create({ data: { id: 'kx_bk_live1', sub: 'sub_amira', providerId: 'lst_x', clinicId: 'cl_9', clinicianId: 'dr_x', typeId: 'typ_x', startsAt: start, endsAt: new Date(start.getTime() + 1800_000), status: 'CONFIRMED', depositStatus: 'REQUIRED', depositAmountMinor: 5000, currency: 'EGP' } as never });
    const p = await c.get(PayService).createDepositIntent({ bookingId: 'kx_bk_live1', sub: 'sub_amira', clinicId: 'cl_9', amountMinor: 5000, currency: 'EGP' });
    await c.http().post(`/api/v1/pay/fake-checkout/${p.id}/complete`).send({ outcome: 'pay' }).expect(200); // captured now, outbox not yet delivered
    await c.prisma.bookingIntent.update({ where: { id: 'kx_bk_live1' }, data: { status: 'CANCELLED', terminalAt: new Date(Date.now() + 1000) } }); // cancelled after the capture
    await flush();
    expect(c.kiorly.calls.filter((x) => x.path === '/bookings/kx_bk_live1/deposit-paid')).toHaveLength(1);
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.deposit_paid_not_sent_inactive_booking' } })).toBe(0);
  });

  it('the sandbox payment page runs no script (Kiorly Pay threat 5): its Content-Security-Policy forbids every script and lets the form post only to this API or a local return', async () => {
    const pay = c.get(PayService);
    await c.prisma.pharmacyOrder.create({ data: { id: 'kx_ph_csp1', sub: 'sub_amira', pharmacyId: 'ph_1', status: 'PENDING_PAYMENT', items: [], subtotalMinor: 100, totalMinor: 100, deliveryMethod: 'PICKUP' } as never });
    const p = await pay.createOrderIntent({ orderRef: 'kx_ph_csp1', purpose: 'PHARMACY', sub: 'sub_amira', partnerId: 'ph:ph_1', amountMinor: 100, currency: 'EGP' });
    const r = await c.http().get(`/api/v1/pay/fake-checkout/${p.id}`).expect(200);
    expect(r.headers['content-security-policy']).toMatch(/script-src 'none'/);
    expect(r.headers['content-security-policy']).toMatch(/form-action 'self' /);
    expect(r.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(r.text).not.toMatch(/<script/i);
  });
});
