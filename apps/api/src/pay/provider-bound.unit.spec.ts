import { setApprovedModesSource } from '@kiorly/platform/common/providers/mode-guard';
import { CARDGW_ENV, FAWRY_ENV, INSTAPAY_ENV, PAYMOB_ENV } from '../../test/pay-fixtures';
import { FakePspAdapter, pspAdapter, type PspAdapter } from '@kiorly/platform/pay/psp';
import { PSP_DEFAULTS, PSP_NAMES, type PspName, type PspSettings } from '@kiorly/platform/pay/psp-config';
import { CardGatewayPspAdapter, FawryPspAdapter, instapayEnv, KiorlyPayPspAdapter, PaymobPspAdapter, StripePspAdapter } from '@kiorly/platform/pay/psp.vendors';
import { HttpPspAdapter } from '@kiorly/platform/pay/psp-http';
import { BankIpnPspAdapter } from '@kiorly/platform/pay/psp-bank-ipn';
import { paymentMapping } from '@kiorly/platform/common/providers/payment.mapping';
import { KashierPspAdapter } from '@kiorly/platform/pay/orchestration/adapters/kashier';
import { adapterFor, registeredAdapters, SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { FIXED_TEXT_FIELDS, isFixedProviderText, PROVIDER_PORT_FIELDS, PROVIDER_WIRE_FIELDS, providerBound, providerBoundInput, ProviderFieldNotAllowedError, type ProviderOperation } from '@kiorly/platform/pay/provider-bound';

/**
 * Threat 6 enforcement (CI): no diagnosis, prescription, clinical text or patient identity reaches a payment provider.
 * Every adapter is driven through a recording transport; every input carries clinical sentinels in fields outside the allow-list. The test checks that
 *  (a) the port allow-list refuses those fields before adapter code runs, for every adapter the factories return;
 *  (b) even when called raw, no adapter puts a sentinel on the wire, and every body/form/query key is in the vendor's wire allow-list;
 *  (c) name, description, person and reason fields hold only fixed labels;
 *  (d) every PSP name and every registered adapter has a wire fixture here (a new adapter without one fails).
 */
const SENTINELS = ['Type 2 diabetes mellitus', 'E11.9', 'Metformin 500mg', 'Rx: amoxicillin', 'HIV positive', 'Ahmed Patient-Sentinel', '01000000000', 'sentinel.patient@example.com', 'depression screening'];
const PLANT = { diagnosis: SENTINELS[0], icd10: SENTINELS[1], prescription: SENTINELS[2], description: SENTINELS[3], notes: SENTINELS[4], customerName: SENTINELS[5], customerPhone: SENTINELS[6], customerEmail: SENTINELS[7], metadata: { reason: SENTINELS[8], clinical: SENTINELS[0] } };
const S: PspSettings = { ...PSP_DEFAULTS, enabled: true, maxRetries: 0, timeoutMs: 2000 };

interface Rec { url: string; method: string; headers: Record<string, string>; body: string }
function recorder() {
  const calls: Rec[] = [];
  const reply = { id: 'ref_1', checkoutUrl: 'https://psp.example/c/1', sessionUrl: 'https://psp.example/s/1', client_secret: 'cs_1', intention_order_id: 1, payment_keys: [{ key: 'k', integration: 4000001 }],
    payment_intent: { id: 'pi_1', latest_charge: { amount_refunded: 0 } }, url: 'https://psp.example/u/1', statusCode: 200, fawryRefNumber: '12345', orderStatus: 'PAID', paymentAmount: 1, success: true, obj: { id: 1 }, data: { id: 'd_1', checkoutUrl: 'https://psp.example/c/2' } };
  const fn = async (url: string, init: RequestInit = {}) => {
    const headers: Record<string, string> = {}; new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
    calls.push({ url, method: (init.method ?? 'GET').toUpperCase(), headers, body: typeof init.body === 'string' ? init.body : init.body ? String(init.body) : '' });
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fn: fn as unknown as (u: string, i?: RequestInit) => Promise<Response>, calls };
}

/** Clean inputs per operation (only allow-listed, opaque values). */
const CLEAN: Record<ProviderOperation, Record<string, unknown>> = {
  createCheckout: { paymentId: 'pay_tm6_1', amountMinor: 15000, currency: 'EGP', captureMode: 'AUTO', threeDsMode: 'REQUIRED', decimals: 2, channel: 'web', methodFamily: 'card', rail: 'card' },
  refund: { pspRef: 'psp_ref_000001', refundId: 'rf_tm6_1', amountMinor: 5000, priorRefundedMinor: 0 },
  capture: { pspRef: 'psp_ref_000001', paymentId: 'pay_tm6_1', amountMinor: 15000 },
  void: { pspRef: 'psp_ref_000001', paymentId: 'pay_tm6_1' },
  status: { pspRef: 'psp_ref_000001', paymentId: 'pay_tm6_1' },
  chargeToken: { paymentId: 'pay_tm6_1', tokenRef: 'tok_000001', amountMinor: 15000, currency: 'EGP', initiator: 'MIT', idempotencyKey: 'idem_tm6_1' },
};
const OPS = Object.keys(CLEAN) as ProviderOperation[];

/** Every adapter, keyed by the wire allow-list it must obey. A PSP name or registered adapter missing here fails test (d). */
const ADAPTERS: Record<string, { wire: keyof typeof PROVIDER_WIRE_FIELDS | 'none'; make: (f: ReturnType<typeof recorder>['fn']) => PspAdapter }> = {
  paymob: { wire: 'paymob', make: (f) => new PaymobPspAdapter(PAYMOB_ENV, f, S) },
  fawry: { wire: 'fawry', make: (f) => new FawryPspAdapter(FAWRY_ENV, f, S) },
  stripe: { wire: 'stripe', make: (f) => new StripePspAdapter({ STRIPE_SECRET_KEY: ['sk', 'test', 'tm6fixture0000'].join('_'), STRIPE_WEBHOOK_SECRET: 'whsec_tm6' }, f, S) },
  card: { wire: 'gateway', make: (f) => new CardGatewayPspAdapter(CARDGW_ENV, f, S) },
  kiorly_pay: { wire: 'gateway', make: (f) => new KiorlyPayPspAdapter({ KIORLYPAY_API_URL: 'https://kxpay.example/v1', KIORLYPAY_API_KEY: 'kxp_dummy', KIORLYPAY_WEBHOOK_SECRET: 'dummy-webhook-test' }, f, S) },
  instapay: { wire: 'gateway', make: (f) => new HttpPspAdapter('instapay', paymentMapping, f, () => instapayEnv(INSTAPAY_ENV), S) },
  bank_ipn: { wire: 'none', make: () => new BankIpnPspAdapter({ BANK_IPN_BENEFICIARY_LABEL: 'Kiorly', BANK_IPN_ACCOUNT_MASKED: '****0000', BANK_IPN_WEBHOOK_SECRET: 'bank_whsec_dummy_0123456789' }) },
  kashier: { wire: 'kashier', make: (f) => new KashierPspAdapter('kiorly_pay' as PspName, { merchantId: 'MID-1-1', paymentApiKey: 'kpak_dummy', secretKey: 'ksk_test_fixture', webhookUrl: 'https://api.kiorex.test/api/v1/pay/webhooks/kashier', redirectUrl: 'https://kiorex.test/pay/return' }, 'SANDBOX', f) },
  synthetic: { wire: 'none', make: () => new SyntheticPspAdapter('kiorly_pay' as PspName, 'acct_tm6') },
  fake: { wire: 'none', make: () => new FakePspAdapter('paymob') },
};

/** Body/form/query → flat key paths with leaf values. JSON inside a query value (Fawry chargeRequest) is flattened at the root. */
function leaves(r: Rec): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (v: unknown, p: string) => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x, `${p}[]`)); return; }
    if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k); return; }
    out.push([p, String(v)]);
  };
  const tryJson = (s: string) => { try { const j = JSON.parse(s); return j && typeof j === 'object' ? j : null; } catch { return null; } };
  const u = new URL(r.url);
  for (const [k, v] of u.searchParams) { const j = tryJson(v); if (j) { out.push([k, '<json>']); walk(j, ''); } else out.push([k, v]); }
  if (r.body) { const j = tryJson(r.body); if (j) walk(j, ''); else for (const [k, v] of new URLSearchParams(r.body)) out.push([k, v]); }
  return out;
}

