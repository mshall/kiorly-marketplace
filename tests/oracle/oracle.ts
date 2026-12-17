/**
 * Independent expected-result oracle (Workstream C). It computes what every headline number MUST be from a generated synthetic dataset using its own, deliberately
 * naive code: plain loops, integer arithmetic, no import from apps/api (production) so a bug in a production function can never hide in the oracle too.
 * Definitions are the ones the product documents (PROV_REVENUE_DEFINITION, catalogue section 3.2), restated here independently:
 *   paid     = subscription ACTIVE with a contracted amount above zero (a free plan is ACTIVE but not paid; a trial is never paid)
 *   at risk  = PAST_DUE (a paid-plan subscription whose payment failed); never added to paid MRR
 *   MRR      = sum of monthly-equivalent net contracted amounts of paid subscriptions, per currency; ARR = 12 x MRR
 *   customer = unique organisation (a multi-product organisation is ONE customer with several subscriptions)
 */
import type { Dataset, SynOrg, SynSubscription } from '../../tools/synthetic/src/types';

type Money = Record<string, number>; // currency -> minor units
const add = (m: Money, k: string, v: number): void => { m[k] = (m[k] ?? 0) + v; };

export interface CommissionRule { bps: number; capMinor: number | null }
/** Only Egypt has an active rule in the test fixtures (the others are proposals). A market with no rule accrues 0. */
export const DEFAULT_COMMISSION_RULES: Record<string, { first: CommissionRule; repeat: CommissionRule }> = {
  EG: { first: { bps: 1500, capMinor: 15000 }, repeat: { bps: 0, capMinor: null } },
};

export interface Expected {
  uniqueOrgs: number;
  prospects: number;
  leads: number;
  providers: number; // registered organisations (everything past PROSPECT and LEAD)
  byLifecycle: Record<string, number>;
  byVertical: Record<string, number>;
  byMarket: Record<string, number>;
  neverSubscribed: number;
  trialOrgs: number;
  freeOrgs: number;
  payingOrgs: number;
  atRiskOrgs: number;
  /** Organisations the executive dashboard counts as paying: paid-status rows (ACTIVE or at risk) with a non-zero amount. */
  payingOrAtRiskOrgs: number;
  payingInactiveOrgs: number;
  cancelledOrgs: number;
  reactivatedOrgs: number;
  neverLoggedIn: number;
  meaningfullyActiveOrgs: number;
  subscriptionRows: number;
  paidSubscriptionRows: number;
  mrr: Money;
  arr: Money;
  atRiskMrr: Money;
  trialValue: Money; // not revenue
  arpc: Money; // per paying organisation, half up
  discountsMonthly: Money; // discount carried by paid subscriptions
  invoicedNet: Money;
  collections: Money; // paid charges minus refunds
  refunds: Money;
  gmv: Money; // current-period completed paid bookings
  commissionNet: Money; // current period
  costApproved: Money; // approved, actual (not forecast), excluding acquisition spend
  acquisitionApproved: Money; // approved acquisition spend, reported beside contribution
  contributionSaasOnly: Money; // MRR - approved cost
  funnelBps: { leadToRegistered: number | null; registeredToTrial: number | null; trialToPaying: number | null };
  signals: { subscriptionsPerOrgMax: number; orgsWithMultipleSubscriptions: number };
}

const PAID = (s: SynSubscription): boolean => s.status === 'ACTIVE' && s.mrrMinor > 0 && s.plan === 'PAID';
const DAY = 86_400_000;

function bps(num: number, den: number): number | null { return den > 0 ? Math.floor((num * 10_000) / den + 0.5) : null; }

export function expectedCommission(rules: typeof DEFAULT_COMMISSION_RULES, market: string, known: boolean, basis: number): number {
  const m = rules[market]; if (!m) return 0;
  const r = known ? m.repeat : m.first;
  if (r.bps <= 0 || basis <= 0) return 0;
  let v = Math.floor((basis * r.bps) / 10_000 + 0.5);
  if (r.capMinor != null && v > r.capMinor) v = r.capMinor;
  return v;
}

