import {
  TIER_SIZES, type Channel, type Currency, type Dataset, type Lifecycle, type Market, type SubStatus, type SynActivity, type SynBookingEvent, type SynCmsRevision,
  type SynCostLine, type SynInvoice, type SynLead, type SynMigrationJob, type SynOrg, type SynPaymentEvent, type SynProposal, type SynSubscription, type SynSupportCase,
  type SynWorkforce, type Tier, type Vertical, type WorkforceRole,
} from './types';

/** mulberry32: small, fast, deterministic. Same seed, same dataset, on every machine. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const ALL_VERTICALS: readonly Vertical[] = ['CLINIC', 'DENTAL', 'PHARMACY', 'LAB', 'RADIOLOGY', 'NURSING'];
export const ALL_LIFECYCLES: readonly Lifecycle[] = ['PROSPECT', 'LEAD', 'REGISTERED', 'ONBOARDING_INCOMPLETE', 'TRIAL', 'FREE', 'PAYING', 'PAYING_INACTIVE', 'PAST_DUE', 'CANCELLED', 'CHURNED', 'REACTIVATED'];
const MARKETS: readonly Market[] = ['EG', 'AE', 'SA'];
const CURRENCY: Record<Market, Currency> = { EG: 'EGP', AE: 'AED', SA: 'SAR' };
const CHANNELS: readonly Channel[] = ['MARKETPLACE_CONNECTED', 'BUSINESS_ONLY', 'MARKETPLACE_ONLY'];
/** Monthly list price in minor units per vertical (synthetic price book, EGP basis; AED and SAR scaled). */
const BASE_PRICE: Record<Vertical, number> = { CLINIC: 150_000, DENTAL: 180_000, PHARMACY: 120_000, LAB: 200_000, RADIOLOGY: 250_000, NURSING: 90_000 };
const SCALE: Record<Currency, number> = { EGP: 1, AED: 0.075, SAR: 0.077 };
/** Relative weights of the lifecycle states in the weighted part of a tier. */
const WEIGHT: Record<Lifecycle, number> = { PROSPECT: 8, LEAD: 8, REGISTERED: 6, ONBOARDING_INCOMPLETE: 8, TRIAL: 12, FREE: 8, PAYING: 26, PAYING_INACTIVE: 6, PAST_DUE: 5, CANCELLED: 5, CHURNED: 5, REACTIVATED: 3 };

export const AS_OF = '2026-12-17T12:00:00.000Z';
const DAY = 86_400_000;
const asOfMs = Date.parse(AS_OF);
const iso = (ms: number): string => new Date(ms).toISOString();
const pad = (n: number, w: number): string => String(n).padStart(w, '0');
const periodOf = (ms: number): string => iso(ms).slice(0, 7);

const NAME_A = ['Nile', 'Delta', 'Palm', 'Falcon', 'Oasis', 'Cedar', 'Pearl', 'Dune', 'Lotus', 'Harbor', 'Summit', 'Amber'];
const NAME_B: Record<Vertical, string> = { CLINIC: 'Clinic', DENTAL: 'Dental Studio', PHARMACY: 'Pharmacy', LAB: 'Laboratory', RADIOLOGY: 'Imaging Centre', NURSING: 'Home Nursing' };

/** Round half up on integers (matches how money is rounded everywhere in the product; kept local so the generator has no production import). */
const roundDiv = (n: number, d: number): number => Math.floor((n * 2 + d) / (2 * d));

