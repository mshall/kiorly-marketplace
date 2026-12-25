import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PaymobPspAdapter, FawryPspAdapter } from '@kiorly/platform/pay/psp.vendors';
import { PSP_DEFAULTS, type PspSettings } from '@kiorly/platform/pay/psp-config';
import { registerAdapter, registeredAdapters, adapterFor, SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { eligibility } from '@kiorly/platform/pay/orchestration/control-plane';
import { callbackUrls, displayWebhook } from '@kiorly/platform/pay/pay-url-registry';
import type { PayControlPlaneDoc, PaymentContext, ProviderAccount } from '@kiorly/platform/pay/orchestration/types';
import { FakePspAdapter, type PspAdapter } from '@kiorly/platform/pay/psp';
import { FAWRY_ENV, PAYMOB_ENV, fakeVendor, fixture } from '../test/pay-fixtures';

/**
 * G01 S14 (W438, lane L01), requirement rows R001, R002, R008, R009, R011. Pure tests, no database, no network, synthetic data only.
 * Evidence class: FIXTURE_TESTED. Nothing here is sandbox, certified-hardware or live evidence.
 */
const PAY_SRC = join(__dirname, '..', '..', '..', 'vendor', 'kiorly-platform', 'src', 'pay');
const read = (rel: string) => readFileSync(join(PAY_SRC, rel), 'utf8');
const VENDOR_WORD = /paymob|fawry|instapay|stripe|nearpay|kashier/gi;
const S: PspSettings = { ...PSP_DEFAULTS, enabled: true, maxRetries: 0, timeoutMs: 2000 };

describe('R001: the Pay domain is PSP-neutral (vendor names live only in the adapter layer)', () => {
  // The CLOSED set of neutral domain files: ledger, journal, routing, control plane, product events, allocations, payouts.
  const NEUTRAL = ['ledger.ts', 'pay-ledger.ts', 'orchestration/routing.ts', 'orchestration/control-plane.ts', 'orchestration/product-events.ts', 'orchestration/pay-link-claim-state.ts', 'orchestration/pay-link-reconcile.ts', 'refund-allocation.ts', 'deposit-allocation.ts', 'pay-payouts.service.ts'];
  it.each(NEUTRAL)('%s names no payment provider', (f) => {
    expect(read(f).match(VENDOR_WORD) ?? []).toEqual([]);
  });

  it('the scanner is red on a synthetic violation (negative control)', () => {
    expect('const x = "paymob";'.match(VENDOR_WORD)).toHaveLength(1);
    expect('const x = "a neutral provider";'.match(VENDOR_WORD)).toBeNull();
  });

  it('every other pay file that names a vendor is a known adapter, config or compatibility file (shrink-only register)', () => {
    const files = [...readdirSync(PAY_SRC), ...readdirSync(join(PAY_SRC, 'orchestration')).map((f) => `orchestration/${f}`), ...readdirSync(join(PAY_SRC, 'orchestration', 'adapters')).map((f) => `orchestration/adapters/${f}`)]
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));
    const naming = files.filter((f) => VENDOR_WORD.test(read(f)) && !(VENDOR_WORD.lastIndex = 0));
    // Adapter, vendor config, URL registry, ops surfaces. A new file here must be classified on purpose (move the vendor name into an adapter or extend this list with a reason).
    const ALLOWED = new Set([
      'pay-connection.service.ts', 'pay-ops.controller.ts', 'pay-reconcile.service.ts', 'pay-test-cards.ts', 'pay-unified.service.ts', 'pay-url-registry.ts', 'pay.service.ts', 'provider-bound.ts',
      'psp-config.service.ts', 'psp-config.ts', 'psp-http.ts', 'psp-types.ts', 'psp.ts', 'psp.vendors.ts', 'settlement-import.ts',
      'orchestration/pay-orchestrator.service.ts', 'orchestration/types.ts', 'orchestration/adapters/kashier.ts',
    ]);
    expect(naming.filter((f) => !ALLOWED.has(f))).toEqual([]);
  });

  it('PayService keeps a legacy default provider name in a bounded number of places (ratchet: shrink only)', () => {
    // Finding recorded with the proposal: seven literal fallbacks to a named provider (five lines) remain in the legacy (non-orchestrated) path of pay.service.ts.
    const n = (read('pay.service.ts').match(/'paymob'/g) ?? []).length;
    expect(n).toBeLessThanOrEqual(7);
  });
});

