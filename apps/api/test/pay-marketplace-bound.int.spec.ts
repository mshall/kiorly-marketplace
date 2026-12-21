import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { PayOrchestratorService, type SubjectEvent } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, baseDoc } from './pay-orchestration-fixtures';

/** WS2 for close-platform (WS5): Kiorly marketplace deposits and orders keep their purpose and legacy accounting; only the provider step is orchestrated. SIMULATED. */
describe('Kiorly Pay purpose-bound marketplace payments', () => {
  let c: TestCtx;
  const flush = async () => { for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200); };
  const seen: SubjectEvent[] = [];
  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.KX_PAY_MARKETPLACE_ORCHESTRATED = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    c = await createCtx();
    const orch = c.get(PayOrchestratorService);
    orch.onSubjectEvent('BOOKING_DEPOSIT', async (e) => { seen.push(e); });
    orch.onSubjectEvent('PHARMACY_ORDER', async (e) => { seen.push(e); });
  });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PAY_MARKETPLACE_ORCHESTRATED; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); seen.length = 0; });
  const doc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }]; d.merchants.push({ id: 'm_kx_cl1', tenantRef: 'cl_1', product: 'kiorly', country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'APPROVED', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] }); d.merchants.push({ id: 'm_kx_ph1', tenantRef: 'ph:ph_1', product: 'kiorly', country: 'EG', operatingModel: 'MARKETPLACE', status: 'ACTIVE', kybStatus: 'APPROVED', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] }); return d; };
  const capture = async (id: string) => {
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id } });
    const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: p.currency, occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
    await flush();
  };

  it('a booking deposit keeps purpose DEPOSIT and the legacy HELD ledger, is routed with an attempt, refunds at its own account, and tells the fulfilment hook once per state', async () => {
    await activate(c, doc());
    const pay = c.get(PayService);
    const p = await pay.createDepositIntent({ bookingId: 'bk_kx1', sub: 'sub_amira', clinicId: 'cl_1', amountMinor: 15000, currency: 'EGP' });
    expect(p).toMatchObject({ purpose: 'DEPOSIT', bookingId: 'bk_kx1', sub: 'sub_amira', product: 'kiorly', operatingModel: 'MARKETPLACE', providerAccountId: 'acct_synth_eg', status: 'CREATED' });
    expect(p.nextAction).toMatchObject({ type: 'redirect' });
    expect((await pay.createDepositIntent({ bookingId: 'bk_kx1', sub: 'sub_amira', clinicId: 'cl_1', amountMinor: 15000, currency: 'EGP' })).id).toBe(p.id); // one per booking
    await capture(p.id);
    const held = await c.prisma.ledgerEntry.aggregate({ where: { account: 'HELD:cl_1' }, _sum: { creditMinor: true } });
    expect(held._sum.creditMinor).toBe(15000); // the marketplace book, exactly as before
    expect(await c.prisma.outboxEvent.count({ where: { type: 'kiorly.deposit_paid', aggregateId: p.id } })).toBe(1); // legacy fulfilment kept
    expect(seen.map((e) => `${e.subjectId}:${e.state}`)).toEqual(['bk_kx1:REQUIRES_ACTION', 'bk_kx1:SUCCEEDED']);
    expect(seen[1]).toMatchObject({ purpose: 'DEPOSIT', bookingId: 'bk_kx1', previousState: 'REQUIRES_ACTION' });
    await pay.refundForBooking('bk_kx1', 'CLINIC_CANCELLED'); await flush();
    expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'refund')).toHaveLength(1);
    expect((await c.prisma.refund.findFirstOrThrow()).status).toBe('SETTLED');
  });

  it('a pharmacy order keeps purpose PHARMACY; a late success after a failure reaches the hook; an org without a marketplace merchant keeps the legacy PSP path', async () => {
    await activate(c, doc());
    const pay = c.get(PayService);
    const o = await pay.createOrderIntent({ orderRef: 'ph_9', purpose: 'PHARMACY', sub: 'sub_amira', partnerId: 'ph:ph_1', amountMinor: 8000, currency: 'EGP' }); // the partner ledger owner form ph:<pharmacyId> (WS5 finding)
    expect(o).toMatchObject({ purpose: 'PHARMACY', orderRef: 'ph_9', clinicId: 'ph:ph_1', product: 'kiorly', providerAccountId: 'acct_synth_eg' });
    const fe = JSON.stringify({ eventId: 'f_ph9', type: 'payment.failed', pspRef: o.pspRef, paymentId: o.id, amountMinor: 8000, occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(fe)).send(fe).expect(200);
    await flush();
    await capture(o.id); // the provider charged after all: a late success
    expect(seen.filter((e) => e.subjectId === 'ph_9').map((e) => e.state)).toEqual(['REQUIRES_ACTION', 'FAILED', 'SUCCEEDED']);
    expect(seen.find((e) => e.subjectId === 'ph_9' && e.state === 'SUCCEEDED')?.previousState).toBe('FAILED');
    const legacy = await pay.createDepositIntent({ bookingId: 'bk_other', sub: 'sub_x', clinicId: 'cl_without_merchant', amountMinor: 1000, currency: 'EGP' });
    expect(legacy).toMatchObject({ purpose: 'DEPOSIT', product: null, providerAccountId: null });
  });
});
