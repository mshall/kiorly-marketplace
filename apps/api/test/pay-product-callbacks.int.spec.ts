import { verifyWebhook } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { __resetPaySecrets } from '@kiorly/platform/pay/pay-secrets';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/** WS2 product callbacks: contract events PaymentIntentStatusChanged / PaymentRefundStatusChanged, queued with the state change, signed delivery, retried on failure. */
describe('Kiorly Pay product callbacks', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const flush = async () => { for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200); };
  const sent: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  let answer = 200; const orig = globalThis.fetch;
  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; process.env.KX_TEST_PAY_CB_SECRET = 'cb-secret-fixture-0123456789';
    c = await createCtx();
    globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
      const url = String(u);
      if (!url.startsWith('https://clinic-callbacks.example.org')) return orig(u as never, init);
      sent.push({ url, body: String(init?.body), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response('{}', { status: answer });
    }) as typeof fetch;
  });
  afterAll(async () => { globalThis.fetch = orig; delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_TEST_PAY_CB_SECRET; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); __resetPaySecrets(); c.get(GrowthConfigService).invalidate(); sent.length = 0; answer = 200; });

  const doc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'cb_route', match: {}, order: ['acct_synth_eg'] }]; d.productCallbacks = [{ product: P, url: 'https://clinic-callbacks.example.org/kiorly-pay/events', secretRef: 'env:KX_TEST_PAY_CB_SECRET' }]; return d; };

  it('session, capture and refund are told to the product once each, in order, signed, with no patient data', async () => {
    await activate(c, doc());
    const r = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_77' }, amount: { amountMinor: 15000, currency: 'EGP' }, method: 'card' }).expect(201);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
    const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
    for (let i = 0; i < 2; i++) await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200); // duplicate delivery
    await signed(c, P, 'POST', `${API}/payment-intents/${p.id}/refunds`, { orgId: 'org_1', amountMinor: 5000, reason: 'patient cancelled' }).expect(201);
    await flush();
    const bodies = sent.map((s) => JSON.parse(s.body)).sort((a, b) => a.data.sequence - b.data.sequence); // delivery order within one outbox batch is not guaranteed; products order by sequence
    expect(bodies.map((b) => `${b.type}:${b.data.status}`)).toEqual(['PaymentIntentStatusChanged:REQUIRES_ACTION', 'PaymentIntentStatusChanged:SUCCEEDED', 'PaymentRefundStatusChanged:SUCCEEDED', 'PaymentIntentStatusChanged:PARTIALLY_REFUNDED']);
    expect(bodies[1].data).toMatchObject({ intentId: p.id, previousStatus: 'REQUIRES_ACTION', capturedMinor: 15000, refundedMinor: 0, merchantRef: { product: 'CLINIC', orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_77' }, amountMinor: 15000, currency: 'EGP' });
    expect(bodies.map((b) => b.data.sequence)).toEqual([1, 2, 3, 4]);
    for (const s of sent) expect(s.headers['content-type']).toBe('application/json'); // exactly one content type (WS5 Lab finding)
    for (const s of sent) expect(verifyWebhook({ secret: 'cb-secret-fixture-0123456789', body: s.body, timestamp: s.headers['x-kiorly-timestamp'], signature: s.headers['x-kiorly-signature'] }).ok).toBe(true);
    expect(sent.map((s) => s.body).join()).not.toMatch(/sub_|phone|pspRef|syn_/i);
  });

  it('the sequence is one counter per payment across intent and refund events, also with two refunds', async () => {
    await activate(c, doc());
    const r = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_seq' }, amount: { amountMinor: 10000, currency: 'EGP' }, method: 'card' }).expect(201);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
    const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: 10000, currency: 'EGP', occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
    await signed(c, P, 'POST', `${API}/payment-intents/${p.id}/refunds`, { orgId: 'org_1', amountMinor: 3000, reason: 'part one' }).expect(201); await flush();
    await signed(c, P, 'POST', `${API}/payment-intents/${p.id}/refunds`, { orgId: 'org_1', amountMinor: 2000, reason: 'part two' }).expect(201); await flush();
    const seqs = sent.map((s) => JSON.parse(s.body).data.sequence).sort((a: number, b: number) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1)); // 1..n, no gaps, no repeats
  });

  it('a product that answers 5xx is retried by the outbox; a product without a callback is not called', async () => {
    await activate(c, doc());
    answer = 503;
    await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_78' }, amount: { amountMinor: 1000, currency: 'EGP' }, method: 'card' }).expect(201);
    await c.get(OutboxService).processBatch(200);
    expect(sent).toHaveLength(1);
    const row = await c.prisma.outboxEvent.findFirstOrThrow({ where: { type: 'kiorly_pay.product_event' } });
    expect(row.attempts).toBeGreaterThan(0);
    await activate(c, baseDoc()); sent.length = 0; answer = 200;
    await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_79' }, amount: { amountMinor: 1000, currency: 'EGP' }, method: 'card' }).expect(201);
    await flush();
    expect(sent.filter((s) => s.body.includes('apt_79'))).toHaveLength(0);
  });
});
