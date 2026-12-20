import { createCtx, TestCtx } from './harness';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { PayOrchestratorService } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
import { GrowthConfigService } from '../src/growth/growth-public';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-ref-public';
import { ALL_SANDBOX, activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/** WS2 G4 (orchestration side), SIMULATED: a patient's saved method belongs to the Passport subject; a product reaches it only through its Passport pseudonym and an active grant. */
describe('Kiorly Pay saved methods (G4, Passport-owned)', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const SUB = 'sub_amira';
  const ref = (org = 'org_1') => kiorlyPatientRef(SUB, null, org, 'CLINIC');
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });
  const docWithTokens = () => { const d = baseDoc(); d.providerAccounts[1].capabilities.push({ capability: 'TOKEN_CHARGE', methods: ['card'], layers: { ...ALL_SANDBOX } }); return d; };
  const grant = (org = 'org_1') => c.prisma.passportShareGrant.create({ data: { subjectSub: SUB, providerOrgId: org, providerProduct: 'CLINIC', fields: ['name'], purpose: 'CARE' } });
  const charge = (id: string, initiator: 'CIT' | 'MIT', idem: string, customer: Record<string, string> | null = { kiorexPatientRef: ref() }, amountMinor = 25000, orgId = 'org_1') => signed(c, P, 'POST', `${API}/saved-methods/${id}/charges`, { orgId, ...(customer ? { customer } : {}), amount: { amountMinor, currency: 'EGP' }, initiator, subject: { type: 'subscription', id: 'sub_renew_1' } }, idem);

  it('the owner is the Passport subject: a product reaches it only with its pseudonym and an active grant; the patient sees and revokes it in the app', async () => {
    await activate(c, docWithTokens());
    const orch = c.get(PayOrchestratorService);
    const t = await orch.registerToken({ ownerKind: 'PATIENT', ownerRef: SUB, providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_abc', brand: 'VISA', last4: '4242' });
    expect((await charge(t.id, 'CIT', 'token-charge-0000').expect(404)).body.code).toBe('SAVED_METHOD_NOT_FOUND'); // no Passport grant with this provider yet
    const g = await grant();
    const r = await charge(t.id, 'CIT', 'token-charge-0001').expect(201);
    expect(r.body).toMatchObject({ status: 'SUCCEEDED', attempts: [{ operation: 'TOKEN_CHARGE', state: 'SUCCEEDED' }] });
    expect((await charge(t.id, 'CIT', 'token-charge-0001').expect(201)).body.id).toBe(r.body.id); // idempotent
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } })).sub).toBe(SUB);
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${r.body.id}` } })).toBe(1);
    const list = await signed(c, P, 'GET', `${API}/saved-methods?orgId=org_1&kiorexPatientRef=${ref()}`).expect(200);
    expect(list.body.savedMethods).toHaveLength(1); expect(list.body.savedMethods[0]).toMatchObject({ brand: 'VISA', last4: '4242' });
    expect(JSON.stringify(list.body)).not.toMatch(/syn_token_abc|sub_amira/);
    // another organisation's pseudonym for the same person finds nothing here (pseudonyms are per provider)
    expect((await signed(c, P, 'GET', `${API}/saved-methods?orgId=org_1&kiorexPatientRef=${ref('org_2')}`).expect(200)).body.savedMethods).toHaveLength(0);
    expect((await charge(t.id, 'MIT', 'token-charge-0002').expect(409)).body.code).toBe('MIT_CONSENT_MISSING');
    // the patient sees every saved method in the Kiorly app and revokes it there
    const me = await c.as(SUB);
    expect((await c.http().get('/api/v1/me/saved-methods').set(me).expect(200)).body.savedMethods).toHaveLength(1);
    await c.http().get('/api/v1/me/saved-methods').set(await c.as('sub_other')).expect(200).then((x) => expect(x.body.savedMethods).toHaveLength(0));
    // revoking the Passport grant hides the token from the provider at once
    await c.prisma.passportShareGrant.update({ where: { id: g.id }, data: { revokedAt: new Date() } });
    expect((await charge(t.id, 'CIT', 'token-charge-0003').expect(404)).body.code).toBe('SAVED_METHOD_NOT_FOUND');
    await c.http().post(`/api/v1/me/saved-methods/${t.id}/revoke`).set(me).expect(200);
    expect((await c.prisma.paymentMethodToken.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('REVOKED');
  });

  it('organisation tokens: MIT with consent works; an unknown outcome stays UNKNOWN on the same account; no TOKEN_CHARGE capability refuses', async () => {
    await activate(c, docWithTokens());
    const orch = c.get(PayOrchestratorService);
    const t = await orch.registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'org_1', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_token_org', mitConsentRef: 'consent:org_1:2026-12-03' });
    expect((await charge(t.id, 'MIT', 'mit-charge-0001', null).expect(201)).body.status).toBe('SUCCEEDED');
    SyntheticPspAdapter.script.set('acct_synth_eg', ['timeout']);
    const u = await charge(t.id, 'MIT', 'mit-charge-0002', null).expect(201);
    expect(u.body).toMatchObject({ status: 'UNKNOWN', attempts: [{ state: 'UNKNOWN', failureClass: 'UNKNOWN' }] });
    expect(SyntheticPspAdapter.calls.filter((x) => x.account !== 'acct_synth_eg')).toHaveLength(0);
    const pm = await orch.registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'org_1', providerAccountId: 'acct_paymob_eg', providerTokenRef: 'pm_tok_1' });
    expect((await charge(pm.id, 'CIT', 'pm-charge-0001', null).expect(409)).body.code).toBe('CAPABILITY_NOT_AVAILABLE');
    await expect(c.prisma.paymentMethodToken.create({ data: { id: 'pmt_bad', ownerKind: 'PATIENT', ownerRef: 'x', providerAccountId: 'acct_synth_eg', providerTokenRef: 'y', mitAllowed: true } })).rejects.toThrow(/mit_needs_consent/);
  });

  it('SaaS billing (model C): Kiorly is the merchant, the billed organisation pays with its own consented token; the SAAS book is used', async () => {
    const d = docWithTokens(); d.merchants.push({ id: 'm_saas', tenantRef: 'kiorly_saas', product: P, country: 'EG', operatingModel: 'SAAS', status: 'ACTIVE', kybStatus: 'APPROVED', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] });
    await activate(c, d);
    const t = await c.get(PayOrchestratorService).registerToken({ ownerKind: 'ORGANISATION', ownerRef: 'lab_77', merchantId: 'm_saas', providerAccountId: 'acct_synth_eg', providerTokenRef: 'syn_tok_lab77', mitConsentRef: 'consent:lab_77:saas' });
    const r = await charge(t.id, 'MIT', 'saas-renew-0001', { orgRef: 'lab_77' }, 50000, 'kiorly_saas').expect(201);
    expect(r.body.status).toBe('SUCCEEDED');
    expect((await c.prisma.ledgerEntry.findMany({ where: { tx: { paymentId: r.body.id } } })).every((e) => e.account.startsWith('SAAS:m_saas:'))).toBe(true);
    expect((await charge(t.id, 'MIT', 'saas-renew-0002', { orgRef: 'lab_other' }, 50000, 'kiorly_saas').expect(404)).body.code).toBe('SAVED_METHOD_NOT_FOUND');
    // another tenant's merchant on the SAME shared provider account can neither list nor charge it (WS5 Clinic finding)
    expect((await signed(c, P, 'GET', `${API}/saved-methods?orgId=org_1&payerOrgRef=lab_77`).expect(200)).body.savedMethods).toHaveLength(0);
    expect((await charge(t.id, 'MIT', 'saas-renew-0003', { orgRef: 'lab_77' }, 50000, 'org_1').expect(404)).body.code).toBe('SAVED_METHOD_NOT_FOUND');
  });
});
