import { eligibility, resolveSettings, transitionErrors, validateControlPlane } from '@kiorly/platform/pay/orchestration/control-plane';
import { route } from '@kiorly/platform/pay/orchestration/routing';
import { EMPTY_CONTROL_PLANE, LIFECYCLE_STATES, LIFECYCLE_TRANSITIONS, lifecycleAllows, type PayControlPlaneDoc, type PaymentContext, type ProviderAccount } from '@kiorly/platform/pay/orchestration/types';

const L = { implemented: true, documented: true, countryAvailable: true, merchantEnabled: true, contractApproved: true, sandboxVerified: true, productionApproved: false, operational: true };
const acct = (id: string, o: Partial<ProviderAccount> = {}): ProviderAccount => ({ id, providerId: 'p1', legalEntityId: 'le', environment: 'SIMULATED', lifecycle: 'ACTIVE', countries: ['EG'], currencies: ['EGP'], operatingModels: ['MARKETPLACE'], ownership: 'PLATFORM', secretRefs: {}, capabilities: [{ capability: 'HOSTED_CHECKOUT', methods: ['card'], layers: { ...L } }], ...o });
const doc = (accounts: ProviderAccount[], extra: Partial<PayControlPlaneDoc> = {}): PayControlPlaneDoc => ({ ...EMPTY_CONTROL_PLANE, legalEntities: [{ id: 'le', name: 'x', country: 'EG' }], providers: [{ id: 'p1', adapter: 'synthetic', adapterVersion: '1.0.0', displayName: 'P1' }], providerAccounts: accounts, countryProfiles: [{ country: 'EG', currencies: ['EGP'], defaultCurrency: 'EGP', settlementCurrencies: ['EGP'], methods: ['card'], timeZone: 'Africa/Cairo', legalEntityIds: [], refundWindowDays: 30 }], ...extra });
const ctx = (o: Partial<PaymentContext> = {}): PaymentContext => ({ product: 'kiorly-clinic', tenantRef: 'o1', country: 'EG', currency: 'EGP', amountMinor: 10_000, method: 'card', environment: 'SIMULATED', bucketKey: 'pay_1', ...o });

