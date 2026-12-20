import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { PROVIDER_PORT_FIELDS, type ProviderOperation } from '@kiorly/platform/pay/provider-bound';
import type { Merchant } from '@kiorly/platform/pay/orchestration/types';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/**
 * Final report gaps, closed with tests first:
 *  - threat 6: clinical text a product puts in metadata, return URL, refund reason or subject never reaches the provider; every provider call carries only allow-listed fields.
 *  - merchant choice: instead of a bare 422 MERCHANT_AMBIGUOUS, the methods and create endpoints offer the organisation's merchants; a control-plane rule or the isDefault flag selects one.
 */
describe('Kiorly Pay: threat 6 through the product API, and merchant choice', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const flush = async () => { for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200); };
  const seen: Array<{ op: string; input: Record<string, unknown> }> = [];
  const OPS: ProviderOperation[] = ['createCheckout', 'refund', 'capture', 'void', 'status', 'chargeToken'];
  const orig: Record<string, unknown> = {};
  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    c = await createCtx();
    for (const op of OPS) { const f = (SyntheticPspAdapter.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[op]; orig[op] = f; (SyntheticPspAdapter.prototype as unknown as Record<string, unknown>)[op] = function (this: unknown, i: Record<string, unknown>, ...r: unknown[]) { seen.push({ op, input: i }); return f.call(this, i, ...r); }; }
  });
  afterAll(async () => { for (const op of OPS) (SyntheticPspAdapter.prototype as unknown as Record<string, unknown>)[op] = orig[op]; delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); seen.length = 0; });

  const synthOnly = () => { const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }]; return d; };

  it('threat 6: metadata, return URL, refund reason and subject with clinical text never reach the provider; every provider input is allow-listed', async () => {
    await activate(c, synthOnly());
    const clinical = ['Type 2 diabetes mellitus', 'E11.9', 'Metformin 500mg twice daily', 'HIV', 'psychiatry'];
    const r = await signed(c, P, 'POST', `${API}/payment-intents`, {
      merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'apt_psychiatry' }, amount: { amountMinor: 15000, currency: 'EGP' }, method: 'card', captureMode: 'MANUAL',
      returnUrl: 'https://clinic.example/after?dx=Type%202%20diabetes%20mellitus', metadata: { diagnosis: clinical[0], icd10: clinical[1], prescription: clinical[2], note: clinical[3] },
    }).expect(201);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
    const ev = JSON.stringify({ eventId: `auth_${p.id}`, type: 'payment.authorized', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev).expect(200);
    await signed(c, P, 'POST', `${API}/payment-intents/${p.id}/capture`, { orgId: 'org_1' }).expect(200);
    const cap = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
    await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(cap)).send(cap).expect(200);
    await signed(c, P, 'POST', `${API}/payment-intents/${p.id}/refunds`, { orgId: 'org_1', amountMinor: 5000, reason: `${clinical[2]} not tolerated` }).expect(201);
    await flush();
    expect(seen.map((s) => s.op)).toEqual(expect.arrayContaining(['createCheckout', 'capture', 'refund']));
    for (const s of seen) {
      for (const k of Object.keys(s.input)) expect({ op: s.op, k, allowed: k in PROVIDER_PORT_FIELDS[s.op as ProviderOperation] }).toEqual({ op: s.op, k, allowed: true });
      const all = JSON.stringify(s.input);
      for (const x of [...clinical, 'psychiatry', 'clinic.example', 'diabetes']) expect({ op: s.op, leaked: all.toLowerCase().includes(x.toLowerCase()) ? x : null }).toEqual({ op: s.op, leaked: null });
    }
  });

  const twoMerchants = (o: { flag?: string; rules?: ReturnType<typeof baseDoc>['merchantSelection'] } = {}) => {
    const d = synthOnly(); const first = d.merchants[0];
    const sa: Merchant = { ...first, id: 'm_org1_sa', operatingModel: 'STANDALONE', displayName: { en: 'Clinic own account', ar: 'حساب العيادة' }, accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] };
    d.merchants = [{ ...first, displayName: { en: 'Kiorly marketplace', ar: 'سوق كيورلي' } }, sa];
    for (const m of d.merchants) if (m.id === o.flag) m.isDefault = true;
    for (const a of d.providerAccounts) a.operatingModels = ['MARKETPLACE', 'STANDALONE', 'SAAS'];
    if (o.rules) d.merchantSelection = o.rules;
    return d;
  };
  const methods = (q = '') => signed(c, P, 'GET', `${API}/methods?orgId=org_1&country=EG&currency=EGP&amountMinor=1000${q}`).expect(200);
  const create = (merchantId?: string, id = `a_${Math.random().toString(36).slice(2, 8)}`) => signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1', ...(merchantId ? { merchantId } : {}) }, subject: { type: 'appointment', id }, amount: { amountMinor: 12000, currency: 'EGP' } });

  it('merchant choice: with no rule and no default, methods lists both merchants with their methods and create answers 422 with the choices; the product picks one', async () => {
    await activate(c, twoMerchants());
    const m = await methods();
    expect(m.body).toMatchObject({ choiceRequired: true, merchant: null, methods: [] });
    expect(m.body.merchants.map((x: { merchantId: string; operatingModel: string }) => `${x.merchantId}:${x.operatingModel}`).sort()).toEqual(['m_org1:MARKETPLACE', 'm_org1_sa:STANDALONE']);
    for (const x of m.body.merchants) { expect(x.methods.length).toBeGreaterThan(0); expect(x.displayName).toEqual({ en: expect.any(String), ar: expect.any(String) }); expect(JSON.stringify(x)).not.toMatch(/acct_|synth|paymob/i); }
    const amb = await create();
    expect(amb.status).toBe(422); expect(amb.body).toMatchObject({ code: 'MERCHANT_AMBIGUOUS', choiceRequired: true });
    expect(amb.body.merchants.map((x: { merchantId: string }) => x.merchantId).sort()).toEqual(['m_org1', 'm_org1_sa']);
    const ok = await create('m_org1_sa').expect(201);
    expect(ok.body.merchant).toEqual({ merchantId: 'm_org1_sa', operatingModel: 'STANDALONE' });
    expect((await methods('&merchantId=m_org1_sa')).body).toMatchObject({ choiceRequired: false, merchant: { merchantId: 'm_org1_sa', selectedBy: 'EXPLICIT' } });
    expect((await methods('&merchantId=m_org1_sa')).body.methods.length).toBeGreaterThan(0);
  });

  it('merchant choice: the isDefault flag, then a control-plane rule, selects the merchant; methods says which and why; a tenant rule never reaches another organisation', async () => {
    await activate(c, twoMerchants({ flag: 'm_org1_sa' }));
    expect((await methods()).body).toMatchObject({ choiceRequired: false, merchant: { merchantId: 'm_org1_sa', selectedBy: 'DEFAULT_MERCHANT', isDefault: true } });
    expect((await create().expect(201)).body.merchant.merchantId).toBe('m_org1_sa');

    c.get(GrowthConfigService).invalidate();
    await activate(c, twoMerchants({ rules: [{ scope: { product: P }, strategy: 'PREFER_OPERATING_MODEL', preferOperatingModels: ['MARKETPLACE', 'STANDALONE'] }] }));
    expect((await methods()).body.merchant).toMatchObject({ merchantId: 'm_org1', selectedBy: 'OPERATING_MODEL' });
    expect((await create().expect(201)).body.merchant).toEqual({ merchantId: 'm_org1', operatingModel: 'MARKETPLACE' });

    c.get(GrowthConfigService).invalidate();
    await activate(c, twoMerchants({ rules: [{ scope: { tenantRef: 'org_1', product: P }, strategy: 'DEFAULT_MERCHANT', merchantId: 'm_org1_sa' }, { strategy: 'REQUIRE_CHOICE' }] }));
    expect((await create().expect(201)).body.merchant.merchantId).toBe('m_org1_sa');
    const other = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1', merchantId: 'm_org1_sa' }, subject: { type: 'appointment', id: 'x1' }, amount: { amountMinor: 1, currency: 'EGP' } });
    expect(other.status).toBe(201);
    const cross = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_2', merchantId: 'm_org1_sa' }, subject: { type: 'appointment', id: 'x2' }, amount: { amountMinor: 1, currency: 'EGP' } });
    expect(cross.status).toBe(403); // another organisation cannot pay into this merchant
    expect((await signed(c, P, 'GET', `${API}/methods?orgId=org_2&country=EG&currency=EGP&amountMinor=1000&merchantId=m_org1_sa`).expect(200)).body).toMatchObject({ methods: [], merchants: [] });
  });

  it('merchant choice: a payment link without merchantId also gets the choices; with one it is issued', async () => {
    await activate(c, twoMerchants());
    const body = { merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: 'inv_mc1' }, amount: { amountMinor: 30000, currency: 'EGP' }, method: 'card', expiresInSec: 3600 };
    const amb = await signed(c, P, 'POST', `${API}/payment-links`, body);
    expect(amb.status).toBe(422); expect(amb.body.merchants).toHaveLength(2);
    await signed(c, P, 'POST', `${API}/payment-links`, { ...body, merchantRef: { orgId: 'org_1', merchantId: 'm_org1' } }).expect(201);
  });
});
