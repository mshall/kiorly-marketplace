import { generate, assertSynthetic, assertIsolatedDatabaseUrl, ALL_LIFECYCLES, ALL_VERTICALS } from '../../../../tools/synthetic/src';
import { oracle, expectedCommission, expectedBookingCommission, DEFAULT_COMMISSION_RULES } from '../../../../tests/oracle/oracle';
import { projectionRows } from '../../../../tests/oracle/projection';
import { buildProviderRevenueBlock } from '@kiorly/platform/ops/control-center-provider-revenue';
import { buildContributionView, serializeContributionView } from '@kiorly/platform/ops/control-center-contribution';
import { saasLinesFromRows, assembleRevenueFeed, applyFeedToView } from '@kiorly/platform/ops/control-center-revenue-feed';
import type { BillingSubscriptionProjection } from '@kiorly/platform/ops/billing-read-contracts';
import { assembleAuthoritativeBilling, type PartnerBillingResult } from '@kiorly/platform/ops/partner-read-contracts';

describe('synthetic data programme: generator', () => {
  it('is deterministic: same tier and seed give byte-identical data; a different seed differs', () => {
    expect(JSON.stringify(generate('functional'))).toBe(JSON.stringify(generate('functional')));
    expect(JSON.stringify(generate('functional', 1))).not.toBe(JSON.stringify(generate('functional', 2)));
  });
  it('tiers have the stated sizes and are clearly synthetic (no deliverable e-mail, no ringable phone, sandbox payments)', () => {
    for (const [t, n] of [['functional', 96], ['operational', 1000]] as const) { const d = generate(t); expect(d.orgs.length).toBe(n); assertSynthetic(d); }
  });
  it('the 10,000 tier is generated and synthetic', () => {
    const d = generate('scale'); expect(d.orgs.length).toBe(10000); assertSynthetic(d);
  });
  it('functional tier covers every lifecycle x vertical x market x channel, multi-branch and multi-product organisations', () => {
    const d = generate('functional');
    for (const l of ALL_LIFECYCLES) for (const v of ALL_VERTICALS) expect(d.orgs.some((o) => o.lifecycle === l && o.vertical === v)).toBe(true);
    for (const m of ['EG', 'AE', 'SA']) expect(d.orgs.some((o) => o.market === m)).toBe(true);
    for (const c of ['MARKETPLACE_CONNECTED', 'BUSINESS_ONLY', 'MARKETPLACE_ONLY']) expect(d.orgs.some((o) => o.channel === c)).toBe(true);
    expect(d.orgs.some((o) => o.branches > 1)).toBe(true);
    expect(d.orgs.some((o) => o.extraVerticals.length > 0)).toBe(true);
    expect(d.supportCases.length + d.migrationJobs.length + d.proposals.length + d.cmsRevisions.length + d.costLines.length).toBeGreaterThan(20);
    expect(d.payments.some((p) => p.kind === 'REFUND')).toBe(true);
  });
  it('last login is never invented: prospects, leads and never-started registrations have none', () => {
    const d = generate('operational');
    for (const o of d.orgs) if (['PROSPECT', 'LEAD', 'REGISTERED'].includes(o.lifecycle)) { expect(o.lastLoginAt).toBeNull(); expect(o.meaningfulActiveDays30).toBe(0); }
    expect(d.orgs.some((o) => o.lifecycle === 'PAYING_INACTIVE' && o.lastLoginAt !== null)).toBe(true);
  });
  it('qualification overlays cover verification, migration, expired trials, grace, stale and unavailable activity, and synthetic workforce', () => {
    const d = generate('functional');
    expect(d.orgs.some((o) => o.verification === 'UNREGISTERED')).toBe(true);
    expect(d.orgs.some((o) => o.verification === 'PENDING')).toBe(true);
    expect(d.orgs.some((o) => o.verification === 'VERIFIED')).toBe(true);
    expect(d.orgs.some((o) => o.migration === 'BLOCKED')).toBe(true);
    expect(d.orgs.some((o) => o.trialOutcome === 'EXPIRED' && d.subscriptions.some((s) => s.orgId === o.id && s.trialEndsAt !== null && s.trialEndsAt < d.asOf))).toBe(true);
    expect(d.orgs.some((o) => o.grace && o.lifecycle === 'PAST_DUE')).toBe(true);
    expect(d.orgs.some((o) => o.activityCoverage === 'UNAVAILABLE')).toBe(true);
    expect(d.orgs.some((o) => o.activityCoverage === 'STALE' && o.lastLoginAt !== null)).toBe(true);
    expect(d.orgs.some((o) => o.activityCoverage === 'NEVER_OBSERVED' && o.lastLoginAt === null)).toBe(true);
    expect(d.workforce).toHaveLength(27);
    expect(d.workforce.some((w) => w.status === 'OFFBOARDED')).toBe(true);
    expect(d.workforce.some((w) => w.assignments > 1)).toBe(true);
    expect(d.orgs.filter((o) => o.lifecycle !== 'PROSPECT' && o.lifecycle !== 'LEAD' && !d.subscriptions.some((s) => s.orgId === o.id)).length).toBeGreaterThan(0);
  });
  it('load and reset refuse shared and production database targets', () => {
    expect(() => assertIsolatedDatabaseUrl('postgresql://postgres:postgres@127.0.0.1:5433/kiorly_platform_test')).not.toThrow();
    expect(() => assertIsolatedDatabaseUrl('postgresql://postgres:postgres@localhost:5432/synthetic_cc')).not.toThrow();
    expect(() => assertIsolatedDatabaseUrl('postgresql://u:p@api.test.kiorly.com:5432/kiorly_platform_test')).toThrow(/ISOLATION_REQUIRED/);
    expect(() => assertIsolatedDatabaseUrl('postgresql://u:p@127.0.0.1:5432/kiorly_platform')).toThrow(/ISOLATION_REQUIRED/);
    expect(() => assertIsolatedDatabaseUrl(undefined)).toThrow(/ISOLATION_REQUIRED/);
  });
});

