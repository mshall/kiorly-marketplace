import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { PrismaService } from '../prisma/prisma.service';
import { ProductPlansClient, type ProductKind } from '../site-plans/site-plans-public';
import {
  assertNoMoneyDoubleCount, bookingRates, commissionNetFromFacts, metricForbidden, metricOk, metricUnavailable,
  periodWindow, slicesFor, type ExecFilters, type ExecMetric,
} from './executive-dashboard';
import {
  EXEC_BILLING_PROJECTION_ENV, execBillingProjectionEnabled, executiveDrilldownHooks, executiveMetricsToCsv,
  projectContractedMrrFromProductSlices, unavailableSubscriptionMovementKpis, type ProductPlansSlice,
} from './executive-billing-projection';
import { canAccessWorkspace } from '../auth/auth-public';
import { isControlCenterBreakGlass } from './control-center-migration';

const GBV_STATUSES = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'] as const;
const REVENUE_STATUSES = ['CONFIRMED', 'BILLED'] as const;

type Measured = { metrics: ExecMetric[] };

/**
 * Control Center executive dashboard. Reads existing tables + product plan overviews only;
 * returns counts/sums/rates — never names, phones, national ids or clinical text.
 * Each source is isolated: failure → `unavailable`, never a fabricated zero for that source.
 */