export function generate(tier: Tier, seed = 20261217): Dataset {
  const r = rng(seed ^ TIER_SIZES[tier]);
  const total = TIER_SIZES[tier];
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const cover = ALL_LIFECYCLES.length * ALL_VERTICALS.length; // 72: every lifecycle x vertical combination appears at least once
  const wheel: Lifecycle[] = [];
  for (const l of ALL_LIFECYCLES) for (let i = 0; i < WEIGHT[l]; i++) wheel.push(l);

  const orgs: SynOrg[] = []; const subs: SynSubscription[] = []; const invoices: SynInvoice[] = []; const payments: SynPaymentEvent[] = [];
  const bookings: SynBookingEvent[] = []; const leads: SynLead[] = []; const activity: SynActivity[] = [];
  const support: SynSupportCase[] = []; const migrations: SynMigrationJob[] = []; const proposals: SynProposal[] = [];
  let subN = 0; let invN = 0; let payN = 0; let bkN = 0;

  const newSub = (o: SynOrg, vertical: Vertical, status: SubStatus, plan: SynSubscription['plan'], startedAt: number, extra: Partial<SynSubscription> = {}): SynSubscription => {
    const cur = CURRENCY[o.market];
    const list = plan === 'FREE' || plan === 'TRIAL' ? Math.round(BASE_PRICE[vertical] * SCALE[cur]) : Math.round(BASE_PRICE[vertical] * SCALE[cur]);
    const annual = r() < 0.25;
    const disc = plan === 'PAID' && r() < 0.3 ? Math.round(list * pick([0.05, 0.1, 0.2])) : 0;
    // Annual plans are priced as 10 months for 12; the projection reports the monthly equivalent, rounded half up.
    const monthlyEq = annual && plan === 'PAID' ? roundDiv(list * 10, 12) : list;
    const s: SynSubscription = {
      id: `SYN-SUB-${pad(++subN, 7)}`, orgId: o.id, vertical, market: o.market, currency: cur, status, interval: annual ? 'ANNUAL' : 'MONTHLY',
      listMonthlyMinor: list, discountMonthlyMinor: disc, mrrMinor: plan === 'FREE' ? 0 : plan === 'TRIAL' ? list : monthlyEq - disc,
      startedAt: iso(startedAt), trialEndsAt: plan === 'TRIAL' ? iso(asOfMs + 7 * DAY) : null, cancelledAt: null, reactivatesSubscriptionId: null, plan, ...extra,
    };
    subs.push(s); return s;
  };

  for (let i = 0; i < total; i++) {
    const idx = i + 1;
    const lifecycle: Lifecycle = i < cover ? ALL_LIFECYCLES[i % ALL_LIFECYCLES.length]! : pick(wheel);
    const vertical: Vertical = i < cover ? ALL_VERTICALS[Math.floor(i / ALL_LIFECYCLES.length)]! : pick(ALL_VERTICALS);
    const market: Market = i < cover ? MARKETS[i % 3]! : pick(MARKETS);
    const channel: Channel = i < cover ? CHANNELS[(i + Math.floor(i / 3)) % 3]! : pick(CHANNELS);
    const createdMs = asOfMs - Math.floor(30 + r() * 330) * DAY;
    const multi = r() < 0.12 && lifecycle !== 'PROSPECT' && lifecycle !== 'LEAD' ? [pick(ALL_VERTICALS.filter((v) => v !== vertical))] : [];
    const org: SynOrg = {
      id: `SYN-ORG-${pad(idx, 6)}`, synthetic: true, name: `SYN ${pick(NAME_A)} ${NAME_B[vertical]} ${idx}`, vertical, extraVerticals: multi, market, lifecycle, channel,
      branches: r() < 0.3 ? 2 + Math.floor(r() * 5) : 1, email: `syn-${pad(idx, 6)}@synthetic.invalid`, phone: `+999 0000 ${pad(idx, 6)}`,
      createdAt: iso(createdMs), lastLoginAt: null, meaningfulActiveDays30: 0,
      verification: lifecycle === 'PROSPECT' || lifecycle === 'LEAD' ? 'UNREGISTERED' : lifecycle === 'REGISTERED' || lifecycle === 'ONBOARDING_INCOMPLETE' ? 'PENDING' : 'VERIFIED',
      onboarding: lifecycle === 'PROSPECT' || lifecycle === 'LEAD' ? 'NOT_STARTED' : lifecycle === 'REGISTERED' || lifecycle === 'ONBOARDING_INCOMPLETE' ? 'INCOMPLETE' : 'COMPLETE',
      migration: 'NONE',
      activityCoverage: 'NEVER_OBSERVED',
      trialOutcome: 'NONE',
      grace: false,
    };
    orgs.push(org);

    // ---- activity: logins and meaningful actions follow the lifecycle; an organisation that never signed in has lastLoginAt null ----
    const everSignsIn = !['PROSPECT', 'LEAD', 'REGISTERED'].includes(lifecycle);
    let lastLoginAgeDays: number | null = null; let meaningful = 0;
    switch (lifecycle) {
      case 'ONBOARDING_INCOMPLETE': lastLoginAgeDays = 20 + Math.floor(r() * 60); meaningful = 0; break;
      case 'TRIAL': lastLoginAgeDays = Math.floor(r() * 5); meaningful = 3 + Math.floor(r() * 10); break;
      case 'FREE': lastLoginAgeDays = Math.floor(r() * 25); meaningful = 1 + Math.floor(r() * 6); break;
      case 'PAYING': lastLoginAgeDays = Math.floor(r() * 4); meaningful = 10 + Math.floor(r() * 18); break;
      case 'PAYING_INACTIVE': lastLoginAgeDays = 61 + Math.floor(r() * 90); meaningful = 0; break;
      case 'PAST_DUE': lastLoginAgeDays = 3 + Math.floor(r() * 20); meaningful = Math.floor(r() * 4); break;
      case 'CANCELLED': lastLoginAgeDays = 15 + Math.floor(r() * 40); meaningful = 0; break;
      case 'CHURNED': lastLoginAgeDays = 90 + Math.floor(r() * 120); meaningful = 0; break;
      case 'REACTIVATED': lastLoginAgeDays = Math.floor(r() * 6); meaningful = 6 + Math.floor(r() * 12); break;
      default: break;
    }
    if (everSignsIn && lastLoginAgeDays !== null) {
      org.lastLoginAt = iso(asOfMs - lastLoginAgeDays * DAY - Math.floor(r() * 80_000_000) % DAY);
      org.meaningfulActiveDays30 = meaningful;
      org.activityCoverage = 'OBSERVED';
      activity.push({ orgId: org.id, at: org.lastLoginAt, kind: 'LOGIN' });
      for (let d = 0; d < meaningful; d++) activity.push({ orgId: org.id, at: iso(asOfMs - (d * 29 / Math.max(1, meaningful) + 0.2) * DAY), kind: 'MEANINGFUL' });
    }
    // Coverage overlays do not erase a real last login and do not invent one.
    if (idx % 17 === 0 && org.activityCoverage === 'OBSERVED') org.activityCoverage = 'STALE';
    if (idx % 19 === 0) org.activityCoverage = 'UNAVAILABLE';
    if (lifecycle === 'TRIAL') {
      org.trialOutcome = idx % 2 === 0 ? 'EXPIRED' : 'ACTIVE';
    }
    if (lifecycle === 'PAYING' || lifecycle === 'REACTIVATED') org.trialOutcome = 'CONVERTED';
    if (lifecycle === 'PAST_DUE') org.grace = true;

    // ---- subscriptions by lifecycle (valid state history: trial -> active -> past_due | cancelled -> reactivated) ----
    const verticals: Vertical[] = [vertical, ...multi];
    for (const v of verticals) {
      const started = createdMs + 3 * DAY;
      switch (lifecycle) {
        case 'TRIAL': {
          const started = org.trialOutcome === 'EXPIRED' ? asOfMs - 21 * DAY : asOfMs - 3 * DAY;
          const sub = newSub(org, v, 'TRIALING', 'TRIAL', started);
          if (org.trialOutcome === 'EXPIRED') sub.trialEndsAt = iso(asOfMs - 2 * DAY);
          break;
        }
        case 'FREE': newSub(org, v, 'ACTIVE', 'FREE', started); break;
        case 'PAYING': case 'PAYING_INACTIVE': newSub(org, v, 'ACTIVE', 'PAID', started); break;
        case 'PAST_DUE': newSub(org, v, 'PAST_DUE', 'PAID', started); break;
        case 'CANCELLED': case 'CHURNED': { const s = newSub(org, v, 'CANCELLED', 'PAID', started); s.cancelledAt = iso(asOfMs - (lifecycle === 'CHURNED' ? 120 : 20) * DAY); break; }
        case 'REACTIVATED': {
          const old = newSub(org, v, 'CANCELLED', 'PAID', started); old.cancelledAt = iso(asOfMs - 100 * DAY);
          newSub(org, v, 'ACTIVE', 'PAID', asOfMs - 40 * DAY, { reactivatesSubscriptionId: old.id }); break;
        }
        default: break;
      }
    }

    // ---- funnel records ----
    const stageOf: Record<Lifecycle, 'PROSPECT' | 'LEAD' | 'REGISTERED' | 'TRIAL' | 'PAYING'> = {
      PROSPECT: 'PROSPECT', LEAD: 'LEAD', REGISTERED: 'REGISTERED', ONBOARDING_INCOMPLETE: 'REGISTERED', TRIAL: 'TRIAL', FREE: 'REGISTERED',
      PAYING: 'PAYING', PAYING_INACTIVE: 'PAYING', PAST_DUE: 'PAYING', CANCELLED: 'PAYING', CHURNED: 'PAYING', REACTIVATED: 'PAYING',
    };
    leads.push({ id: `SYN-LEAD-${pad(idx, 6)}`, orgId: org.id, market, vertical, stage: stageOf[lifecycle], createdAt: iso(createdMs) });

    if (r() < 0.12 && everSignsIn) support.push({ id: `SYN-CASE-${pad(idx, 6)}`, orgId: org.id, kind: r() < 0.3 ? 'COMPLIANCE' : 'SUPPORT', status: r() < 0.6 ? 'RESOLVED' : 'OPEN', openedAt: iso(asOfMs - Math.floor(r() * 30) * DAY) });
    if (r() < 0.08 && everSignsIn) {
      const status = pick(['PLANNED', 'RUNNING', 'DONE', 'FAILED'] as const);
      migrations.push({ id: `SYN-MIG-${pad(idx, 6)}`, orgId: org.id, status, rows: 100 + Math.floor(r() * 5000) });
      org.migration = status === 'DONE' ? 'DONE' : status === 'FAILED' ? 'BLOCKED' : 'PENDING';
    }
    if (['LEAD', 'REGISTERED', 'TRIAL', 'ONBOARDING_INCOMPLETE'].includes(lifecycle) && r() < 0.5) {
      proposals.push({ id: `SYN-PROP-${pad(idx, 6)}`, orgId: org.id, status: pick(['DRAFT', 'SENT', 'ACCEPTED', 'LOST'] as const), valueMonthlyMinor: Math.round(BASE_PRICE[vertical] * SCALE[CURRENCY[market]]), currency: CURRENCY[market] });
    }
  }

  // ---- invoices and payment events: six months of billing for every paid-plan subscription, in valid order (charge before refund) ----
  const months: string[] = [];
  for (let m = 5; m >= 0; m--) { const d = new Date(asOfMs); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - m); months.push(d.toISOString().slice(0, 7)); }
  for (const s of subs) {
    if (s.plan !== 'PAID') continue;
    const startP = s.startedAt.slice(0, 7); const endP = s.cancelledAt ? s.cancelledAt.slice(0, 7) : '9999-99';
    for (const p of months) {
      if (p < startP || p > endP) continue;
      const net = s.mrrMinor; const gross = s.listMonthlyMinor;
      const isCurrent = p === periodOf(asOfMs);
      const unpaid = s.status === 'PAST_DUE' && p >= months[months.length - 2]!; // the last two months are open
      const inv: SynInvoice = {
        id: `SYN-INV-${pad(++invN, 7)}`, orgId: s.orgId, subscriptionId: s.id, period: p, currency: s.currency, grossMinor: gross, discountMinor: gross - net, netMinor: net,
        status: unpaid ? 'OPEN' : 'PAID', issuedAt: `${p}-01T06:00:00.000Z`, paidAt: unpaid || (isCurrent && r() < 0.2) ? null : `${p}-03T09:00:00.000Z`,
      };
      if (!inv.paidAt && inv.status === 'PAID') inv.status = 'OPEN';
      invoices.push(inv);
      if (inv.paidAt) {
        payments.push({ id: `SYN-PAY-${pad(++payN, 7)}`, invoiceId: inv.id, orgId: s.orgId, kind: 'CHARGE', amountMinor: net, currency: s.currency, at: inv.paidAt, sandbox: true });
        if (r() < 0.06) payments.push({ id: `SYN-PAY-${pad(++payN, 7)}`, invoiceId: inv.id, orgId: s.orgId, kind: 'REFUND', amountMinor: r() < 0.5 ? net : Math.floor(net / 3), currency: s.currency, at: `${p}-09T09:00:00.000Z`, sandbox: true });
      }
    }
  }

  // ---- marketplace bookings (commission): only for marketplace-connected or marketplace-only clinics ----
  for (const o of orgs) {
    if (o.channel === 'BUSINESS_ONLY' || o.vertical !== 'CLINIC' || !['PAYING', 'PAYING_INACTIVE', 'REACTIVATED', 'FREE', 'PAST_DUE'].includes(o.lifecycle)) continue;
    const n = 1 + Math.floor(r() * 4);
    for (let b = 0; b < n; b++) {
      const k = ++bkN; const ref = `SYN-BK-${pad(k, 7)}`; const basis = (20 + Math.floor(r() * 80)) * 1000; // 200..990 EGP in minor units
      const known = r() < 0.35; const cur = CURRENCY[o.market];
      const at = iso(asOfMs - Math.floor(r() * 10) * DAY);
      const fate = r();
      if (fate < 0.08) { bookings.push({ eventKey: `${ref}:cancel`, bookingRef: ref, orgId: o.id, market: o.market, currency: cur, service: 'CLINIC_IN_PERSON', type: 'CANCELLED', collectedServiceMinor: 0, refundServiceMinor: 0, patientKnownToFacility: known, at }); continue; }
      if (fate < 0.14) { bookings.push({ eventKey: `${ref}:noshow`, bookingRef: ref, orgId: o.id, market: o.market, currency: cur, service: 'CLINIC_IN_PERSON', type: 'NO_SHOW', collectedServiceMinor: 0, refundServiceMinor: 0, patientKnownToFacility: known, at }); continue; }
      bookings.push({ eventKey: `${ref}:complete`, bookingRef: ref, orgId: o.id, market: o.market, currency: cur, service: 'CLINIC_IN_PERSON', type: 'COMPLETED_PAID', collectedServiceMinor: basis, refundServiceMinor: 0, patientKnownToFacility: known, at });
      if (fate < 0.35) {
        // one or two partial refunds that together never exceed the basis; a full refund ends the booking
        const first = Math.floor(basis * pick([0.25, 0.5]));
        bookings.push({ eventKey: `${ref}:refund1`, bookingRef: ref, orgId: o.id, market: o.market, currency: cur, service: 'CLINIC_IN_PERSON', type: 'REFUND_PARTIAL', collectedServiceMinor: 0, refundServiceMinor: first, patientKnownToFacility: known, at });
        if (r() < 0.5) bookings.push({ eventKey: `${ref}:refund2`, bookingRef: ref, orgId: o.id, market: o.market, currency: cur, service: 'CLINIC_IN_PERSON', type: 'REFUND_PARTIAL', collectedServiceMinor: 0, refundServiceMinor: Math.min(basis - first, first), patientKnownToFacility: known, at });
      }
    }
  }

  // ---- costs (per month, per currency; approved except a few pending) ----
  const costs: SynCostLine[] = [];
  const cats = ['CLOUD_HOSTING', 'PSP_FEES', 'MESSAGING_COMMS', 'SUPPORT_TOOLING', 'ACQUISITION_PAID']; // ACQUISITION_* is shown beside contribution, never subtracted
  let cN = 0;
  for (const cur of ['EGP', 'AED', 'SAR'] as const) for (const cat of cats) {
    costs.push({ id: `SYN-COST-${pad(++cN, 5)}`, category: cat, period: periodOf(asOfMs), currency: cur, amountMinor: Math.round((50_000 + Math.floor(r() * 400_000)) * SCALE[cur]), sourceClass: pick(['ACTUAL_INVOICED', 'ACTUAL_ACCRUED', 'ALLOCATED'] as const), product: null, sourceRef: `SYN-VEND-${cN}`, approved: r() < 0.85 });
  }
  costs.push({ id: `SYN-COST-${pad(++cN, 5)}`, category: 'CLOUD_HOSTING', period: periodOf(asOfMs), currency: 'EGP', amountMinor: 9_999_999, sourceClass: 'FORECAST', product: null, sourceRef: `SYN-VEND-F${cN}`, approved: true });

  const cms: SynCmsRevision[] = [];
  for (const page of ['home', 'pricing', 'about']) for (const locale of ['en', 'ar', 'fr', 'es'] as const) for (let rev = 1; rev <= 3; rev++) cms.push({ id: `SYN-CMS-${page}-${locale}-${rev}`, page, revision: rev, status: rev === 3 ? 'PUBLISHED' : 'SUPERSEDED', locale });

  if (!orgs.some((o) => o.migration === 'BLOCKED')) {
    const target = orgs.find((o) => o.onboarding === 'COMPLETE');
    if (target) {
      target.migration = 'BLOCKED';
      migrations.push({ id: `SYN-MIG-${pad(900001, 6)}`, orgId: target.id, status: 'FAILED', rows: 240 });
    }
  }

  const workforce = syntheticWorkforce(orgs);

  return {
    marker: 'SYNTHETIC', tier, seed, asOf: AS_OF, period: periodOf(asOfMs), orgs, subscriptions: subs, invoices, payments, bookings, leads, activity,
    costLines: costs, supportCases: support, migrationJobs: migrations, proposals, cmsRevisions: cms, workforce,
  };
}

