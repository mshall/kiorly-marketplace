import { createCtx, TestCtx } from './harness';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { ALL_SANDBOX, activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/** WS2 dev routes for the cross-process harness (close-e2e) and a control-plane document carrying real onboarding and tax references (WS3 finding). SIMULATED only. */
describe('Kiorly Pay dev routes and reference-bearing configuration', () => {
  let c: TestCtx;
  const D = '/api/v1/dev/payments';
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.KX_PAY_ENVIRONMENT; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });

  it('scripts an outage, resolves it by provider state, proves one charge, and enrols a SaaS token across the HTTP boundary', async () => {
    const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }];
    d.providerAccounts[1].capabilities.push({ capability: 'TOKEN_CHARGE', methods: ['card'], layers: { ...ALL_SANDBOX } });
    d.merchants.push({ id: 'm_saas', tenantRef: 'kiorly_saas', product: 'kiorly-clinic', country: 'EG', operatingModel: 'SAAS', status: 'ACTIVE', kybStatus: 'APPROVED', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] });
    await activate(c, d);
    await c.http().post(`${D}/synthetic/script`).send({ providerAccountId: 'acct_synth_eg', outcomes: ['timeout'] }).expect(200);
    const r = await signed(c, 'kiorly-clinic', 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: 'dev_1' }, amount: { amountMinor: 5000, currency: 'EGP' }, method: 'card' }).expect(201);
    expect(r.body.status).toBe('UNKNOWN');
    await c.http().post(`${D}/synthetic/state`).send({ paymentId: r.body.id, state: 'PENDING', pspRef: `syn_acct_synth_eg_${r.body.id}` }).expect(200);
    await c.http().post('/api/v1/admin/payments/control-plane/resolve-unknown').set(await c.as('ops_1', { roles: ['ops_admin'] })).expect(200);
    expect((await signed(c, 'kiorly-clinic', 'GET', `${API}/payment-intents/${r.body.id}?orgId=org_1`).expect(200)).body).toMatchObject({ status: 'PROCESSING', nextAction: { type: 'pending' } }); // the provider holds a session we never got the URL of: its webhook decides
    const calls = (await c.http().get(`${D}/synthetic/calls?providerAccountId=acct_synth_eg`).expect(200)).body.calls;
    expect(calls.filter((x: { op: string }) => x.op === 'checkout')).toHaveLength(1); // the outage was never retried elsewhere or twice
    const t = await c.http().post(`${D}/saved-methods`).send({ ownerRef: 'lab_9', merchantId: 'm_saas', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_tok_lab9', mitConsentRef: 'consent:lab_9:saas' }).expect(201);
    expect(t.body).toMatchObject({ mitAllowed: true, merchantId: 'm_saas' });
    const ch = await signed(c, 'kiorly-clinic', 'POST', `${API}/saved-methods/${t.body.id}/charges`, { orgId: 'kiorly_saas', customer: { orgRef: 'lab_9' }, amount: { amountMinor: 9900, currency: 'EGP' }, initiator: 'MIT', subject: { type: 'SAAS_INVOICE', id: 'inv_1' } }).expect(201);
    expect(ch.body.status).toBe('SUCCEEDED');
    await c.http().post(`${D}/saved-methods`).send({ ownerRef: 'lab_9', merchantId: 'm_saas', providerAccountId: 'acct_ghost', providerTokenRef: 'x' }).expect(400);
  });

  it('the dev routes do not exist outside SIMULATED mode', async () => {
    process.env.KX_PAY_ENVIRONMENT = 'SANDBOX';
    try { await c.http().post(`${D}/synthetic/script`).send({ providerAccountId: 'acct_synth_eg', outcomes: ['ok'] }).expect(404); await c.http().get(`${D}/synthetic/calls`).expect(404); }
    finally { delete process.env.KX_PAY_ENVIRONMENT; }
  });

  it('a merchant with onboarding references and a legal entity with a tax registration reference pass the maker-checker guardrails', async () => {
    const d = baseDoc();
    d.legalEntities[0] = { ...d.legalEntities[0], nameAr: 'كيان اختبار', taxRegistrationRef: 'eta:123-456-789', commissionInvoiceTax: { rateBps: 1400, labelEn: 'VAT', labelAr: 'ضريبة القيمة المضافة' } };
    d.countryProfiles[0].platformLegalEntityId = 'le_eg';
    d.merchants[0].onboarding = { businessRegistrationRef: 'cr:egypt:998877', commercialAgreementRef: 'docstore:agr-2026-001', feeScheduleRef: 'docstore:fees-eg-v1', commissionAgreementRef: 'docstore:com-2026-001', settlementBeneficiaryRef: 'ben_org1_main', providerOnboarding: [{ providerAccountId: 'acct_paymob_eg', state: 'APPROVED', providerMerchantRef: 'pm:merchant:4411' }] };
    await activate(c, d); // proposal + second-person approval through the growth guardrails
  });
});
