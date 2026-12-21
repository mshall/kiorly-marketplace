import { createCtx, TestCtx } from './harness';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';
import { validateCheckoutAction } from '@kiorly/pay-contract';

/** WS2: the standard checkout actions (mandate section 24) and payment links through the product API. SIMULATED (synthetic provider). */
describe('Kiorly Pay checkout actions and payment links', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });
  const doc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }]; for (const a of d.providerAccounts) a.capabilities[0].methods = ['card', 'wallet', 'cash_reference', 'bank_transfer', 'qr']; d.countryProfiles[0].methods = ['card', 'wallet', 'cash_reference', 'bank_transfer', 'qr']; return d; };
  const create = (method: string, extra: Record<string, unknown> = {}) => signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: `a_${method}_${Math.random().toString(36).slice(2, 7)}` }, amount: { amountMinor: 12000, currency: 'EGP' }, method, ...extra }).expect(201);

  it('every standard action reaches the product in the contract shape: redirect, mobile SDK, QR, cash reference, bank transfer, authentication challenge, pending', async () => {
    await activate(c, doc());
    const got: Record<string, any> = {
      redirect: (await create('card')).body.nextAction,
      mobile_sdk_init: (await create('card', { channel: 'ios' })).body.nextAction,
      qr: (await create('qr')).body.nextAction,
      cash_reference: (await create('cash_reference')).body.nextAction,
      bank_transfer: (await create('bank_transfer')).body.nextAction,
    };
    SyntheticPspAdapter.authNext.add('acct_synth_eg');
    got.auth_challenge = (await create('card')).body.nextAction;
    SyntheticPspAdapter.script.set('acct_synth_eg', ['timeout']);
    got.pending = (await create('card')).body.nextAction;
    for (const [type, a] of Object.entries(got)) { expect(a.type).toBe(type); expect(validateCheckoutAction(a)).toEqual([]); }
    expect(got.cash_reference).toMatchObject({ amountMinor: 12000, currency: 'EGP', instructions: { en: expect.any(String), ar: expect.any(String) } });
    expect(got.bank_transfer.accountMasked).toMatch(/^\*+\d{4}$/);
  });

  it('a link is issued, paid once as an orchestrated payment, readable and cancellable only by its product and organisation; the old /pay/links route still works', async () => {
    await activate(c, doc());
    const body = { merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: 'inv_501' }, amount: { amountMinor: 30000, currency: 'EGP' }, method: 'card', expiresInSec: 3600 };
    const l = await signed(c, P, 'POST', `${API}/payment-links`, body, 'link-create-0001').expect(201);
    expect(l.body).toMatchObject({ status: 'ACTIVE', amount: { amountMinor: 30000 }, qr: { kind: 'LINK' }, intentId: expect.stringMatching(/^pay_/) });
    expect((await signed(c, P, 'GET', `${API}/payment-intents/${l.body.intentId}?orgId=org_1`).expect(200)).body.status).toBe('REQUIRES_METHOD'); // the product knows the intent before the payer opens the link
    const again = await signed(c, P, 'POST', `${API}/payment-links`, body, 'link-create-0001').expect(201);
    expect(again.body).toMatchObject({ id: l.body.id, url: l.body.url }); // idempotent replay returns the same URL
    await signed(c, P, 'GET', `${API}/payment-links/${l.body.id}?orgId=org_2`).expect(404);
    await signed(c, 'kiorly-pharmacy', 'GET', `${API}/payment-links/${l.body.id}?orgId=org_1`).expect(404);
    const token = String(l.body.url).split('/pay/l/')[1];
    const co = await c.http().post(`/api/v1/pay/l/${token}/checkout`).send({}).expect(200);
    expect(co.body.nextAction.type).toBe('redirect');
    expect(co.body.paymentId).toBe(l.body.intentId); // the payer pays the SAME intent
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.body.paymentId }, include: { attempts: true } });
    expect(p).toMatchObject({ purpose: 'ORCHESTRATED', product: P, providerAccountId: 'acct_synth_eg', productRef: 'invoice:inv_501' });
    expect(p.attempts).toHaveLength(1);
    await c.http().post(`/api/v1/pay/l/${token}/checkout`).send({}).expect(409); // single use
    expect((await signed(c, P, 'GET', `${API}/payment-links/${l.body.id}?orgId=org_1`).expect(200)).body).toMatchObject({ status: 'USED', paymentId: p.id });
    await signed(c, P, 'POST', `${API}/payment-links/${l.body.id}/cancel`, { orgId: 'org_1' }).expect(409);
    const { expiresInSec: _e, ...noTtl } = body;
    const l2 = await signed(c, P, 'POST', `${API}/payment-links`, { ...noTtl, ttlSeconds: 600, subject: { type: 'invoice', id: 'inv_502' } }, 'link-create-0002').expect(201); // ttlSeconds alias
    expect((await signed(c, P, 'POST', `${API}/payment-links/${l2.body.id}/cancel`, { orgId: 'org_1' }).expect(200)).body.status).toBe('CANCELLED');
    await c.http().post(`/api/v1/pay/l/${String(l2.body.url).split('/pay/l/')[1]}/checkout`).send({}).expect(409);
  });

  it('G12: Apple Pay and Google Pay are wallet brands granted per provider account; the methods list shows them with their branding; an ungranted brand is not offered', async () => {
    const d = doc(); d.providerAccounts[1].capabilities[0].brands = ['apple_pay'];
    await activate(c, d);
    const m = await signed(c, P, 'GET', `${API}/methods?orgId=org_1&country=EG&currency=EGP&amountMinor=1000`).expect(200);
    expect(m.body.methods.find((x: { method: string }) => x.method === 'wallet').brands).toEqual([{ brand: 'apple_pay', brandingRequired: true }]);
    const ap = await create('wallet', { brand: 'apple_pay' });
    expect(ap.body.status).toBe('REQUIRES_ACTION');
    expect(SyntheticPspAdapter.calls.at(-1)).toMatchObject({ account: 'acct_synth_eg', op: 'checkout' });
    const gp = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'a_gp' }, amount: { amountMinor: 12000, currency: 'EGP' }, method: 'wallet', brand: 'google_pay' });
    expect(gp.status).toBe(422); expect(gp.body.code).toBe('NO_ELIGIBLE_PROVIDER'); // no account grants Google Pay: nothing sent
    const bad = await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'a_bad' }, amount: { amountMinor: 1, currency: 'EGP' }, method: 'card', brand: 'apple_pay' });
    expect(bad.status).toBe(400); expect(bad.body.code).toBe('BRAND_NEEDS_WALLET');
  });
});