describe('R002: no NearPay (SoftPOS) adapter exists, so nothing may claim one', () => {
  it('the adapter registry has no adapter named for NearPay or SoftPOS, and the capability list keeps POS behind the eight layers', () => {
    const names = registeredAdapters().map((m) => m.adapter.toLowerCase());
    expect(names.some((n) => /nearpay|softpos/.test(n))).toBe(false);
    const doc = { providers: [{ id: 'np', adapter: 'nearpay', adapterVersion: '1.0.0', displayName: 'NearPay' }] } as unknown as PayControlPlaneDoc;
    const acct = { id: 'a', providerId: 'np', environment: 'SANDBOX' } as ProviderAccount;
    expect(adapterFor(doc.providers[0], acct)).toEqual({ problem: 'ADAPTER_NOT_DEPLOYED:nearpay' }); // a configured but absent adapter is an explained refusal, never a silent fake
  });
});

describe('R008: a provider is replaced behind the adapter port with no ledger or journal change', () => {
  // A third adapter, written only against the PspAdapter port (a stand-in for any future POS or wallet provider): registration plus configuration, no domain change.
  class StandInAdapter implements PspAdapter {
    capabilities = { capture: true, void: true, status: false, partialRefund: true, hostedCheckout: true, cardFacts: false };
    constructor(public name: 'kiorly_pay') {}
    async createCheckout(i: { paymentId: string }) { return { pspRef: `stand_${i.paymentId}`, checkoutUrl: `https://standin.invalid/${i.paymentId}` }; }
    verifyWebhook() { return null; }
    async refund(i: { refundId: string }) { return { pspRefundRef: `stand_rf_${i.refundId}` }; }
  }
  it('a new adapter registers with one call, serves a SIMULATED account, and a SANDBOX account for it is refused by its own factory', () => {
    registerAdapter({ adapter: 'standin-w438', version: '1.0.0', description: 'test stand-in', webhookPath: '/api/v1/pay/webhooks/x' }, (account) => {
      if (account.environment !== 'SIMULATED') throw new Error('stand-in serves SIMULATED only');
      return new StandInAdapter('kiorly_pay');
    });
    const provider = { id: 'standin', adapter: 'standin-w438', adapterVersion: '1.2.0', displayName: 'Stand-in' };
    const sim = adapterFor(provider, { id: 'a1', providerId: 'standin', environment: 'SIMULATED' } as ProviderAccount);
    expect('adapter' in sim && sim.adapter.name).toBe('kiorly_pay');
    const sandbox = adapterFor(provider, { id: 'a2', providerId: 'standin', environment: 'SANDBOX' } as ProviderAccount);
    expect(sandbox).toEqual({ problem: expect.stringContaining('ADAPTER_UNAVAILABLE') });
    // a major version mismatch between the document and the deployed code is refused with a reason, never loaded
    expect(adapterFor({ ...provider, adapterVersion: '2.0.0' }, { id: 'a1', providerId: 'standin', environment: 'SIMULATED' } as ProviderAccount)).toEqual({ problem: expect.stringContaining('ADAPTER_VERSION') });
  });

  it('every adapter answers the same port: checkout carries a reference and a URL, refund carries a reference', async () => {
    const adapters: PspAdapter[] = [new FakePspAdapter('paymob'), new SyntheticPspAdapter('kiorly_pay' as never, 'acct_x'), new StandInAdapter('kiorly_pay')];
    for (const a of adapters) {
      const co = await a.createCheckout({ paymentId: 'pay_1', amountMinor: 1000, currency: 'EGP' } as never);
      expect(co.pspRef).toEqual(expect.any(String)); expect(co.checkoutUrl).toEqual(expect.any(String));
      const rf = await a.refund({ pspRef: co.pspRef, refundId: 'rf_1', amountMinor: 500 } as never);
      expect(rf.pspRefundRef).toEqual(expect.any(String));
    }
  });
});