@Injectable()
export class ExecutiveDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductPlansClient,
  ) {}

  async overview(u: AuthUser, f: ExecFilters, now = new Date()) {
    const window = periodWindow(f.period, now);
    const metrics: ExecMetric[] = [];
    const slices = slicesFor(f.product);
    const projectionOn = execBillingProjectionEnabled();

    for (const slice of slices) {
      const allowed = canAccessWorkspace(u.roles, slice) || isControlCenterBreakGlass(u.roles) || canAccessWorkspace(u.roles, 'global');
      if (!allowed) {
        metrics.push(metricForbidden(`${slice}.blocked`, slice));
        continue;
      }
      if (slice === 'marketplace') {
        metrics.push(...(await this.marketplace(f, window.from, window.to)).metrics);
      } else {
        metrics.push(...(await this.business(f, window.from, window.to, now, projectionOn)).metrics);
      }
    }

    metrics.push(...(await this.sharedOps()).metrics);

    const guard = assertNoMoneyDoubleCount(metrics);
    const drilldowns = executiveDrilldownHooks().filter((h) => {
      if (h.product === 'shared') return true;
      return slices.includes(h.product);
    });

    await this.prisma.auditLog.create({
      data: {
        actor: u.sub,
        action: 'internal.executive_dashboard_viewed',
        resource: 'control-center',
        metadata: {
          roles: u.roles,
          filters: f,
          window: { from: window.from.toISOString(), to: window.to.toISOString(), timeZone: window.timeZone },
          metricKeys: metrics.map((m) => m.key),
          moneyGuardOk: guard.ok,
          billingProjectionEnabled: projectionOn,
        } as object,
      },
    });

    return {
      generatedAt: now.toISOString(),
      filters: f,
      window: { from: window.from.toISOString(), to: window.to.toISOString(), timeZone: window.timeZone },
      currencyDefault: 'EGP',
      doubleCountGuard: { moneyCrossProductForbidden: true, ok: guard.ok, offenders: guard.offenders },
      billingProjection: {
        enabled: projectionOn,
        killSwitch: `${EXEC_BILLING_PROJECTION_ENV}=false`,
        enableWith: `${EXEC_BILLING_PROJECTION_ENV}=true`,
        defaultSafe: true,
      },
      drilldowns,
      metrics,
      byProduct: {
        marketplace: metrics.filter((m) => m.product === 'marketplace'),
        business: metrics.filter((m) => m.product === 'business'),
        shared: metrics.filter((m) => m.product === 'shared'),
      },
    };
  }

  async exportCsv(u: AuthUser, f: ExecFilters, now = new Date()) {
    const body = await this.overview(u, f, now);
    await this.prisma.auditLog.create({
      data: {
        actor: u.sub,
        action: 'internal.executive_dashboard_exported',
        resource: 'control-center',
        metadata: { filters: f, rows: body.metrics.length } as object,
      },
    });
    return {
      name: `executive-${f.product}-${f.market}-${f.period}.csv`,
      body: executiveMetricsToCsv(body.metrics.map((m) => ({
        key: m.key,
        product: m.product,
        state: m.state,
        provenance: m.provenance,
        value: m.value,
        unit: m.unit,
        currency: m.currency,
        note: m.note,
        limitation: m.limitation,
        revenueKind: m.revenueKind,
      }))),
    };
  }

  private async marketplace(f: ExecFilters, from: Date, to: Date): Promise<Measured> {
    const metrics: ExecMetric[] = [];
    const market = f.market;

    try {
      const patients = await this.prisma.patientProfile.count({ where: { deletedAt: null, market } });
      metrics.push(metricOk('patients', 'marketplace', patients, {
        note: 'PatientProfile rows (Passport), not Clinic charts',
        limitation: 'Excludes soft-deleted profiles; no PHI fields returned',
      }));
    } catch {
      metrics.push(metricUnavailable('patients', 'marketplace', 'PatientProfile source unavailable'));
    }

    let providerIds: string[] | null = null;
    try {
      const providers = await this.prisma.provider.findMany({ where: { market }, select: { id: true, status: true } });
      providerIds = providers.map((p) => p.id);
      const live = providers.filter((p) => p.status === 'LIVE').length;
      metrics.push(metricOk('providers', 'marketplace', live, {
        note: 'LIVE Provider listings',
        limitation: 'Mirrored catalogue; status LIVE only',
      }));
    } catch {
      metrics.push(metricUnavailable('providers', 'marketplace', 'Provider source unavailable'));
    }

    const bookingMarket = providerIds ? { providerId: { in: providerIds } } : null;

    if (!bookingMarket) {
      metrics.push(metricUnavailable('bookings.total', 'marketplace', 'Provider market index unavailable'));
      metrics.push(metricUnavailable('bookings.completedRatePct', 'marketplace', 'Provider market index unavailable', { unit: 'percent' }));
      metrics.push(metricUnavailable('bookings.cancelRatePct', 'marketplace', 'Provider market index unavailable', { unit: 'percent' }));
      metrics.push(metricUnavailable('bookings.noShowRatePct', 'marketplace', 'Provider market index unavailable', { unit: 'percent' }));
      metrics.push(metricUnavailable('marketplace.gmvMinor', 'marketplace', 'Provider market index unavailable', {
        unit: 'minor', currency: 'EGP', isRevenue: false,
      }));
    } else {
      try {
        const rows = providerIds!.length === 0 ? [] : await this.prisma.bookingIntent.groupBy({
          by: ['status'],
          where: { createdAt: { gte: from, lt: to }, ...bookingMarket },
          _count: { _all: true },
        });
        const by = Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
        const total = rows.reduce((a, r) => a + r._count._all, 0);
        const completed = by.COMPLETED ?? 0;
        const cancelled = by.CANCELLED ?? 0;
        const noShow = by.NO_SHOW ?? 0;
        const rates = bookingRates({ total, completed, cancelled, noShow });
        metrics.push(metricOk('bookings.total', 'marketplace', rates.total, { note: 'BookingIntent created in period for providers in market' }));
        metrics.push(metricOk('bookings.completed', 'marketplace', rates.completed));
        metrics.push(metricOk('bookings.cancelled', 'marketplace', rates.cancelled));
        metrics.push(metricOk('bookings.noShow', 'marketplace', rates.noShow));
        metrics.push(rates.completedRatePct == null
          ? metricUnavailable('bookings.completedRatePct', 'marketplace', 'No bookings in period', { unit: 'percent' })
          : metricOk('bookings.completedRatePct', 'marketplace', rates.completedRatePct, { unit: 'percent' }));
        metrics.push(rates.cancelRatePct == null
          ? metricUnavailable('bookings.cancelRatePct', 'marketplace', 'No bookings in period', { unit: 'percent' })
          : metricOk('bookings.cancelRatePct', 'marketplace', rates.cancelRatePct, { unit: 'percent' }));
        metrics.push(rates.noShowRatePct == null
          ? metricUnavailable('bookings.noShowRatePct', 'marketplace', 'No bookings in period', { unit: 'percent' })
          : metricOk('bookings.noShowRatePct', 'marketplace', rates.noShowRatePct, { unit: 'percent' }));
      } catch {
        metrics.push(metricUnavailable('bookings.total', 'marketplace', 'BookingIntent source unavailable'));
        metrics.push(metricUnavailable('bookings.completedRatePct', 'marketplace', 'BookingIntent source unavailable', { unit: 'percent' }));
        metrics.push(metricUnavailable('bookings.cancelRatePct', 'marketplace', 'BookingIntent source unavailable', { unit: 'percent' }));
        metrics.push(metricUnavailable('bookings.noShowRatePct', 'marketplace', 'BookingIntent source unavailable', { unit: 'percent' }));
      }

      try {
        const gbv = providerIds!.length === 0
          ? { _sum: { feeMinor: 0 } }
          : await this.prisma.bookingIntent.aggregate({
            where: {
              createdAt: { gte: from, lt: to },
              status: { in: [...GBV_STATUSES] },
              feeMinor: { not: null },
              ...bookingMarket,
            },
            _sum: { feeMinor: true },
          });
        metrics.push(metricOk('marketplace.gmvMinor', 'marketplace', gbv._sum.feeMinor ?? 0, {
          unit: 'minor', currency: 'EGP', isRevenue: false,
          note: 'Gross booking value = sum(feeMinor) for CONFIRMED|CHECKED_IN|COMPLETED created in period',
          limitation: 'Not Kiorex revenue; excludes null feeMinor; deposits and Pay captures are separate',
        }));
      } catch {
        metrics.push(metricUnavailable('marketplace.gmvMinor', 'marketplace', 'GBV source unavailable', {
          unit: 'minor', currency: 'EGP', isRevenue: false,
        }));
      }
    }

    try {
      const facts = await this.prisma.growthRevenueFact.findMany({
        where: { market, occurredAt: { gte: from, lt: to } },
        select: { kind: true, status: true, amountMinor: true },
      });
      const net = commissionNetFromFacts(facts.map((r) => ({
        kind: r.kind === 'REVERSAL' ? 'REVERSAL' : 'CHARGE',
        status: r.status,
        amountMinor: r.amountMinor,
      })));
      metrics.push(metricOk('marketplace.commissionNetMinor', 'marketplace', net.revenueMinor, {
        unit: 'minor', currency: 'EGP',
        note: 'GrowthRevenueFact CONFIRMED|BILLED charges minus reversals',
        limitation: 'Pending/disputed/waived charges excluded; not SaaS subscription revenue',
      }));
      metrics.push(metricOk('marketplace.commissionPendingMinor', 'marketplace', net.pendingMinor, {
        unit: 'minor', currency: 'EGP',
        note: 'PENDING charges not yet revenue',
      }));
    } catch {
      metrics.push(metricUnavailable('marketplace.commissionNetMinor', 'marketplace', 'GrowthRevenueFact source unavailable', {
        unit: 'minor', currency: 'EGP',
      }));
    }

    try {
      const fees = await this.prisma.ledgerEntry.aggregate({
        where: { account: 'MARKETPLACE_FEES', createdAt: { gte: from, lt: to } },
        _sum: { creditMinor: true, debitMinor: true },
      });
      const net = (fees._sum.creditMinor ?? 0) - (fees._sum.debitMinor ?? 0);
      metrics.push(metricOk('marketplace.ledgerFeesNetMinor', 'marketplace', net, {
        unit: 'minor', currency: 'EGP',
        note: 'Pay ledger MARKETPLACE_FEES credits − debits in period',
        limitation: 'Vertical-order take only; not clinic visit commission; not Gate D live Pay',
      }));
    } catch {
      metrics.push(metricUnavailable('marketplace.ledgerFeesNetMinor', 'marketplace', 'LedgerEntry source unavailable', {
        unit: 'minor', currency: 'EGP',
      }));
    }

    // Refunds settled in window (Pay Refund SoR).
    try {
      const refunds = await this.prisma.refund.aggregate({
        where: { status: 'SETTLED', settledAt: { gte: from, lt: to } },
        _sum: { amountMinor: true },
        _count: { _all: true },
      });
      metrics.push(metricOk('marketplace.refundsSettledMinor', 'marketplace', refunds._sum.amountMinor ?? 0, {
        unit: 'minor', currency: 'EGP', isRevenue: false,
        note: 'Refund SETTLED with settledAt in period',
        limitation: 'Patient / deposit refunds on Pay ledger; not SaaS credit notes; Gate D live PSP separate',
      }));
      metrics.push(metricOk('marketplace.refundsSettledCount', 'marketplace', refunds._count._all, {
        note: 'Count of SETTLED refunds in period',
      }));
    } catch {
      metrics.push(metricUnavailable('marketplace.refundsSettledMinor', 'marketplace', 'Refund source unavailable', {
        unit: 'minor', currency: 'EGP', isRevenue: false,
      }));
    }

    // Open settlement / partner liabilities (snapshot).
    try {
      const payable = await this.prisma.ledgerEntry.aggregate({
        where: { account: { startsWith: 'PAYABLE:' } },
        _sum: { creditMinor: true, debitMinor: true },
      });
      const open = (payable._sum.creditMinor ?? 0) - (payable._sum.debitMinor ?? 0);
      metrics.push(metricOk('marketplace.settlementLiabilityPayableMinor', 'marketplace', Math.max(0, open), {
        unit: 'minor', currency: 'EGP', isRevenue: false,
        note: 'Open ledger net on PAYABLE:* accounts (credits − debits)',
        limitation: 'Snapshot liability owed to clinics/partners; not period GMV; vertical payout cadence is NEEDS_HUMAN',
      }));
    } catch {
      metrics.push(metricUnavailable('marketplace.settlementLiabilityPayableMinor', 'marketplace', 'PAYABLE ledger source unavailable', {
        unit: 'minor', currency: 'EGP', isRevenue: false,
      }));
    }

    try {
      const unmatched = await this.prisma.pspSettlementLine.aggregate({
        where: { matched: false },
        _sum: { amountMinor: true },
        _count: { _all: true },
      });
      metrics.push(metricOk('marketplace.settlementUnmatchedMinor', 'marketplace', unmatched._sum.amountMinor ?? 0, {
        unit: 'minor', currency: 'EGP', isRevenue: false,
        note: 'PspSettlementLine rows with matched=false',
        limitation: 'Imported vendor settlement lines awaiting reconciliation; not a cash balance',
      }));
      metrics.push(metricOk('marketplace.settlementUnmatchedCount', 'marketplace', unmatched._count._all, {
        note: 'Unmatched settlement line count',
      }));
    } catch {
      metrics.push(metricUnavailable('marketplace.settlementUnmatchedMinor', 'marketplace', 'PspSettlementLine source unavailable', {
        unit: 'minor', currency: 'EGP', isRevenue: false,
      }));
    }

    return { metrics };
  }

  private async business(f: ExecFilters, from: Date, to: Date, now: Date, projectionOn: boolean): Promise<Measured> {
    const metrics: ExecMetric[] = [];
    const market = f.market;

    try {
      const orgsLive = await this.prisma.partnerConnection.count({ where: { status: 'LIVE', market } });
      metrics.push(metricOk('orgs.partnerLive', 'business', orgsLive, {
        note: 'PartnerConnection LIVE in market',
        limitation: 'Product tenants connected via onboarding; not MasterOrganization identity count',
      }));
      const orgsOpen = await this.prisma.partnerConnection.count({
        where: { market, status: { notIn: ['LIVE', 'REJECTED'] } },
      });
      metrics.push(metricOk('orgs.partnerInOnboarding', 'business', orgsOpen, {
        note: 'PartnerConnection not LIVE/REJECTED',
      }));
    } catch {
      metrics.push(metricUnavailable('orgs.partnerLive', 'business', 'PartnerConnection source unavailable'));
    }

    try {
      const identityOrgs = await this.prisma.masterOrganization.count({
        where: { market, status: { notIn: ['MERGED', 'CLOSED'] }, mergedIntoId: null },
      });
      metrics.push(metricOk('orgs.identityActive', 'business', identityOrgs, {
        note: 'MasterOrganization not MERGED/CLOSED',
        limitation: 'Identity registry; may include orgs without a LIVE PartnerConnection — do not sum with partnerLive into one revenue org count',
      }));
    } catch {
      metrics.push(metricUnavailable('orgs.identityActive', 'business', 'MasterOrganization source unavailable'));
    }

    try {
      const wentLive = await this.prisma.partnerConnection.count({
        where: { market, status: 'LIVE', liveAt: { gte: from, lt: to } },
      });
      metrics.push(metricOk('orgs.wentLiveInPeriod', 'business', wentLive, {
        note: 'PartnerConnection that reached LIVE in period',
      }));
    } catch {
      metrics.push(metricUnavailable('orgs.wentLiveInPeriod', 'business', 'PartnerConnection source unavailable'));
    }

    // Vertical org-count slices (PartnerConnection LIVE by kind) — measured connectivity, not billing status.
    try {
      const byKind = await this.prisma.partnerConnection.groupBy({
        by: ['kind'],
        where: { market, status: 'LIVE' },
        _count: { _all: true },
      });
      for (const row of byKind) {
        const kind = (row.kind || 'UNKNOWN').toLowerCase();
        metrics.push(metricOk(`orgs.partnerLive.${kind}`, 'business', row._count._all, {
          note: `PartnerConnection LIVE kind=${row.kind}`,
          limitation: 'Connectivity slice; not paid subscription count',
        }));
      }
    } catch {
      metrics.push(metricUnavailable('orgs.partnerLive.byKind', 'business', 'PartnerConnection kind slice unavailable'));
    }

    await this.appendSubscriptionMetrics(metrics, market, from, to, now, projectionOn);

    try {
      const claims = await this.prisma.commissionClaim.aggregate({
        where: {
          market,
          chargeStatus: { in: [...REVENUE_STATUSES] },
          confirmedAt: { gte: from, lt: to },
        },
        _sum: { amountMinor: true },
        _count: { _all: true },
      });
      metrics.push(metricOk('business.commissionClaimsMinor', 'business', claims._sum.amountMinor ?? 0, {
        unit: 'minor', currency: 'EGP',
        note: 'CommissionClaim CONFIRMED|BILLED with confirmedAt in period',
        limitation: 'Clinic visit commission claims; do not add to marketplace.gmvMinor or subscription MRR',
      }));
    } catch {
      metrics.push(metricUnavailable('business.commissionClaimsMinor', 'business', 'CommissionClaim source unavailable', {
        unit: 'minor', currency: 'EGP',
      }));
    }

    return { metrics };
  }

  private async appendSubscriptionMetrics(
    metrics: ExecMetric[],
    market: string,
    from: Date,
    to: Date,
    now: Date,
    projectionOn: boolean,
  ) {
    // Cash SaaS from Pay ledger (measured) — independent of catalogue projection kill-switch.
    try {
      const saas = await this.prisma.ledgerEntry.findMany({
        where: {
          account: { startsWith: 'SAAS:' },
          createdAt: { gte: from, lt: to },
        },
        select: { account: true, creditMinor: true, debitMinor: true, currency: true },
      });
      const sales = saas.filter((e) => e.account.includes(':SALES'));
      const cashMinor = sales.reduce((s, e) => s + (e.creditMinor - e.debitMinor), 0);
      metrics.push(metricOk('subscription.cashSaasMinor', 'business', cashMinor, {
        unit: 'minor', currency: sales[0]?.currency ?? 'EGP',
        provenance: 'measured',
        revenueKind: 'cash',
        note: 'Pay ledger SAAS:*:SALES credits − debits in period',
        limitation: 'Cash collected on SaaS operating-model charges only; not contracted MRR; Gate D live PSP separate',
      }));
    } catch {
      metrics.push(metricUnavailable('subscription.cashSaasMinor', 'business', 'SAAS ledger source unavailable', {
        unit: 'minor', currency: 'EGP', revenueKind: 'unavailable',
      }));
    }

    for (const spec of unavailableSubscriptionMovementKpis()) {
      metrics.push(metricUnavailable(spec.key, 'business', spec.reasonCode, {
        unit: spec.unit,
        currency: spec.currency,
        revenueKind: spec.unit === 'minor' ? 'unavailable' : undefined,
        limitation: spec.limitation,
        note: `${spec.reasonCode}: ${spec.note}`,
      }));
    }

    if (!projectionOn) {
      metrics.push(metricUnavailable('subscription.mrrMinor', 'business', 'BILLING_PROJECTION_DISABLED', {
        unit: 'minor', currency: 'EGP', revenueKind: 'unavailable',
        limitation: `Set ${EXEC_BILLING_PROJECTION_ENV}=true to project Pharmacy/Lab estimated contracted MRR from product plan overviews. Clinic recognized MRR stays out of process.`,
      }));
      metrics.push(metricUnavailable('subscription.arrMinor', 'business', 'BILLING_PROJECTION_DISABLED', {
        unit: 'minor', currency: 'EGP', revenueKind: 'unavailable',
        limitation: 'ARR = 12 × estimated contracted MRR when projection is enabled',
      }));
      metrics.push(metricUnavailable('subscription.mrrRecognizedMinor', 'business', 'CLINIC_BILLING_SOR_OUT_OF_PROCESS', {
        unit: 'minor', currency: 'EGP', revenueKind: 'unavailable',
        limitation: 'Clinic PA-05 / Subscription + PlanPrice is the recognized MRR SoR; marketplace signed /plans has no tenant billing aggregate yet',
      }));
      return;
    }

    const slices = await this.loadProductSlices();
    const projected = projectContractedMrrFromProductSlices(slices, market, now);
    if (projected.state === 'ok' && projected.mrrMinor != null && projected.arrMinor != null) {
      metrics.push(metricOk('subscription.mrrMinor', 'business', projected.mrrMinor, {
        unit: 'minor', currency: projected.currency, provenance: 'estimated', revenueKind: 'contracted_estimated',
        note: projected.note,
        limitation: projected.limitation,
      }));
      metrics.push(metricOk('subscription.arrMinor', 'business', projected.arrMinor, {
        unit: 'minor', currency: projected.currency, provenance: 'estimated', revenueKind: 'contracted_estimated',
        note: 'ARR = 12 × estimated contracted MRR (not recognized ARR)',
        limitation: projected.limitation,
      }));
      for (const line of projected.lines) {
        metrics.push(metricOk(`subscription.mrrByVertical.${line.product.toLowerCase()}.${line.edition.toLowerCase()}`, 'business', line.lineMrrMinor, {
          unit: 'minor', currency: line.currency, provenance: 'estimated', revenueKind: 'contracted_estimated',
          note: `${line.product} ${line.edition} × ${line.orgCount} orgs @ monthly ${line.monthlyMinor}`,
          limitation: 'Vertical slice of estimated contracted MRR',
        }));
      }
    } else {
      metrics.push(metricUnavailable('subscription.mrrMinor', 'business', projected.reasonCode ?? 'NO_CONTRACTED_MRR_LINES', {
        unit: 'minor', currency: projected.currency, revenueKind: 'unavailable', limitation: projected.limitation,
      }));
      metrics.push(metricUnavailable('subscription.arrMinor', 'business', projected.reasonCode ?? 'NO_CONTRACTED_MRR_LINES', {
        unit: 'minor', currency: projected.currency, revenueKind: 'unavailable', limitation: projected.limitation,
      }));
    }

    metrics.push(metricUnavailable('subscription.mrrRecognizedMinor', 'business', 'CLINIC_BILLING_SOR_OUT_OF_PROCESS', {
      unit: 'minor', currency: 'EGP', revenueKind: 'unavailable',
      limitation: 'Clinic PA-05 PlatformGrowthService / Subscription.status×PlanPrice is authoritative recognized MRR; needs a signed partner billing-projection read API',
    }));
  }

  private async loadProductSlices(): Promise<ProductPlansSlice[]> {
    const one = async (kind: ProductKind): Promise<ProductPlansSlice> => {
      if (!this.products.configured()) {
        return { product: kind, available: false, reason: 'PRODUCT_PRICES_NOT_CONFIGURED', prices: [], organisations: [] };
      }
      try {
        const o = await this.products.overview(kind);
        return {
          product: kind,
          available: true,
          prices: o.prices.map((p) => ({
            edition: p.edition,
            marketCode: p.marketCode,
            interval: p.interval,
            currency: p.currency,
            amount: p.amount,
            validFrom: p.validFrom,
            validTo: p.validTo,
          })),
          organisations: o.organisations.map((x) => ({
            edition: x.edition,
            marketCode: x.marketCode,
            count: x.count,
          })),
        };
      } catch (e) {
        return {
          product: kind,
          available: false,
          reason: e instanceof Error ? e.message.slice(0, 120) : 'PRODUCT_UNAVAILABLE',
          prices: [],
          organisations: [],
        };
      }
    };
    return Promise.all([one('PHARMACY'), one('LAB')]);
  }

  private async sharedOps(): Promise<Measured> {
    const metrics: ExecMetric[] = [];
    try {
      const dead = await this.prisma.outboxEvent.count({ where: { status: 'DEAD' } });
      metrics.push(metricOk('ops.outboxDead', 'shared', dead, { note: 'OutboxEvent DEAD' }));
    } catch {
      metrics.push(metricUnavailable('ops.outboxDead', 'shared', 'OutboxEvent source unavailable'));
    }
    try {
      const flags = await this.prisma.flagChangeRequest.count({ where: { status: 'PENDING' } });
      metrics.push(metricOk('ops.flagRequestsPending', 'shared', flags, { note: 'FlagChangeRequest PENDING' }));
    } catch {
      metrics.push(metricUnavailable('ops.flagRequestsPending', 'shared', 'FlagChangeRequest source unavailable'));
    }
    return { metrics };
  }
}