describe('Kiorly Pay control plane and routing (pure)', () => {
  it('validates the document and refuses secret values', () => {
    expect(validateControlPlane(doc([acct('a1')]))).toEqual([]);
    expect(validateControlPlane(doc([acct('a1', { secretRefs: { key: 'sk_live_123' } })])).join()).toContain('secret reference');
    expect(validateControlPlane(doc([acct('a1', { currencies: ['XYZ'] })])).join()).toContain('currencies');
    expect(validateControlPlane(doc([acct('a1', { environment: 'LIVE' })])).join()).toContain('certifiedAt');
    const le = { id: 'le', name: 'x', country: 'EG', nameAr: 'كيورلي', commissionInvoiceTax: { rateBps: 1400, labelEn: 'VAT', labelAr: 'ضريبة القيمة المضافة' } };
    expect(validateControlPlane({ ...doc([acct('a1')]), legalEntities: [le] })).toEqual([]);
    expect(validateControlPlane({ ...doc([acct('a1')]), legalEntities: [{ ...le, commissionInvoiceTax: { rateBps: 14.5, labelEn: 'VAT', labelAr: 'x' } as never }] }).join()).toContain('commissionInvoiceTax');
    const d2 = doc([acct('a1')]); d2.countryProfiles[0].platformLegalEntityId = 'le';
    expect(validateControlPlane(d2)).toEqual([]);
    d2.countryProfiles[0].platformLegalEntityId = 'nope';
    expect(validateControlPlane(d2).join()).toContain('platformLegalEntityId');
  });
  it('hard constraints are explained', () => {
    const v = eligibility(doc([acct('a1', { lifecycle: 'SUSPENDED', currencies: ['EGP'], limits: { maxAmountMinor: 500 } })]), acct('a1', { lifecycle: 'SUSPENDED', limits: { maxAmountMinor: 500 } }), ctx());
    expect(v.eligible).toBe(false); expect(v.reasons).toEqual(expect.arrayContaining(['LIFECYCLE_SUSPENDED', 'AMOUNT_ABOVE_MAX']));
    expect(eligibility(doc([acct('a1')]), acct('a1'), ctx({ environment: 'LIVE' })).reasons).toEqual(expect.arrayContaining(['ENVIRONMENT_SIMULATED', 'LAYER_productionApproved']));
  });
  it('strategies: priority, weighted is deterministic per payment, cost never claims an unknown fee, success rate needs samples, canary', () => {
    const d = doc([acct('a1', { priority: 2, cost: { fixedMinor: 100, percentBps: 100 } }), acct('a2', { priority: 1, cost: { fixedMinor: null, percentBps: 50 } })]);
    expect(route({ doc: d, ctx: ctx(), configVersion: 1 }).chosen).toBe('a2');
    expect(route({ doc: { ...d, routing: { ...d.routing, defaultStrategy: 'COST' } }, ctx: ctx(), configVersion: 1 }).chosen).toBe('a1');
    const w = { ...d, routing: { label: 'w', defaultStrategy: 'PRIORITY' as const, rules: [{ id: 'ww', match: {}, strategy: 'WEIGHTED' as const, weights: { a1: 50, a2: 50 } }] } };
    const picks = Array.from({ length: 400 }, (_, i) => route({ doc: w, ctx: ctx({ bucketKey: `pay_${i}` }), configVersion: 1 }).chosen);
    expect(route({ doc: w, ctx: ctx({ bucketKey: 'pay_7' }), configVersion: 1 }).chosen).toBe(picks[7]);
    expect(picks.filter((x) => x === 'a1').length).toBeGreaterThan(150); expect(picks.filter((x) => x === 'a1').length).toBeLessThan(250);
    const sr = { ...d, routing: { label: 's', defaultStrategy: 'SUCCESS_RATE' as const, rules: [], minSuccessSamples: 20 } };
    expect(route({ doc: sr, ctx: ctx(), configVersion: 1, stats: { a1: { attempts: 5, successes: 5 }, a2: { attempts: 100, successes: 50 } } }).chosen).toBe('a2'); // 5 samples prove nothing
    expect(route({ doc: sr, ctx: ctx(), configVersion: 1, stats: { a1: { attempts: 50, successes: 49 }, a2: { attempts: 100, successes: 50 } } }).chosen).toBe('a1');
    const can = { ...d, routing: { label: 'c', defaultStrategy: 'PRIORITY' as const, rules: [{ id: 'cn', match: {}, canary: { providerAccountId: 'a1', percent: 10 } }] } };
    const share = Array.from({ length: 1000 }, (_, i) => route({ doc: can, ctx: ctx({ bucketKey: `p${i}` }), configVersion: 1 }).canary).filter(Boolean).length;
    expect(share).toBeGreaterThan(60); expect(share).toBeLessThan(140);
    const shadow = route({ doc: { ...d, routing: { ...d.routing, shadowStrategy: 'COST' } }, ctx: ctx(), configVersion: 1 });
    expect(shadow.chosen).toBe('a2'); expect(shadow.shadow?.ordered[0]).toBe('a1');
  });
  it('kill switch, exclusion and blocked adapters remove an account with a reason', () => {
    const d = doc([acct('a1', { priority: 1 }), acct('a2', { priority: 2 })]);
    const r = route({ doc: d, ctx: ctx(), configVersion: 1, suspended: new Set(['a1']), blocked: new Map([['a2', 'ADAPTER_VERSION:x']]) });
    expect(r.chosen).toBeNull(); expect(r.rejection).toBe('NO_ELIGIBLE_ACCOUNT');
    expect(r.candidates.find((c) => c.providerAccountId === 'a1')!.reasons).toContain('KILL_SWITCH');
  });
  it('inheritance: most specific wins, a locked wider setting cannot be overridden', () => {
    const d = doc([acct('a1')], { overrides: [
      { scope: {}, settings: { captureMode: 'AUTO', threeDsMode: 'PREFERRED' } },
      { scope: { country: 'EG' }, settings: { threeDsMode: 'REQUIRED' }, locked: true, reason: 'regulatory' },
      { scope: { country: 'EG', merchantId: 'm1' }, settings: { threeDsMode: 'OFF', captureMode: 'MANUAL' } },
    ] });
    const r = resolveSettings(d, { country: 'EG', merchantId: 'm1' });
    expect(r.settings).toMatchObject({ captureMode: 'MANUAL', threeDsMode: 'REQUIRED' });
    expect(r.trace.find((t) => t.ignored === 'LOCKED_ABOVE')?.value).toBe('OFF');
  });
  it('lifecycle: every state has defined moves, RETIRED is terminal, follow-ups survive DISABLED', () => {
    for (const s of LIFECYCLE_STATES) expect(LIFECYCLE_TRANSITIONS[s]).toBeDefined();
    expect(LIFECYCLE_TRANSITIONS.RETIRED).toEqual([]);
    expect(lifecycleAllows('DISABLED', 'REFUND')).toBe(true); expect(lifecycleAllows('DISABLED', 'NEW_PAYMENT')).toBe(false); expect(lifecycleAllows('RETIRED', 'REFUND')).toBe(false); expect(lifecycleAllows('RETIRED', 'WEBHOOK')).toBe(true);
    const live = (l: ProviderAccount['lifecycle']) => acct('a1', { environment: 'LIVE', lifecycle: l, certifiedAt: '2026-12-01', commercialApprovedAt: '2026-12-01' });
    expect(transitionErrors(doc([live('CONFIGURED')]), doc([live('ACTIVE')])).join()).toContain('not an allowed');
    expect(transitionErrors(doc([live('APPROVED')]), doc([live('ACTIVE')]))).toEqual([]);
    expect(transitionErrors(doc([acct('a1')]), doc([]), new Set(['a1'])).join()).toContain('cannot be removed');
  });
});