describe('R009: simulator, sandbox and live readiness are separate (eight layers; production approval only for LIVE)', () => {
  const ALL = { implemented: true, documented: true, countryAvailable: true, merchantEnabled: true, contractApproved: true, sandboxVerified: true, productionApproved: false, operational: true };
  const acct = (o: Partial<ProviderAccount> = {}, layers: Partial<typeof ALL> = {}): ProviderAccount => ({ id: 'a', providerId: 'p', legalEntityId: 'le', environment: 'SANDBOX', lifecycle: 'ACTIVE', countries: ['EG'], currencies: ['EGP'], operatingModels: ['MARKETPLACE'], ownership: 'PLATFORM', secretRefs: {}, capabilities: [{ capability: 'HOSTED_CHECKOUT', methods: ['card'], layers: { ...ALL, ...layers } }], ...o });
  const doc = { countryProfiles: [{ country: 'EG', currencies: ['EGP'], defaultCurrency: 'EGP', settlementCurrencies: ['EGP'], methods: ['card'], timeZone: 'Africa/Cairo', legalEntityIds: ['le'], refundWindowDays: 180 }], restrictions: [], providers: [], providerAccounts: [], merchants: [], routing: { label: 'x', defaultStrategy: 'PRIORITY', rules: [] }, overrides: [], legalEntities: [], schemaVersion: 1 } as unknown as PayControlPlaneDoc;
  const ctx = (environment: PaymentContext['environment']): PaymentContext => ({ product: 'kiorly-clinic', tenantRef: 'o1', country: 'EG', currency: 'EGP', amountMinor: 1000, method: 'card', environment, bucketKey: 'b' });

  it('a sandbox-verified account serves SANDBOX but never LIVE; LIVE needs production approval and the live environment', () => {
    expect(eligibility(doc, acct(), ctx('SANDBOX')).eligible).toBe(true);
    const live = eligibility(doc, acct(), ctx('LIVE'));
    expect(live.eligible).toBe(false);
    expect(live.reasons).toEqual(expect.arrayContaining(['ENVIRONMENT_SANDBOX', 'LAYER_productionApproved']));
    expect(eligibility(doc, acct({ environment: 'LIVE' }, { productionApproved: true }), ctx('LIVE')).eligible).toBe(true);
  });

  it('every layer is individually required in SANDBOX (each one removed makes the account ineligible with its own reason)', () => {
    for (const layer of ['implemented', 'documented', 'countryAvailable', 'merchantEnabled', 'contractApproved', 'sandboxVerified', 'operational'] as const) {
      const v = eligibility(doc, acct({}, { [layer]: false }), ctx('SANDBOX'));
      expect(v.eligible).toBe(false); expect(v.reasons).toContain(`LAYER_${layer}`);
    }
  });

  it('a SIMULATED account is never eligible for SANDBOX or LIVE traffic, and the reverse', () => {
    expect(eligibility(doc, acct({ environment: 'SIMULATED' }), ctx('SANDBOX')).reasons).toContain('ENVIRONMENT_SIMULATED');
    expect(eligibility(doc, acct({ environment: 'SIMULATED' }), ctx('LIVE')).reasons).toContain('ENVIRONMENT_SIMULATED');
    expect(eligibility(doc, acct({ environment: 'SANDBOX' }), ctx('SIMULATED')).reasons).toContain('ENVIRONMENT_SANDBOX');
  });

  it('only ACTIVE or DEGRADED lifecycle states take new payments: pre-approval states (SANDBOX_VERIFIED, CERTIFIED, APPROVED) do not', () => {
    for (const lifecycle of ['REGISTERED', 'CONFIGURED', 'SANDBOX_PENDING', 'SANDBOX_VERIFIED', 'CERTIFIED', 'APPROVED', 'SUSPENDED', 'DRAINING', 'DISABLED', 'RETIRED'] as const) {
      const v = eligibility(doc, acct({ lifecycle }), ctx('SANDBOX'));
      expect(v.eligible).toBe(false); expect(v.reasons).toContain(`LIFECYCLE_${lifecycle}`);
    }
    expect(eligibility(doc, acct({ lifecycle: 'DEGRADED' }), ctx('SANDBOX')).eligible).toBe(true);
  });
});