const WORKFORCE_ROLES: readonly WorkforceRole[] = [
  'PLATFORM_OWNER', 'GLOBAL_ADMIN', 'SECURITY_ADMIN', 'MARKETPLACE_SUPER_ADMIN', 'BUSINESS_SUPER_ADMIN',
  'MARKETPLACE_CONTENT_EDITOR', 'BUSINESS_CONTENT_EDITOR', 'CONTENT_PUBLISHER', 'COMMERCIAL_MANAGER', 'COMMERCIAL_APPROVER',
  'SALES_MANAGER', 'SALES_EMPLOYEE', 'CS_MANAGER', 'CS_EMPLOYEE', 'FINANCE_MANAGER', 'FINANCE_REVIEWER',
  'MARKETPLACE_OPERATIONS', 'BUSINESS_OPERATIONS', 'SUPPORT', 'COMPLIANCE', 'AUDITOR',
  'RESTRICTED_COUNTRY', 'RESTRICTED_VERTICAL', 'RESTRICTED_ORGANIZATION', 'OFFBOARDED', 'EXPIRED_JIT', 'MULTI_ASSIGNMENT',
];

function syntheticWorkforce(orgs: SynOrg[]): SynWorkforce[] {
  const anchor = orgs.find((o) => o.lifecycle === 'PAYING') ?? orgs[0]!;
  return WORKFORCE_ROLES.map((role, i) => ({
    id: `SYN-WF-${pad(i + 1, 3)}`,
    synthetic: true as const,
    role,
    email: `syn-wf-${pad(i + 1, 3)}@synthetic.invalid`,
    market: role === 'RESTRICTED_COUNTRY' ? 'EG' : 'ALL',
    vertical: role === 'RESTRICTED_VERTICAL' ? 'PHARMACY' : 'ALL',
    organizationId: role === 'RESTRICTED_ORGANIZATION' ? anchor.id : null,
    status: role === 'OFFBOARDED' ? 'OFFBOARDED' : role === 'EXPIRED_JIT' ? 'JIT_EXPIRED' : 'ACTIVE',
    assignments: role === 'MULTI_ASSIGNMENT' ? 2 : 1,
  }));
}