async function drive(a: PspAdapter, extra: Record<string, unknown> = {}) {
  const out: Array<{ op: string; result?: unknown }> = [];
  for (const op of OPS) {
    const f = (a as unknown as Record<string, unknown>)[op];
    if (typeof f !== 'function') continue;
    try { out.push({ op, result: await (f as (i: unknown) => Promise<unknown>).call(a, { ...CLEAN[op], ...extra }) }); } catch { out.push({ op }); } // a provider error after the request was sent is fine: the request is what is checked
  }
  return out;
}

describe('threat 6: provider-bound allow-list (no medical data reaches a payment provider)', () => {
  beforeAll(() => setApprovedModesSource(() => ({ KASHIER: 'real' })));
  afterAll(() => setApprovedModesSource(() => ({})));

  it('(a) the port allow-list refuses every field outside the list, and free text inside an allowed field, before adapter code runs', async () => {
    for (const op of OPS) {
      expect(providerBoundInput(op, CLEAN[op])).toEqual(CLEAN[op]);
      for (const [k, v] of Object.entries(PLANT)) expect(() => providerBoundInput(op, { ...CLEAN[op], [k]: v })).toThrow(ProviderFieldNotAllowedError);
      for (const k of Object.keys(PROVIDER_PORT_FIELDS[op]).filter((x) => typeof CLEAN[op][x] === 'string')) {
        for (const s of SENTINELS.filter((x) => /\s|@|:/.test(x))) expect(() => providerBoundInput(op, { ...CLEAN[op], [k]: s })).toThrow(/PROVIDER_FIELD_NOT_ALLOWED/);
      }
    }
    for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(() => providerBoundInput('createCheckout', Object.assign(Object.create(null), CLEAN.createCheckout, { [k]: SENTINELS[0] }))).toThrow(ProviderFieldNotAllowedError); // prototype names are not fields
    try { providerBoundInput('createCheckout', { ...CLEAN.createCheckout, diagnosis: SENTINELS[0] }); } catch (e) { expect(String((e as Error).message)).not.toContain(SENTINELS[0]); } // the error never echoes the value
    for (const [name, x] of Object.entries(ADAPTERS)) {
      const rec = recorder(); const bound = providerBound(x.make(rec.fn));
      for (const op of OPS) {
        const f = (bound as unknown as Record<string, unknown>)[op]; if (typeof f !== 'function') continue;
        await expect((f as (i: unknown) => Promise<unknown>)({ ...CLEAN[op], ...PLANT })).rejects.toThrow(ProviderFieldNotAllowedError);
      }
      expect({ name, calls: rec.calls.length }).toEqual({ name, calls: 0 }); // refused before any request
    }
  });

  it('(a) every adapter the factories return is bound: the PSP factory and the control-plane registry', async () => {
    for (const n of PSP_NAMES) await expect(pspAdapter(n).createCheckout({ ...CLEAN.createCheckout, diagnosis: SENTINELS[0] } as never)).rejects.toThrow(ProviderFieldNotAllowedError);
    const prov = { id: 'p1', adapter: 'synthetic', adapterVersion: '1.0.0' } as never; const acct = { id: 'a1', providerId: 'p1', environment: 'SIMULATED' } as never;
    const r = adapterFor(prov, acct); if (!('adapter' in r)) throw new Error(r.problem);
    await expect(r.adapter.createCheckout({ ...CLEAN.createCheckout, metadata: PLANT.metadata } as never)).rejects.toThrow(ProviderFieldNotAllowedError);
    expect(r.adapter instanceof SyntheticPspAdapter).toBe(true); // the wrapper keeps the adapter's identity
  });

  it('(b, c) called raw with sentinels planted, no adapter puts medical data on the wire; every key is in the vendor wire allow-list; free-text fields hold fixed labels only', async () => {
    const problems: string[] = [];
    for (const [name, x] of Object.entries(ADAPTERS)) {
      const rec = recorder(); const a = x.make(rec.fn);
      const results = await drive(a, PLANT);
      const sent = [...rec.calls, ...results.map((r) => r.result as { checkoutUrl?: string } | undefined).filter((r) => r?.checkoutUrl).map((r) => ({ url: r!.checkoutUrl!, method: 'REDIRECT', headers: {}, body: '' }))];
      for (const c of sent) {
        const all = `${c.url}\n${JSON.stringify(c.headers)}\n${c.body}`;
        for (const s of SENTINELS) if (all.includes(s) || all.includes(encodeURIComponent(s))) problems.push(`${name}: sentinel "${s}" sent to ${c.method} ${c.url.split('?')[0]}`);
        if (x.wire === 'none') continue;
        if (c.method === 'REDIRECT' && !c.url.includes('?')) continue;
        const allowed = new Set(PROVIDER_WIRE_FIELDS[x.wire]);
        for (const [k, v] of leaves(c)) {
          if (!allowed.has(k)) problems.push(`${name}: key "${k}" is not in the ${x.wire} wire allow-list (${c.method} ${c.url.split('?')[0]})`);
          if (FIXED_TEXT_FIELDS.test(k) && !isFixedProviderText(v)) problems.push(`${name}: free-text field "${k}" carries a non-fixed value`);
        }
      }
      if (x.wire !== 'none' && !sent.length) problems.push(`${name}: no request was recorded (the test drove nothing)`);
    }
    expect(problems).toEqual([]);
  });

  it('control: the wire check catches a leaky adapter (a test that cannot fail proves nothing)', async () => {
    const rec = recorder();
    const leaky = { name: 'paymob', createCheckout: async (i: Record<string, unknown>) => { await rec.fn('https://accept.paymob.com/v1/intention/', { method: 'POST', body: JSON.stringify({ amount: 1, items: [{ name: 'Kiorly payment', description: i.diagnosis }], extra_note: 'x' }) }); return { pspRef: 'r', checkoutUrl: 'https://psp.example/c' }; } } as unknown as PspAdapter;
    await drive(leaky, PLANT);
    const body = rec.calls[0].body; expect(body).toContain(SENTINELS[0]);
    const keys = leaves(rec.calls[0]).map(([k]) => k); expect(keys).toContain('extra_note'); expect(PROVIDER_WIRE_FIELDS.paymob).not.toContain('extra_note');
    expect(leaves(rec.calls[0]).some(([k, v]) => FIXED_TEXT_FIELDS.test(k) && !isFixedProviderText(v))).toBe(true);
    await expect(providerBound(leaky).createCheckout({ ...CLEAN.createCheckout, diagnosis: SENTINELS[0] } as never)).rejects.toThrow(ProviderFieldNotAllowedError);
  });

  it('(d) coverage: every PSP name and every registered adapter has a wire fixture here', () => {
    for (const n of PSP_NAMES) expect({ n, covered: n in ADAPTERS }).toEqual({ n, covered: true });
    for (const m of registeredAdapters()) expect({ a: m.adapter, covered: m.adapter in ADAPTERS }).toEqual({ a: m.adapter, covered: true });
  });
});