describe('R011: Paymob and Fawry callbacks are generated from the canonical Kiorly origin of the environment', () => {
  const keep = { ...process.env };
  afterEach(() => { for (const k of ['KX_ENV', 'PUBLIC_BASE_URL', 'WEB_BASE_URL', 'API_CANONICAL_ROUTABLE']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } });
  /** Positive check instead of naming the retired brand: every URL in the body is on a Kiorly host. */
  const onlyKiorlyHosts = (v: unknown) => { const urls = JSON.stringify(v).match(/https?:\/\/[^"\\\s]+/g) ?? []; expect(urls.length).toBeGreaterThan(0); for (const u of urls) expect(new URL(u).hostname).toMatch(/(^|\.)kiorly\.com$/); };

  it.each([['test', 'https://api.test.kiorly.com', 'https://test.kiorly.com'], ['staging', 'https://api.staging.kiorly.com', 'https://staging.kiorly.com'], ['prod', 'https://api.kiorly.com', 'https://kiorly.com']])('%s: the Paymob intention carries the canonical webhook and return URLs', async (env, api, web) => {
    process.env.KX_ENV = env; process.env.PUBLIC_BASE_URL = api; process.env.WEB_BASE_URL = web;
    const f = fakeVendor([{ match: '/v1/intention/', reply: [{ json: fixture('paymob-intention-response.json') }] }]);
    await new PaymobPspAdapter(PAYMOB_ENV, f.fn, S).createCheckout({ paymentId: 'pay_9', amountMinor: 15000, currency: 'EGP', captureMode: 'AUTO' });
    const body = f.calls[0].body;
    expect(body.notification_url).toBe(`${api}/api/v1/pay/webhooks/paymob`);
    expect(String(body.redirection_url)).toBe(`${web}/pay/return?payment=pay_9`);
    onlyKiorlyHosts(body);
  });

  it('the Fawry hosted-page request carries the canonical webhook and return URLs', async () => {
    process.env.KX_ENV = 'test'; process.env.PUBLIC_BASE_URL = 'https://api.test.kiorly.com'; process.env.WEB_BASE_URL = 'https://test.kiorly.com';
    const co = await new FawryPspAdapter(FAWRY_ENV, fakeVendor([]).fn, S).createCheckout({ paymentId: 'pay_f9', amountMinor: 15000, currency: 'EGP' });
    const q = new URL(co.checkoutUrl!).searchParams.get('chargeRequest') ?? '';
    const req = JSON.parse(decodeURIComponent(q));
    expect(JSON.stringify(req)).toContain('https://api.test.kiorly.com/api/v1/pay/webhooks/fawry');
    expect(JSON.stringify(req)).toContain('https://test.kiorly.com/pay/return?payment=pay_f9');
    onlyKiorlyHosts(req);
  });

  it('a configured origin that is not registered for the environment never reaches the provider (the canonical one is used and a problem is reported)', () => {
    process.env.KX_ENV = 'test'; process.env.PUBLIC_BASE_URL = 'https://attacker.example'; process.env.WEB_BASE_URL = 'https://test.kiorly.com';
    const u = callbackUrls('paymob', 'pay_1');
    expect(u.webhook).toBe('https://api.test.kiorly.com/api/v1/pay/webhooks/paymob');
    expect(displayWebhook('paymob').problems.join(' ')).toMatch(/not a registered origin/);
  });

  it('a Test deployment never hands a Production origin to a provider, and the reverse', () => {
    process.env.KX_ENV = 'test'; process.env.PUBLIC_BASE_URL = 'https://api.kiorly.com'; process.env.WEB_BASE_URL = 'https://kiorly.com';
    expect(callbackUrls('fawry', 'pay_1').webhook).toBe('https://api.test.kiorly.com/api/v1/pay/webhooks/fawry');
    process.env.KX_ENV = 'prod'; process.env.PUBLIC_BASE_URL = 'https://api.test.kiorly.com'; process.env.WEB_BASE_URL = 'https://test.kiorly.com';
    expect(callbackUrls('fawry', 'pay_1').webhook).toBe('https://api.kiorly.com/api/v1/pay/webhooks/fawry');
  });
});