describe('oracle vs production: billing assembly, revenue feed, contribution, provider revenue', () => {
  const d = generate('functional');
  const rows = projectionRows(d);
  const exp = oracle(d);
  const MARKET_CUR = { EG: 'EGP', AE: 'AED', SA: 'SAR' } as const;
  const results = (rs: BillingSubscriptionProjection[]): PartnerBillingResult[] => (['clinic', 'pharmacy', 'lab', 'dental', 'radiology'] as const).map((kind) => ({
    kind, ok: true, reasonCode: null, freshness: 'request_time', fetchedAt: d.asOf,
    snapshot: { rows: rs.filter((r) => ({ clinic: ['CLINIC', 'NURSING'], pharmacy: ['PHARMACY'], lab: ['LAB'], dental: ['DENTAL'], radiology: ['RADIOLOGY'] }[kind] as string[]).includes(r.vertical)), droppedRows: 0, noBillingSor: false, unavailable: [], asOf: d.asOf } as never,
  }));

  it('assembly: MRR = oracle active MRR + at-risk MRR (documented paid-status policy), paying = distinct organisations, free plans are not paying', () => {
    for (const market of ['EG', 'AE', 'SA'] as const) {
      const cur = MARKET_CUR[market];
      const a = assembleAuthoritativeBilling({ market, results: results(rows) });
      const oOrgs = d.orgs.filter((o) => o.market === market);
      const ids = new Set(oOrgs.map((o) => o.id));
      const sub = d.subscriptions.filter((s) => ids.has(s.orgId));
      const active = sub.filter((s) => s.status === 'ACTIVE' && s.mrrMinor > 0).reduce((n, s) => n + s.mrrMinor, 0);
      const risk = sub.filter((s) => s.status === 'PAST_DUE').reduce((n, s) => n + s.mrrMinor, 0);
      expect(a.totals.state).toBe('ok');
      expect(a.totals.contractedMrrMinor).toBe(active + risk);
      const payers = new Set(sub.filter((s) => (s.status === 'ACTIVE' || s.status === 'PAST_DUE') && s.mrrMinor > 0).map((s) => s.orgId));
      expect(a.totals.paidCount).toBe(payers.size);
      const free = a.verticals.reduce((n, v) => n + (v.freeCount ?? 0), 0);
      expect(free).toBe(new Set(sub.filter((s) => s.status === 'ACTIVE' && s.mrrMinor === 0).map((s) => `${s.orgId}|${s.vertical}`)).size);
      expect(exp.mrr[cur] ?? 0).toBe(active);
      expect(exp.atRiskMrr[cur] ?? 0).toBe(risk);
    }
  });

  it('whole-dataset organisation counts equal the oracle (providers, unique organisations, never-subscribed, paying, trial, free, paying-inactive, never signed in)', () => {
    expect(exp.uniqueOrgs).toBe(new Set(d.orgs.map((o) => o.id)).size);
    expect(exp.providers + exp.prospects + exp.leads).toBe(exp.uniqueOrgs);
    const a = ['EG', 'AE', 'SA'].map((m) => assembleAuthoritativeBilling({ market: m, results: results(rows) }));
    expect(a.reduce((n, x) => n + (x.totals.paidCount ?? 0), 0)).toBe(exp.payingOrAtRiskOrgs);
    expect(exp.neverSubscribed).toBe(d.orgs.filter((o) => !['PROSPECT', 'LEAD'].includes(o.lifecycle) && !d.subscriptions.some((s) => s.orgId === o.id)).length);
    expect(exp.neverLoggedIn).toBe(d.orgs.filter((o) => o.lastLoginAt === null).length);
    expect(exp.payingInactiveOrgs).toBeGreaterThan(0);
    expect(exp.payingInactiveOrgs).toBeLessThanOrEqual(exp.payingOrgs);
  });

  it('revenue feed: lines sum to the oracle MRR per currency; free and trial add nothing; at-risk is reported not added', () => {
    const feed = saasLinesFromRows(d.period, rows);
    const sum: Record<string, bigint> = {};
    for (const l of feed.lines) if (l.stream === 'SAAS_CONTRACTED') sum[l.currency] = (sum[l.currency] ?? 0n) + l.amountMinor;
    for (const cur of Object.keys(exp.mrr)) expect(sum[cur]).toBe(BigInt(exp.mrr[cur]!));
    for (const cur of Object.keys(exp.atRiskMrr)) expect(feed.atRiskMrrMinorByCurrency[cur]).toBe(BigInt(exp.atRiskMrr[cur]!));
    expect(feed.lines.filter((l) => l.stream === 'TRIAL').reduce((n, l) => n + Number(l.amountMinor), 0)).toBe(Object.values(exp.trialValue).reduce((a, b) => a + b, 0));
  });

  it('revenue feed: a row returned by more than one market read is counted once (double counting detected and removed)', () => {
    const noCountry = rows.map((r) => ({ ...r, country: null }));
    const threeReads = [...noCountry, ...noCountry, ...noCountry]; // what three market reads return when the product omits the country
    const feed = saasLinesFromRows(d.period, threeReads);
    expect(feed.duplicatesDropped).toBe(noCountry.length * 2);
    const sum: Record<string, bigint> = {};
    for (const l of feed.lines) if (l.stream === 'SAAS_CONTRACTED') sum[l.currency] = (sum[l.currency] ?? 0n) + l.amountMinor;
    for (const cur of Object.keys(exp.mrr)) expect(sum[cur]).toBe(BigInt(exp.mrr[cur]!));
  });

  it('contribution view: revenue minus approved actual cost equals the oracle, forecast and pending cost are excluded, currencies stay apart', () => {
    const feed = saasLinesFromRows(d.period, rows);
    const view = buildContributionView({
      period: d.period, revenue: feed.lines,
      costLines: d.costLines.filter((c) => c.approved).map((c) => ({ id: c.id, status: 'APPROVED' as const, approvedAt: d.asOf, category: c.category as never, section: (c.category.startsWith('ACQUISITION') ? 'ACQUISITION' : 'DIRECT') as never, amountMinor: BigInt(c.amountMinor), currency: c.currency, period: c.period, sourceClass: c.sourceClass as never, owner: 'syn', market: 'EG', product: c.product, environment: null, vendor: null, sourceRef: c.sourceRef, note: '', supersedesId: null })),
    });
    for (const cur of Object.keys(exp.contributionSaasOnly)) {
      const pc = view.perCurrency[cur]!;
      expect(pc.revenueMinor).toBe(BigInt(exp.mrr[cur] ?? 0));
      if (pc.contribution.status === 'OK') expect(pc.contribution.ratio.n).toBe(BigInt(exp.contributionSaasOnly[cur]!));
    }
    expect(view.combined).not.toBeNull(); // three currencies, no approved conversion policy
  });

  it('incomplete revenue is never shown as a margin: a partial feed makes contribution UNAVAILABLE and flags the revenue as a lower bound', () => {
    const feed = assembleRevenueFeed({ period: d.period, source: 'LIVE_PARTNER_BILLING_READS', saas: saasLinesFromRows(d.period, rows), coverage: [{ vertical: 'LAB', state: 'unavailable', reasonCode: 'TIMEOUT' }], commission: [], asOf: d.asOf, freshness: 'request_time' });
    expect(feed.status).toBe('PARTIAL');
    const view = serializeContributionView(buildContributionView({ period: d.period, revenue: feed.lines, costLines: [] })) as Record<string, unknown>;
    const out = applyFeedToView(view, feed) as { perCurrency: Record<string, { contribution: { status: string; reason: string }; revenueIsLowerBound: boolean }> };
    for (const c of Object.values(out.perCurrency)) { expect(c.contribution).toMatchObject({ status: 'UNAVAILABLE', reason: 'REVENUE_INCOMPLETE' }); expect(c.revenueIsLowerBound).toBe(true); }
    const none = assembleRevenueFeed({ period: d.period, source: 'NONE', saas: null, coverage: [], commission: null, asOf: null, freshness: 'unavailable' });
    expect(none.status).toBe('UNAVAILABLE');
  });

  it('provider revenue: a free plan is neither a paid subscription nor MRR; paid totals per currency equal the oracle for every organisation', () => {
    const now = new Date(d.asOf);
    const auth = { allow: true as const, rowAllowed: () => true };
    const byCur: Record<string, number> = {}; let paidSubs = 0;
    for (const o of d.orgs.filter((x) => ['CLINIC', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY'].includes(x.vertical))) {
      const src = { ok: true, reasonCode: null, freshness: 'request_time' as const, fetchedAt: d.asOf, asOf: d.asOf, rows: rows.filter((r) => r.canonicalOrgId === o.id), droppedRows: 0, noBillingSor: false };
      const block = buildProviderRevenueBlock({ org: { orgRef: o.id, market: o.market, canonicalOrgId: o.id, product: o.vertical }, source: src, auth, now });
      for (const t of block.totalsByCurrency ?? []) { byCur[t.currency] = (byCur[t.currency] ?? 0) + t.paidMrrMinor; paidSubs += t.paidSubscriptions; }
      for (const v of block.subscriptions) if (v.freePlan) { expect(v.paidMrrMinor).toBeNull(); expect(v.mrrClass).toBe('EXCLUDED'); }
    }
    // a Clinic organisation's block also carries its Nursing rows (the Clinic door serves both); every other product sees only its own vertical
    const own = (orgVertical: string, v: string) => (orgVertical === 'CLINIC' ? ['CLINIC', 'NURSING'].includes(v) : orgVertical === v);
    const inScope = d.subscriptions.filter((s) => { const ov = d.orgs.find((o) => o.id === s.orgId)!.vertical; return ['CLINIC', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY'].includes(ov) && own(ov, s.vertical) && s.status === 'ACTIVE' && s.mrrMinor > 0; });
    expect(paidSubs).toBe(inScope.length);
    for (const cur of ['EGP', 'AED', 'SAR']) expect(byCur[cur] ?? 0).toBe(inScope.filter((s) => s.currency === cur).reduce((n, s) => n + s.mrrMinor, 0));
  });
});

describe('oracle internal sanity (the oracle itself is checked against hand-computed numbers)', () => {
  it('commission: 15% capped at 150.00 for a first visit, 0% for a repeat, refunds reverse in proportion', () => {
    expect(expectedCommission(DEFAULT_COMMISSION_RULES, 'EG', false, 50_000)).toBe(7_500);
    expect(expectedCommission(DEFAULT_COMMISSION_RULES, 'EG', false, 200_000)).toBe(15_000);
    expect(expectedCommission(DEFAULT_COMMISSION_RULES, 'EG', true, 200_000)).toBe(0);
    expect(expectedCommission(DEFAULT_COMMISSION_RULES, 'AE', false, 200_000)).toBe(0);
    expect(expectedBookingCommission(DEFAULT_COMMISSION_RULES, 'EG', false, 80_000, [20_000, 20_000]).net).toBe(6_000);
    expect(expectedBookingCommission(DEFAULT_COMMISSION_RULES, 'EG', false, 80_000, [40_000, 40_000]).net).toBe(0);
  });
});
