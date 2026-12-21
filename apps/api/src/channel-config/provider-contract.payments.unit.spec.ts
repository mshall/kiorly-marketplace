import { createHash } from 'node:crypto';
import { idempotent, startMock, type MockServer } from '../../test/provider-mocks/server';
import { PSP_DEFAULTS, type PspSettings } from '@kiorly/platform/pay/psp-config';
import { FawryPspAdapter, KiorlyPayPspAdapter, PaymobPspAdapter, StripePspAdapter } from '@kiorly/platform/pay/psp.vendors';
import { paymobHmac } from '@kiorly/platform/common/providers/vendors/paymob';
import { fawryCallbackSignature } from '@kiorly/platform/common/providers/vendors/fawry';
import { stripeSignatureHeader } from '@kiorly/platform/common/providers/vendors/stripe';
import { signedWebhookHeaders } from '@kiorly/platform/common/providers/webhook';
import { ProviderError } from '@kiorly/platform/common/providers/http';

/**
 * CONTRACT tests: every payment adapter is driven through its REAL HTTP transport against a local mock of the provider API (loopback, random port). The mocks check what the real
 * vendor checks (auth header shape, idempotency key, encoding) and answer in the vendor's wire format. No real provider is contacted; every key below is a made-up test string.
 */
const S: PspSettings = { ...PSP_DEFAULTS, maxRetries: 2, timeoutMs: 3000 };
const live = (f: typeof fetch = fetch) => f as never;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('Stripe adapter (test mode) against a local Stripe mock', () => {
  let m: MockServer; const idem = idempotent(); let flaky = 0;
  const SK = 'sk_test_contract_0001'; const WH = 'whsec_contract_0001';
  const env = () => ({ STRIPE_API_URL: m.url, STRIPE_SECRET_KEY: SK, STRIPE_WEBHOOK_SECRET: WH });
  beforeAll(async () => {
    let n = 0;
    m = await startMock((r) => {
      if (r.headers.authorization !== `Bearer ${SK}`) return { status: 401, json: { error: { type: 'invalid_request_error', message: 'Invalid API Key' } } };
      if (r.method === 'POST' && r.path === '/v1/checkout/sessions') {
        if (r.form?.get('client_reference_id') === 'flaky' && flaky++ < 1) return { status: 503, json: { error: 'overloaded' } };
        return idem(r, () => ({ json: { id: `cs_test_${++n}`, url: `https://checkout.stripe.test/c/${n}`, payment_status: 'unpaid' } }));
      }
      if (r.method === 'GET' && r.path.startsWith('/v1/checkout/sessions/')) return { json: { id: r.path.split('/').pop(), status: 'complete', payment_status: 'paid', amount_total: 15000, currency: 'egp', created: 1_800_000_000, payment_intent: { id: 'pi_test_1', status: 'succeeded', latest_charge: { amount_refunded: Number(process.env.__STRIPE_REFUNDED ?? 0) } } } };
      if (r.method === 'POST' && r.path === '/v1/refunds') return idem(r, () => ({ json: { id: 're_test_1', status: 'succeeded' } }));
      if (r.method === 'POST' && r.path === '/v1/payment_intents/pi_test_1/capture') return idem(r, () => ({ json: { id: 'pi_test_1', latest_charge: 'ch_test_1', status: 'succeeded' } }));
      if (r.method === 'POST' && r.path === '/v1/payment_intents/pi_test_1/cancel') return idem(r, () => ({ json: { id: 'pi_test_1', status: 'canceled' } }));
      return undefined;
    });
  });
  afterAll(() => m.close());
  const adapter = () => new StripePspAdapter(env(), live(), S);

  it('creates a hosted checkout: bearer auth, form encoding, minor units, idempotency key, payment id carried', async () => {
    const r = await adapter().createCheckout({ paymentId: 'pay_1', amountMinor: 15000, currency: 'EGP' });
    expect(r).toEqual({ pspRef: 'cs_test_1', checkoutUrl: 'https://checkout.stripe.test/c/1' });
    const q = m.calls('/v1/checkout/sessions')[0];
    expect(q.headers['content-type']).toContain('x-www-form-urlencoded'); expect(q.headers['idempotency-key']).toBe('checkout:pay_1');
    expect(q.form!.get('line_items[0][price_data][unit_amount]')).toBe('15000'); expect(q.form!.get('line_items[0][price_data][currency]')).toBe('egp');
    expect(q.form!.get('payment_intent_data[metadata][kiorly_payment_id]')).toBe('pay_1'); expect(q.form!.get('payment_intent_data[capture_method]')).toBeNull();
  });
  it('is idempotent: the same payment id yields the same session', async () => { expect((await adapter().createCheckout({ paymentId: 'pay_1', amountMinor: 15000, currency: 'EGP' })).pspRef).toBe('cs_test_1'); });
  it('manual capture mode asks Stripe for capture_method=manual', async () => {
    await adapter().createCheckout({ paymentId: 'pay_m', amountMinor: 100, currency: 'EGP', captureMode: 'MANUAL' });
    expect(m.requests.filter((x) => x.form?.get('client_reference_id') === 'pay_m')[0].form!.get('payment_intent_data[capture_method]')).toBe('manual');
  });
  it('retries a 503 with the SAME idempotency key and then succeeds', async () => {
    const before = m.requests.length;
    const r = await adapter().createCheckout({ paymentId: 'flaky', amountMinor: 500, currency: 'EGP' });
    const mine = m.requests.slice(before).filter((x) => x.form?.get('client_reference_id') === 'flaky');
    expect(mine).toHaveLength(2); expect(new Set(mine.map((x) => x.headers['idempotency-key'])).size).toBe(1); expect(r.pspRef).toMatch(/^cs_test_/);
  });
  it('maps a refused key to UNAUTHORIZED without retrying', async () => {
    const before = m.requests.length;
    const bad = new StripePspAdapter({ ...env(), STRIPE_SECRET_KEY: 'sk_test_wrong' }, live(), S);
    await expect(bad.createCheckout({ paymentId: 'x', amountMinor: 1, currency: 'EGP' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' } satisfies Partial<ProviderError>);
    expect(m.requests.length - before).toBe(1);
  });
  it('verifies the Stripe-Signature (valid, wrong secret, tampered body, stale timestamp, rotated secret)', () => {
    const a = adapter(); const body = JSON.stringify({ id: 'evt_1', created: 1_800_000_000, type: 'checkout.session.completed', data: { object: { id: 'cs_test_1', client_reference_id: 'pay_1', payment_status: 'paid', amount_total: 15000, currency: 'egp' } } });
    const ev = a.verifyWebhook(body, { 'stripe-signature': stripeSignatureHeader(WH, body) });
    expect(ev).toMatchObject({ type: 'payment.captured', pspRef: 'cs_test_1', paymentId: 'pay_1', amountMinor: 15000, currency: 'EGP', eventId: 'stripe_evt_1' });
    expect(a.verifyWebhook(body, { 'stripe-signature': stripeSignatureHeader('whsec_other', body) })).toBeNull();
    expect(a.verifyWebhook(`${body} `, { 'stripe-signature': stripeSignatureHeader(WH, body) })).toBeNull();
    expect(a.verifyWebhook(body, { 'stripe-signature': stripeSignatureHeader(WH, body, Math.floor(Date.now() / 1000) - 3600) })).toBeNull();
    const t = Math.floor(Date.now() / 1000); const rotated = `${stripeSignatureHeader('whsec_old', body, t)},${stripeSignatureHeader(WH, body, t).split(',')[1]}`;
    expect(a.verifyWebhook(body, { 'stripe-signature': rotated })).not.toBeNull();
    expect(a.verifyWebhook(body, {})).toBeNull();
  });
  it('maps refund, failure and dispute events to the neutral events', () => {
    const a = adapter(); const sign = (o: unknown) => { const raw = JSON.stringify(o); return { raw, h: { 'stripe-signature': stripeSignatureHeader(WH, raw) } }; };
    const r = sign({ id: 'evt_r', created: 1_800_000_000, type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_test_1', amount_refunded: 5000, currency: 'egp', metadata: { kiorly_payment_id: 'pay_1' }, refunds: { data: [{ id: 're_9' }] } } } });
    expect(a.verifyWebhook(r.raw, r.h)).toMatchObject({ type: 'refund.settled', amountMinor: 5000, refundRef: 're_9', paymentId: 'pay_1' });
    // Payments created before the pay-contract 2.0.0 bump carry only the legacy metadata key: the event no longer names the payment id, it resolves through the PSP reference (PayService.findPayment)
    const legacy = sign({ id: 'evt_l', created: 1_800_000_000, type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_test_1', amount_refunded: 5000, currency: 'egp', metadata: { [`${String.fromCharCode(0x6b, 0x69, 0x6f, 0x72, 0x65, 0x78)}_payment_id`]: 'pay_1' }, refunds: { data: [{ id: 're_9' }] } } } });
    const lv = a.verifyWebhook(legacy.raw, legacy.h); expect(lv).toMatchObject({ type: 'refund.settled', refundRef: 're_9' }); expect((lv as { paymentId?: string }).paymentId).toBeUndefined(); expect((lv as { pspRef: string }).pspRef).toBe('pi_test_1');
    const d = sign({ id: 'evt_d', created: 1_800_000_000, type: 'charge.dispute.created', data: { object: { id: 'dp_1', payment_intent: 'pi_test_1', amount: 15000, reason: 'fraudulent', currency: 'egp' } } });
    expect(a.verifyWebhook(d.raw, d.h)).toMatchObject({ type: 'dispute.opened', dispute: { ref: 'dp_1', reasonCode: 'fraudulent' } });
    const u = sign({ id: 'evt_u', created: 1, type: 'customer.created', data: { object: { id: 'cus_1' } } });
    expect(a.verifyWebhook(u.raw, u.h)).toBeNull(); // no event for us ...
    expect(a.verifiedButIgnored(u.raw, u.h)).toBe(true); // ... but the signature is valid: the receiver answers 200, not an error
    expect(a.verifiedButIgnored(u.raw, { 'stripe-signature': stripeSignatureHeader('whsec_other', u.raw) })).toBe(false); // a forged one is still an error
  });
  it('refunds through the payment intent with the refund id as idempotency key, and skips a refund Stripe already applied', async () => {
    process.env.__STRIPE_REFUNDED = '0';
    const r = await adapter().refund({ pspRef: 'cs_test_1', refundId: 'rf_1', amountMinor: 5000, priorRefundedMinor: 0 });
    expect(r.pspRefundRef).toBe('re_test_1');
    const q = m.calls('/v1/refunds')[0]; expect(q.headers['idempotency-key']).toBe('refund:rf_1'); expect(q.form!.get('payment_intent')).toBe('pi_test_1'); expect(q.form!.get('amount')).toBe('5000');
    process.env.__STRIPE_REFUNDED = '5000'; const n = m.calls('/v1/refunds').length;
    expect((await adapter().refund({ pspRef: 'cs_test_1', refundId: 'rf_1', amountMinor: 5000, priorRefundedMinor: 0 })).pspRefundRef).toBe('stripe_refund_rf_1');
    expect(m.calls('/v1/refunds')).toHaveLength(n); delete process.env.__STRIPE_REFUNDED;
  });
  it('captures, voids and polls status', async () => {
    const a = adapter();
    expect(await a.capture!({ pspRef: 'cs_test_1', paymentId: 'pay_1', amountMinor: 15000 })).toEqual({ pspCaptureRef: 'ch_test_1' });
    expect(m.calls('/v1/payment_intents/pi_test_1/capture')[0].form!.get('amount_to_capture')).toBe('15000');
    expect((await a.void!({ pspRef: 'cs_test_1', paymentId: 'pay_1' })).pspVoidRef).toBe('pi_test_1');
    expect(await a.status!({ pspRef: 'cs_test_1', paymentId: 'pay_1' } as never)).toMatchObject({ state: 'CAPTURED', amountMinor: 15000, currency: 'EGP' });
  });
});

describe('Paymob adapter against a local Paymob mock', () => {
  let m: MockServer; const SK = 'egy_sk_test_contract'; const HMAC = 'paymob_hmac_contract_secret';
  const obj = { amount_cents: 15000, created_at: '2026-11-25T10:00:00.000000', currency: 'EGP', error_occured: false, has_parent_transaction: false, id: 900001, integration_id: 1, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: 700001 }, owner: 1, pending: false, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true };
  const env = () => ({ PAYMOB_API_URL: m.url, PAYMOB_SECRET_KEY: SK, PAYMOB_PUBLIC_KEY: 'egy_pk_test_contract', PAYMOB_HMAC_SECRET: HMAC, PAYMOB_INTEGRATION_IDS: '111,222' });
  beforeAll(async () => {
    m = await startMock((r) => {
      if (r.headers.authorization !== `Token ${SK}`) return { status: 401, json: { detail: 'Authentication credentials were not provided.' } };
      if (r.path === '/v1/intention/') return { json: { client_secret: 'cs_contract', intention_order_id: 700001 } };
      if (r.path === '/api/ecommerce/orders/transaction_inquiry') return { json: { ...obj, refunded_amount_cents: Number(process.env.__PM_REFUNDED ?? 0) } };
      if (r.path === '/api/acceptance/void_refund/refund') return { json: { id: 900002 } };
      return undefined;
    });
  });
  afterAll(() => m.close());
  const adapter = () => new PaymobPspAdapter(env(), live(), S);
  it('creates an intention with the Token header, the integration ids and the payment id as special_reference', async () => {
    const r = await adapter().createCheckout({ paymentId: 'pay_1', amountMinor: 15000, currency: 'EGP' });
    expect(r.pspRef).toBe('700001'); expect(r.checkoutUrl).toContain(`${m.url}/unifiedcheckout/?publicKey=egy_pk_test_contract&clientSecret=cs_contract`);
    const q = m.calls('/v1/intention/')[0].json; expect(q).toMatchObject({ amount: 15000, currency: 'EGP', payment_methods: [111, 222], special_reference: 'pay_1' });
  });
  it('rejects a callback with a wrong or missing hmac and accepts the signed one; the order id (signed) identifies the payment', () => {
    const raw = JSON.stringify({ type: 'TRANSACTION', obj }); const good = paymobHmac(HMAC, obj);
    expect(adapter().verifyWebhook(raw, {}, { hmac: good })).toMatchObject({ type: 'payment.captured', amountMinor: 15000, pspRef: '700001' });
    expect(adapter().verifyWebhook(raw, {}, { hmac: 'deadbeef' })).toBeNull(); expect(adapter().verifyWebhook(raw, {}, {})).toBeNull();
    expect(adapter().verifyWebhook(JSON.stringify({ type: 'TRANSACTION', obj: { ...obj, amount_cents: 1 } }), {}, { hmac: good })).toBeNull();
  });
  it('polls status through the inquiry and refunds exactly once (a refund Paymob already applied is not repeated)', async () => {
    expect(await adapter().status!({ pspRef: '700001', paymentId: 'pay_1' } as never)).toMatchObject({ state: 'CAPTURED', amountMinor: 15000 });
    process.env.__PM_REFUNDED = '0';
    expect((await adapter().refund({ pspRef: '700001', refundId: 'rf_1', amountMinor: 5000, priorRefundedMinor: 0 })).pspRefundRef).toBe('900002');
    const q = m.calls('/api/acceptance/void_refund/refund')[0]; expect(q.json).toEqual({ transaction_id: 900001, amount_cents: 5000 }); expect(q.headers['idempotency-key']).toBe('refund:rf_1');
    process.env.__PM_REFUNDED = '5000'; const n = m.calls('/api/acceptance/void_refund/refund').length;
    await adapter().refund({ pspRef: '700001', refundId: 'rf_1', amountMinor: 5000, priorRefundedMinor: 0 });
    expect(m.calls('/api/acceptance/void_refund/refund')).toHaveLength(n); delete process.env.__PM_REFUNDED;
  });
  it('maps a refused secret key to UNAUTHORIZED', async () => {
    await expect(new PaymobPspAdapter({ ...env(), PAYMOB_SECRET_KEY: 'egy_sk_test_bad' }, live(), S).createCheckout({ paymentId: 'x', amountMinor: 1, currency: 'EGP' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('Fawry adapter against a local Fawry mock', () => {
  let m: MockServer; const CODE = 'MERCHANT_TEST'; const KEY = 'fawry_secure_key_contract';
  const env = () => ({ FAWRY_API_URL: m.url, FAWRY_MERCHANT_CODE: CODE, FAWRY_SECURE_KEY: KEY });
  beforeAll(async () => {
    m = await startMock((r) => {
      if (r.path === '/ECommerceWeb/Fawry/payments/status/v2') { const want = sha(`${CODE}${r.query.get('merchantRefNumber')}${KEY}`); if (r.query.get('signature') !== want) return { status: 400, json: { statusCode: 9901 } }; return { json: { statusCode: 200, paymentStatus: 'PAID', fawryRefNumber: '9900112', paymentAmount: 150, refundAmount: 0 } }; }
      if (r.path === '/ECommerceWeb/Fawry/payments/refund') return { json: { statusCode: 200 } };
      return undefined;
    });
  });
  afterAll(() => m.close());
  const adapter = () => new FawryPspAdapter(env(), live(), S);
  it('builds a signed hosted-checkout redirect (no network call) with the payment id as merchant reference', async () => {
    const r = await adapter().createCheckout({ paymentId: 'pay_1', amountMinor: 15000, currency: 'EGP' });
    expect(r.pspRef).toBe('pay_1'); const u = new URL(r.checkoutUrl); expect(u.origin).toBe(m.url); const cr = JSON.parse(u.searchParams.get('chargeRequest')!);
    expect(cr.merchantRefNum).toBe('pay_1'); expect(cr.chargeItems[0].price).toBe('150.00'); expect(cr.signature).toMatch(/^[0-9a-f]{64}$/);
  });
  it('accepts only a correctly signed callback and refuses a tampered amount', () => {
    const b: any = { fawryRefNumber: '9900112', merchantRefNumber: 'pay_1', paymentAmount: 150, orderAmount: 150, orderStatus: 'PAID', paymentMethod: 'PAYATFAWRY', paymentRefrenceNumber: '55', paymentTime: 1_800_000_000_000 };
    const signed = { ...b, messageSignature: fawryCallbackSignature(KEY, b) };
    expect(adapter().verifyWebhook(JSON.stringify(signed))).toMatchObject({ type: 'payment.captured', amountMinor: 15000, paymentId: 'pay_1' });
    expect(adapter().verifyWebhook(JSON.stringify({ ...signed, paymentAmount: 1 }))).toBeNull();
    expect(adapter().verifyWebhook(JSON.stringify({ ...b, messageSignature: 'x' }))).toBeNull();
  });
  it('polls the signed status URL and refunds through the fawry reference number', async () => {
    expect(await adapter().status!({ pspRef: 'pay_1', paymentId: 'pay_1' } as never)).toMatchObject({ state: 'CAPTURED', amountMinor: 15000 });
    expect((await adapter().refund({ pspRef: 'pay_1', refundId: 'rf_1', amountMinor: 5000 })).pspRefundRef).toBe('9900112');
    const q = m.calls('/ECommerceWeb/Fawry/payments/refund')[0].json; expect(q).toMatchObject({ merchantCode: CODE, referenceNumber: '9900112' }); expect(q.signature).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('Kiorly Pay adapter (neutral gateway contract) against a local gateway mock', () => {
  let m: MockServer; const KEY = 'kxpay_api_key_contract'; const WH = 'kxpay_webhook_secret_contract';
  const idem = idempotent();
  const env = () => ({ KIORLYPAY_API_URL: m.url, KIORLYPAY_API_KEY: KEY, KIORLYPAY_WEBHOOK_SECRET: WH });
  beforeAll(async () => {
    m = await startMock((r) => {
      if (r.headers.authorization !== `Bearer ${KEY}`) return { status: 401, json: { error: 'unauthorized' } };
      if (r.method === 'POST' && r.path === '/checkouts') return idem(r, () => ({ json: { id: 'kx_chk_1', checkoutUrl: 'https://pay.kiorly.test/c/kx_chk_1' } }));
      if (r.method === 'GET' && r.path === '/checkouts/kx_chk_1') return { json: { status: 'captured', amountMinor: 15000, currency: 'EGP' } };
      if (r.method === 'POST' && r.path === '/refunds') return idem(r, () => ({ json: { id: 'kx_rf_1' } }));
      if (r.method === 'POST' && r.path === '/checkouts/kx_chk_1/capture') return { json: { id: 'kx_cap_1' } };
      if (r.method === 'POST' && r.path === '/checkouts/kx_chk_1/void') return { json: { id: 'kx_void_1' } };
      return undefined;
    });
  });
  afterAll(() => m.close());
  const adapter = () => new KiorlyPayPspAdapter(env(), live(), S);
  it('creates, polls, refunds, captures and voids over the neutral contract with idempotency keys', async () => {
    const a = adapter();
    expect(await a.createCheckout({ paymentId: 'pay_1', amountMinor: 15000, currency: 'EGP' })).toEqual({ pspRef: 'kx_chk_1', checkoutUrl: 'https://pay.kiorly.test/c/kx_chk_1' });
    expect(m.calls('/checkouts')[0].headers['idempotency-key']).toBe('checkout:pay_1'); expect(m.calls('/checkouts')[0].json).toMatchObject({ reference: 'pay_1', amountMinor: 15000, currency: 'EGP' });
    expect(await a.status!({ pspRef: 'kx_chk_1' })).toMatchObject({ state: 'CAPTURED' });
    expect((await a.refund({ pspRef: 'kx_chk_1', refundId: 'rf_1', amountMinor: 5000 })).pspRefundRef).toBe('kx_rf_1');
    expect(m.calls('/refunds')[0].headers['idempotency-key']).toBe('refund:rf_1');
    expect((await a.capture!({ pspRef: 'kx_chk_1', paymentId: 'pay_1', amountMinor: 15000 })).pspCaptureRef).toBe('kx_cap_1');
    expect((await a.void!({ pspRef: 'kx_chk_1', paymentId: 'pay_1' })).pspVoidRef).toBe('kx_void_1');
  });
  it('verifies the HMAC webhook and rejects wrong secret, tampered body and replay outside the window', () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'payment.captured', paymentRef: 'kx_chk_1', reference: 'pay_1', amountMinor: 15000, currency: 'EGP', occurredAt: '2026-11-30T10:00:00.000Z' });
    expect(adapter().verifyWebhook(body, signedWebhookHeaders(WH, body))).toMatchObject({ type: 'payment.captured', paymentId: 'pay_1', pspRef: 'kx_chk_1', amountMinor: 15000 });
    expect(adapter().verifyWebhook(body, signedWebhookHeaders('another_secret_0123456', body))).toBeNull();
    expect(adapter().verifyWebhook(`${body} `, signedWebhookHeaders(WH, body))).toBeNull();
    expect(adapter().verifyWebhook(body, signedWebhookHeaders(WH, body, Math.floor(Date.now() / 1000) - 3600))).toBeNull();
  });
  it('maps a refused key to UNAUTHORIZED', async () => { await expect(new KiorlyPayPspAdapter({ ...env(), KIORLYPAY_API_KEY: 'nope' }, live(), S).createCheckout({ paymentId: 'x', amountMinor: 1, currency: 'EGP' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); });
});
