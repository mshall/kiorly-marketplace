import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createCtx, TestCtx } from './harness';

/**
 * Customer Revenue Intelligence slice 1 over real HTTP + Prisma: the Provider 360 profile `revenue` block.
 * The product billing door is a local fake HTTP server speaking the signed-read contract (synthetic rows only).
 * Proves: flag OFF default, finance-scope gate, assignment-preserving ABAC denies, statuses with source freshness,
 * original currency, null (never zero) when unavailable, no clinical data. Synthetic orgs only; no PHI.
 */
const B = '/api/v1/admin/internal/control-center/providers';
const FLAG = 'CONTROL_CENTER_PROVIDER_REVENUE_ENABLED';
const P360 = 'CONTROL_CENTER_PROVIDER_360_ENABLED';
const DOOR_ENV = ['KX_DENTAL_BILLING_BASE_URL', 'KX_DENTAL_BILLING_CLIENT_KEY', 'KX_DENTAL_BILLING_CLIENT_SECRET'] as const;
type Seat = Record<string, unknown>;

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const sub = (o: Record<string, unknown>) => ({
  schema: 'kiorly.billing-subscription-projection.v1',
  canonicalOrgId: 'can_a', subscriptionId: 'sub', subscriptionStatus: 'ACTIVE', product: 'Kiorly Dental', vertical: 'DENTAL', country: 'EG',
  currency: 'EGP', planVersion: 'v1', contractualTerms: null, contractedRecurringMinor: 100_000, billingInterval: 'MONTHLY',
  effectiveAt: '2026-06-01T00:00:00Z', trialEndsAt: null, renewalAt: '2027-03-01T00:00:00Z', discounts: null, addOns: null, invoiceRefs: null,
  cancelExpandContract: null, revenueKind: 'contracted_authoritative', authority: 'authoritative', sourceFreshness: 'request_time',
  reasonCode: null, limitation: 'synthetic', asOf: hoursAgo(1), ...o,
});
const snapshot = (market: string, asOf: string, subscriptions: unknown[]) => ({
  schema: 'kiorly.dental-billing-read-snapshot.v1', market, asOf, subscriptions, unavailable: [],
  guards: { neverFabricateZeroForUnavailable: true, noSaasBillingSor: false },
});