import { payEnvironmentProblem } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
describe('environment isolation (mandate section 35)', () => {
  it('local and test never LIVE, production only LIVE, pilot LIVE only when approved', () => {
    expect(payEnvironmentProblem({ SECRET_ENVIRONMENT: 'test', KX_PAY_ENVIRONMENT: 'LIVE' })).toMatch(/refused in the test/);
    expect(payEnvironmentProblem({ KX_PAY_ENVIRONMENT: 'LIVE' })).toMatch(/refused in the local/);
    expect(payEnvironmentProblem({ SECRET_ENVIRONMENT: 'test', KX_PAY_ENVIRONMENT: 'SANDBOX' })).toBeNull();
    expect(payEnvironmentProblem({ SECRET_ENVIRONMENT: 'prod', KX_PAY_ENVIRONMENT: 'SANDBOX' })).toMatch(/only in LIVE/);
    expect(payEnvironmentProblem({ NODE_ENV: 'production' })).toMatch(/only in LIVE/);
    expect(payEnvironmentProblem({ SECRET_ENVIRONMENT: 'prod', KX_PAY_ENVIRONMENT: 'LIVE' })).toBeNull();
    expect(payEnvironmentProblem({ SECRET_ENVIRONMENT: 'pilot', KX_PAY_ENVIRONMENT: 'LIVE' })).toMatch(/KX_PAY_PILOT_LIVE/);
    expect(payEnvironmentProblem({ SECRET_ENVIRONMENT: 'pilot', KX_PAY_ENVIRONMENT: 'LIVE', KX_PAY_PILOT_LIVE: 'approved' })).toBeNull();
  });
});

describe('merchant onboarding references (mandate section 17)', () => {
  const base = () => ({ ...doc([acct('a1')]), merchants: [{ id: 'm1', tenantRef: 'o1', product: 'kiorly-clinic', country: 'EG', operatingModel: 'MARKETPLACE' as const, status: 'ACTIVE' as const, kybStatus: 'APPROVED' as const, accounts: [{ providerAccountId: 'a1', status: 'ACTIVE' as const }] }] });
  it('accepts references only and refuses account numbers or inline documents', () => {
    const d = base(); d.merchants[0] = { ...d.merchants[0], onboarding: { commercialAgreementRef: 'docstore:agr-2026-001', settlementBeneficiaryRef: 'ben_org1_main', providerOnboarding: [{ providerAccountId: 'a1', state: 'APPROVED' }] } } as never;
    expect(validateControlPlane(d)).toEqual([]);
    const bad = base(); bad.merchants[0] = { ...bad.merchants[0], onboarding: { settlementBeneficiaryRef: 'EG380019000500000000263180002', commercialAgreementRef: 'the whole agreement text', providerOnboarding: [{ providerAccountId: 'a1', state: 'SUBMITTED' }] } } as never;
    const e = validateControlPlane(bad).join();
    expect(e).toContain('beneficiary reference'); expect(e).toContain('document reference'); expect(e).toContain('APPROVED provider onboarding');
  });
});

import { findSecretViolations } from '../../growth/admin/config-guardrails';
describe('control-plane identifiers are not secret references, but credentials are still caught', () => {
  it('tenantRef accepts the partner form; a credential-shaped value under it is still refused', () => {
    expect(findSecretViolations({ merchants: [{ tenantRef: 'ph:ph_1' }, { tenantRef: 'lab:lab_7' }] })).toEqual([]);
    expect(findSecretViolations({ merchants: [{ tenantRef: ['sk', 'live', 'x'.repeat(24)].join('_') }] }).join()).toContain('raw secret');
    expect(findSecretViolations({ productCallbacks: [{ secretRef: 'not a ref value!' }] }).join()).toContain('secretRef');
  });
});