/**
 * Expected commission of one booking after its refunds. A refund reverses the share of the original commission equal to the share of the basis refunded
 * (capped at 100%). Per-step rounding in the product may differ by at most one minor unit per refund step; callers compare with that tolerance.
 */
export function expectedBookingCommission(rules: typeof DEFAULT_COMMISSION_RULES, market: string, known: boolean, basis: number, refunds: number[]): { net: number; tolerance: number } {
  const c = expectedCommission(rules, market, known, basis);
  const refunded = Math.min(basis, refunds.reduce((a, b) => a + b, 0));
  const reversed = basis > 0 ? Math.floor((c * refunded) / basis + 0.5) : 0;
  return { net: c - reversed, tolerance: refunds.length };
}

export function oracle(d: Dataset, rules = DEFAULT_COMMISSION_RULES): Expected {
  const asOf = Date.parse(d.asOf);
  const subsOf = new Map<string, SynSubscription[]>();
  for (const s of d.subscriptions) { const a = subsOf.get(s.orgId) ?? []; a.push(s); subsOf.set(s.orgId, a); }

  const e: Expected = {
    uniqueOrgs: d.orgs.length, prospects: 0, leads: 0, providers: 0, byLifecycle: {}, byVertical: {}, byMarket: {}, neverSubscribed: 0, trialOrgs: 0, freeOrgs: 0, payingOrgs: 0, atRiskOrgs: 0, payingOrAtRiskOrgs: 0,
    payingInactiveOrgs: 0, cancelledOrgs: 0, reactivatedOrgs: 0, neverLoggedIn: 0, meaningfullyActiveOrgs: 0, subscriptionRows: d.subscriptions.length, paidSubscriptionRows: 0,
    mrr: {}, arr: {}, atRiskMrr: {}, trialValue: {}, arpc: {}, discountsMonthly: {}, invoicedNet: {}, collections: {}, refunds: {}, gmv: {}, commissionNet: {}, costApproved: {}, acquisitionApproved: {}, contributionSaasOnly: {},
    funnelBps: { leadToRegistered: null, registeredToTrial: null, trialToPaying: null }, signals: { subscriptionsPerOrgMax: 0, orgsWithMultipleSubscriptions: 0 },
  };

  const payingOrgsByCur: Record<string, Set<string>> = {};
  for (const o of d.orgs) {
    e.byLifecycle[o.lifecycle] = (e.byLifecycle[o.lifecycle] ?? 0) + 1;
    e.byVertical[o.vertical] = (e.byVertical[o.vertical] ?? 0) + 1;
    e.byMarket[o.market] = (e.byMarket[o.market] ?? 0) + 1;
    if (o.lifecycle === 'PROSPECT') e.prospects++; else if (o.lifecycle === 'LEAD') e.leads++; else e.providers++;
    if (o.lastLoginAt === null) e.neverLoggedIn++;
    if (o.meaningfulActiveDays30 > 0) e.meaningfullyActiveOrgs++;
    const subs = subsOf.get(o.id) ?? [];
    e.signals.subscriptionsPerOrgMax = Math.max(e.signals.subscriptionsPerOrgMax, subs.length);
    const live = subs.filter((s) => s.status !== 'CANCELLED').length;
    if (live > 1 || subs.length > 1) e.signals.orgsWithMultipleSubscriptions++;
    const isProvider = o.lifecycle !== 'PROSPECT' && o.lifecycle !== 'LEAD';
    if (isProvider && subs.length === 0) e.neverSubscribed++;
    if (subs.some((s) => s.status === 'TRIALING')) e.trialOrgs++;
    if (subs.some((s) => s.status === 'ACTIVE' && s.plan === 'FREE')) e.freeOrgs++;
    const paidSubs = subs.filter(PAID);
    if (paidSubs.length) {
      e.payingOrgs++;
      // paying but inactive: signed in more than 60 days ago, or never
      const idleDays = o.lastLoginAt === null ? Infinity : (asOf - Date.parse(o.lastLoginAt)) / DAY;
      if (idleDays > 60) e.payingInactiveOrgs++;
      for (const s of paidSubs) (payingOrgsByCur[s.currency] ??= new Set()).add(o.id);
    }
    if (subs.some((s) => s.status === 'PAST_DUE')) e.atRiskOrgs++;
    if (paidSubs.length || subs.some((s) => s.status === 'PAST_DUE' && s.mrrMinor > 0)) e.payingOrAtRiskOrgs++;
    if (subs.length > 0 && subs.every((s) => s.status === 'CANCELLED')) e.cancelledOrgs++;
    if (subs.some((s) => s.reactivatesSubscriptionId !== null && s.status === 'ACTIVE')) e.reactivatedOrgs++;
  }

  for (const s of d.subscriptions) {
    if (PAID(s)) { e.paidSubscriptionRows++; add(e.mrr, s.currency, s.mrrMinor); add(e.discountsMonthly, s.currency, s.discountMonthlyMinor); }
    if (s.status === 'PAST_DUE') add(e.atRiskMrr, s.currency, s.mrrMinor);
    if (s.status === 'TRIALING') add(e.trialValue, s.currency, s.mrrMinor);
  }
  for (const c of Object.keys(e.mrr)) {
    e.arr[c] = e.mrr[c]! * 12;
    const n = payingOrgsByCur[c]?.size ?? 0;
    if (n > 0) e.arpc[c] = Math.floor((e.mrr[c]! * 2 + n) / (2 * n));
  }

  const period = d.period;
  for (const inv of d.invoices) if (inv.status !== 'VOID') add(e.invoicedNet, inv.currency, inv.netMinor);
  for (const p of d.payments) { if (p.kind === 'CHARGE') add(e.collections, p.currency, p.amountMinor); else { add(e.collections, p.currency, -p.amountMinor); add(e.refunds, p.currency, p.amountMinor); } }

  // marketplace: current-period completed paid bookings and their commission (refunds are reversals of the same booking)
  const byBooking = new Map<string, { market: string; currency: string; known: boolean; basis: number; refunds: number[]; inPeriod: boolean }>();
  for (const b of d.bookings) {
    const row = byBooking.get(b.bookingRef) ?? { market: b.market, currency: b.currency, known: b.patientKnownToFacility, basis: 0, refunds: [], inPeriod: b.at.slice(0, 7) === period };
    if (b.type === 'COMPLETED_PAID') row.basis = b.collectedServiceMinor;
    if (b.type === 'REFUND_PARTIAL' || b.type === 'REFUND_FULL') row.refunds.push(b.refundServiceMinor);
    byBooking.set(b.bookingRef, row);
  }
  for (const b of byBooking.values()) {
    if (!b.inPeriod || b.basis === 0) continue;
    add(e.gmv, b.currency, b.basis);
    add(e.commissionNet, b.currency, expectedBookingCommission(rules, b.market, b.known, b.basis, b.refunds).net);
  }

  for (const c of d.costLines) {
    if (!c.approved || c.sourceClass === 'FORECAST' || c.period !== period) continue;
    add(c.category.startsWith('ACQUISITION') ? e.acquisitionApproved : e.costApproved, c.currency, c.amountMinor);
  }
  for (const cur of new Set([...Object.keys(e.mrr), ...Object.keys(e.costApproved)])) e.contributionSaasOnly[cur] = (e.mrr[cur] ?? 0) - (e.costApproved[cur] ?? 0);

  // funnel over organisations ever reaching each stage
  const reached = (o: SynOrg, stage: 'REGISTERED' | 'TRIAL' | 'PAYING'): boolean => {
    const ord = ['PROSPECT', 'LEAD', 'REGISTERED', 'TRIAL', 'PAYING'];
    const l = d.leads.find((x) => x.orgId === o.id);
    return !!l && ord.indexOf(l.stage) >= ord.indexOf(stage);
  };
  const nLead = d.orgs.filter((o) => d.leads.some((l) => l.orgId === o.id)).length;
  const nReg = d.orgs.filter((o) => reached(o, 'REGISTERED')).length;
  const nTrial = d.orgs.filter((o) => reached(o, 'TRIAL')).length;
  const nPay = d.orgs.filter((o) => reached(o, 'PAYING')).length;
  e.funnelBps = { leadToRegistered: bps(nReg, nLead), registeredToTrial: bps(nTrial, nReg), trialToPaying: bps(nPay, nTrial) };
  return e;
}