describe('Control Center Provider 360 revenue block (CRI slice 1)', () => {
  let c: TestCtx;
  let door: Server;
  const prev: Record<string, string | undefined> = {};
  const saved = ['CONTROL_CENTER_MARKETS', FLAG, P360, ...DOOR_ENV];

  const tok = async (roles: string[], sub_: string, seats?: Seat[]) => ({
    Authorization: `Bearer ${await c.token({ sub: sub_, roles, claims: seats?.length ? { kx_role_assignments: seats } : undefined })}`,
  });
  const seat = (extra: Seat = {}): Seat => ({ role: 'kiorly_finance', productScope: 'business', countries: ['EG'], verticals: ['*'], status: 'ACTIVE', ...extra });
  const setDoor = (url: string | undefined) => {
    if (url) {
      process.env.KX_DENTAL_BILLING_BASE_URL = url;
      process.env.KX_DENTAL_BILLING_CLIENT_KEY = ['door', 'key', '1'].join('-');
      process.env.KX_DENTAL_BILLING_CLIENT_SECRET = 'a'.repeat(32); // runtime-built placeholder, not a literal secret
    } else for (const k of DOOR_ENV) delete process.env[k];
  };

  beforeAll(async () => {
    for (const k of saved) prev[k] = process.env[k];
    process.env.CONTROL_CENTER_MARKETS = 'EG,SA';
    door = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      res.setHeader('content-type', 'application/json');
      if (u.pathname !== '/marketplace/v1/billing-subscriptions') { res.statusCode = 404; res.end('{}'); return; }
      const market = u.searchParams.get('market') ?? 'EG';
      if (market === 'SA') {
        res.end(JSON.stringify(snapshot('SA', hoursAgo(26), [sub({ canonicalOrgId: 'can_sa', subscriptionId: 'sub_sa', country: 'SA', currency: 'SAR', contractedRecurringMinor: 40_000 })])));
        return;
      }
      res.end(JSON.stringify(snapshot('EG', hoursAgo(1), [
        // Org A: 150000 + 50000 active EGP, 70000 past due, trial 30000, discount and invoice refs on the first.
        sub({ canonicalOrgId: 'can_a', subscriptionId: 'a1', contractedRecurringMinor: 150_000, discounts: [{ code: 'LAUNCH', amountMinor: 15_000, note: 'launch' }], invoiceRefs: ['inv_a1'] }),
        sub({ canonicalOrgId: 'can_a', subscriptionId: 'a2', contractedRecurringMinor: 50_000 }),
        sub({ canonicalOrgId: 'can_a', subscriptionId: 'a3', subscriptionStatus: 'PAST_DUE', contractedRecurringMinor: 70_000 }),
        sub({ canonicalOrgId: 'can_a', subscriptionId: 'a4', subscriptionStatus: 'TRIALING', contractedRecurringMinor: 30_000 }),
        // Org B shares the display name with org A; its rows must never leak into A.
        sub({ canonicalOrgId: 'can_b', subscriptionId: 'b1', contractedRecurringMinor: 999_000, currency: 'USD' }),
      ])));
    });
    await new Promise<void>((r) => door.listen(0, '127.0.0.1', () => r()));
    c = await createCtx();
  });
  afterAll(async () => {
    for (const k of saved) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
    await c.close();
    await new Promise<void>((r) => door.close(() => r()));
  });
  beforeEach(async () => {
    await c.reset();
    process.env[P360] = 'true';
    process.env[FLAG] = 'true';
    setDoor(`http://127.0.0.1:${(door.address() as AddressInfo).port}`);
    const map = (localId: string, canonicalId: string) =>
      c.prisma.identityMapping.create({ data: { entityType: 'ORGANIZATION', product: 'KIORLY_DENTAL', localId, canonicalId, originalCanonicalId: canonicalId, status: 'ACTIVE', createdBy: 'seed' } });
    const conn = (id: string, orgRef: string, market: string) =>
      c.prisma.partnerConnection.create({
        data: {
          id, kind: 'DENTAL', orgRef, name: 'Synthetic Same Name', nameAr: 'منشأة واحدة', market, statusTokenHash: 'h', status: 'LIVE',
          liveAt: new Date(Date.now() - 60 * 86_400_000), readiness: { steps: [{ key: 'a', status: 'done' }] },
        },
      });
    for (const [local, canon] of [['org_a', 'can_a'], ['org_b', 'can_b'], ['org_none', 'can_none'], ['org_sa', 'can_sa']] as const) {
      await c.prisma.masterOrganization.create({
        data: { id: canon, market: local === 'org_sa' ? 'SA' : 'EG', legalName: `Synthetic ${canon}`, legalNameAr: `منظمة ${canon}`, registrationAuthority: 'SYN', registrationNumber: `R-${canon}`, status: 'VERIFIED', createdBy: 'seed' },
      });
      await map(local, canon);
    }
    await conn('pc_a', 'org_a', 'EG');
    await conn('pc_b', 'org_b', 'EG');
    await conn('pc_none', 'org_none', 'EG');
    await conn('pc_sa', 'org_sa', 'SA');
  });

  it('flag OFF (default): finance seat gets the profile but no revenue key', async () => {
    delete process.env[FLAG];
    const r = await c.http().get(`${B}/org_a`).set(await tok(['kiorly_finance'], 'rev_off'));
    expect(r.status).toBe(200);
    expect('revenue' in r.body).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('saas.mrr.contracted');
  });

  it('finance seat: VERIFIED block with hand-computed per-currency totals, source freshness, discount, renewal, at-risk apart from paid', async () => {
    const r = await c.http().get(`${B}/org_a`).set(await tok(['kiorly_finance'], 'rev_fin'));
    expect(r.status).toBe(200);
    const rev = r.body.revenue;
    expect(rev.status).toBe('VERIFIED');
    expect(rev.source.door).toBe('dental');
    expect(rev.source.freshness).toBe('request_time');
    expect(rev.source.ageSeconds).toBeGreaterThanOrEqual(3600);
    expect(rev.source.ageSeconds).toBeLessThan(3700);
    // 150000 + 50000 = 200000 paid; 70000 PAST_DUE at risk; trial excluded; org B 999000 USD must not appear.
    expect(rev.totalsByCurrency).toEqual([
      { currency: 'EGP', paidMrrMinor: 200_000, paidArrMinor: 2_400_000, atRiskMrrMinor: 70_000, atRiskArrMinor: 840_000, paidSubscriptions: 2, atRiskSubscriptions: 1 },
    ]);
    expect(JSON.stringify(rev)).not.toContain('999000');
    const a1 = rev.subscriptions.find((s: { subscriptionId: string }) => s.subscriptionId === 'a1');
    expect(a1).toEqual(expect.objectContaining({ currency: 'EGP', renewalAt: '2027-03-01T00:00:00Z', mrrClass: 'PAID' }));
    expect(a1.discount.totalMinor).toBe(15_000);
    expect(a1.invoices.outstandingAmountMinor).toBeNull();
    expect(rev.definition.founderDecision).toBe('NEEDS_FOUNDER');
    expect(rev.opportunities.map((o: { ruleId: string; potentialMonthlyMinor: number }) => [o.ruleId, o.potentialMonthlyMinor])).toEqual([
      ['TRIAL_CONVERSION', 30_000], ['AT_RISK_RECOVERY', 70_000],
    ]);
    expect(rev.opportunities.every((o: { label: string; contracted: boolean }) => o.label === 'POTENTIAL' && o.contracted === false)).toBe(true);
    expect(rev.clinical).toBe('DENIED');
    expect(await c.prisma.auditLog.count({ where: { action: 'provider_360.revenue_viewed', resourceId: 'org_a' } })).toBe(1);
  });

  it('two organisations with the same display name never share revenue', async () => {
    const r = await c.http().get(`${B}/org_b`).set(await tok(['kiorly_finance'], 'rev_fin_b'));
    expect(r.status).toBe(200);
    expect(r.body.revenue.totalsByCurrency).toEqual([
      { currency: 'USD', paidMrrMinor: 999_000, paidArrMinor: 11_988_000, atRiskMrrMinor: 0, atRiskArrMinor: 0, paidSubscriptions: 1, atRiskSubscriptions: 0 },
    ]);
    expect(r.body.revenue.subscriptions.map((s: { subscriptionId: string }) => s.subscriptionId)).toEqual(['b1']);
  });

  it('negative: Provider 360 seats without the finance scope get no revenue key and no figures', async () => {
    for (const role of ['kiorly_support', 'kiorly_sales', 'kiorly_legal']) {
      const r = await c.http().get(`${B}/org_a`).set(await tok([role], `rev_no_${role}`));
      expect([role, r.status]).toEqual([role, 200]);
      expect([role, 'revenue' in r.body]).toEqual([role, false]);
      expect(JSON.stringify(r.body)).not.toMatch(/200000|2400000|150000|contractedRecurring.*[1-9]/);
    }
  });

  it('negative: out-of-scope organisation, country, product and offboarded seats never reach revenue', async () => {
    const deny = async (label: string, roles: string[], seats: Seat[], org = 'org_a') => {
      const r = await c.http().get(`${B}/${org}`).set(await tok(roles, `rev_deny_${label}`, seats));
      return { label, status: r.status, revenue: 'revenue' in (r.body ?? {}) };
    };
    const out = [
      await deny('other_org', ['kiorly_finance'], [seat({ organizations: ['can_other'] })]),
      await deny('other_tenant', ['kiorly_finance'], [seat({ tenants: ['tn_other'] })]),
      await deny('country_sa_org_with_eg_seat', ['kiorly_finance'], [seat()], 'org_sa'),
      await deny('product_pharmacy_seat', ['kiorly_finance'], [seat({ verticals: ['PHARMACY'] })]),
      await deny('marketplace_product_seat', ['kiorly_finance'], [seat({ productScope: 'marketplace' })]),
      await deny('revoked_seat', ['kiorly_finance'], [seat({ status: 'REVOKED' })]),
      await deny('expired_seat', ['kiorly_finance'], [seat({ effectiveUntil: '2020-01-01T00:00:00Z' })]),
    ];
    // Exact denial codes: scope misses are 404 (organisation not in scope); seats without an effective business seat are 403.
    expect(out.map((o) => `${o.label}:${o.status}:${o.revenue}`)).toEqual([
      'other_org:404:false', 'other_tenant:404:false', 'country_sa_org_with_eg_seat:404:false', 'product_pharmacy_seat:404:false',
      'marketplace_product_seat:403:false', 'revoked_seat:403:false', 'expired_seat:403:false',
    ]);
    // The denial must come from scope, not from an accident: the same token with a covering seat is allowed.
    const ok = await c.http().get(`${B}/org_a`).set(await tok(['kiorly_finance'], 'rev_ok_seat', [seat({ organizations: ['can_a'], tenants: ['org_a'] })]));
    expect(ok.status).toBe(200);
    expect(ok.body.revenue.status).toBe('VERIFIED');
  });

  it('org with no subscription row: UNAVAILABLE with null totals (not zero)', async () => {
    const r = await c.http().get(`${B}/org_none`).set(await tok(['kiorly_finance'], 'rev_none'));
    expect(r.status).toBe(200);
    expect(r.body.revenue.status).toBe('UNAVAILABLE');
    expect(r.body.revenue.statusReasons).toEqual(['NO_SUBSCRIPTION_ROW_FOR_ORG']);
    expect(r.body.revenue.totalsByCurrency).toBeNull();
    expect(r.body.revenue.subscriptions).toEqual([]);
  });

  it('billing door not configured: UNAVAILABLE NOT_CONFIGURED, nothing invented', async () => {
    setDoor(undefined);
    const r = await c.http().get(`${B}/org_a`).set(await tok(['kiorly_finance'], 'rev_noconf'));
    expect(r.status).toBe(200);
    expect(r.body.revenue.status).toBe('UNAVAILABLE');
    expect(r.body.revenue.statusReasons).toEqual(['NOT_CONFIGURED']);
    expect(r.body.revenue.totalsByCurrency).toBeNull();
    expect(r.body.revenue.source.freshness).toBe('unavailable');
  });

  it('snapshot older than 24 hours: STALE, original currency SAR preserved', async () => {
    const r = await c.http().get(`${B}/org_sa`).set(await tok(['platform_owner'], 'rev_stale'));
    expect(r.status).toBe(200);
    expect(r.body.revenue.status).toBe('STALE');
    expect(r.body.revenue.statusReasons).toContain('SNAPSHOT_OLDER_THAN_THRESHOLD');
    expect(r.body.revenue.totalsByCurrency).toEqual([
      { currency: 'SAR', paidMrrMinor: 40_000, paidArrMinor: 480_000, atRiskMrrMinor: 0, atRiskArrMinor: 0, paidSubscriptions: 1, atRiskSubscriptions: 0 },
    ]);
  });
});
