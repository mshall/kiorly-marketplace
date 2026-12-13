import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertNoMoneyDoubleCount, bookingRates, commissionNetFromFacts, metricForbidden, metricOk, metricUnavailable,
  periodWindow, slicesFor, type ExecFilters, type ExecMetric,
} from './executive-dashboard';
import { canAccessWorkspace } from '../auth/internal-roles';
import { isControlCenterBreakGlass } from './control-center-migration';

const GBV_STATUSES = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'] as const;
const REVENUE_STATUSES = ['CONFIRMED', 'BILLED'] as const;

type Measured = { metrics: ExecMetric[] };

/**
 * Control Center executive dashboard. Reads existing tables only; returns counts/sums/rates — never names, phones, national ids or clinical text.
 * Each source is isolated: failure → `unavailable`, never a fabricated zero for that source.
 */
@Injectable()
export class ExecutiveDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(u: AuthUser, f: ExecFilters, now = new Date()) {
    const window = periodWindow(f.period, now);
    const metrics: ExecMetric[] = [];
    const slices = slicesFor(f.product);

    for (const slice of slices) {
      const allowed = canAccessWorkspace(u.roles, slice) || isControlCenterBreakGlass(u.roles) || canAccessWorkspace(u.roles, 'global');
      if (!allowed) {
        metrics.push(metricForbidden(`${slice}.blocked`, slice));
        continue;
      }
      if (slice === 'marketplace') {
        metrics.push(...(await this.marketplace(f, window.from, window.to)).metrics);
      } else {
        metrics.push(...(await this.business(f, window.from, window.to)).metrics);
      }
    }

    // Shared ops health (global) — never money, never PHI.
    metrics.push(...(await this.sharedOps()).metrics);

    const guard = assertNoMoneyDoubleCount(metrics);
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
        } as object,
      },
    });

    return {
      generatedAt: now.toISOString(),
      filters: f,
      window: { from: window.from.toISOString(), to: window.to.toISOString(), timeZone: window.timeZone },
      currencyDefault: 'EGP',
      doubleCountGuard: { moneyCrossProductForbidden: true, ok: guard.ok, offenders: guard.offenders },
      metrics,
      byProduct: {
        marketplace: metrics.filter((m) => m.product === 'marketplace'),
        business: metrics.filter((m) => m.product === 'business'),
        shared: metrics.filter((m) => m.product === 'shared'),
      },
    };
  }

  private async marketplace(f: ExecFilters, from: Date, to: Date): Promise<Measured> {
    const metrics: ExecMetric[] = [];
    const market = f.market;

    // Patients (Passport profiles) — count only.
    try {
      const patients = await this.prisma.patientProfile.count({ where: { deletedAt: null, market } });
      metrics.push(metricOk('patients', 'marketplace', patients, {
        note: 'PatientProfile rows (Passport), not Clinic charts',
        limitation: 'Excludes soft-deleted profiles; no PHI fields returned',
      }));
    } catch {
      metrics.push(metricUnavailable('patients', 'marketplace', 'PatientProfile source unavailable'));
    }

    // Providers (LIVE listings mirrored from Clinic). BookingIntent has no Prisma relation to Provider — market filter uses providerId ∈ market listings.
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

    // Bookings created in window.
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

      // GBV (gross booking value) — volume indicator, never revenue.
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

    // Commission / net from GrowthRevenueFact (authoritative growth revenue basis).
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

    // Ledger marketplace fees (vertical order take) — separate from clinic commission claims.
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

    return { metrics };
  }

  private async business(f: ExecFilters, from: Date, to: Date): Promise<Measured> {
    const metrics: ExecMetric[] = [];
    const market = f.market;

    // Connected partner organisations (Business).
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

    // Identity registry organisations (counts only — no legal names in payload).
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

    // New LIVE partners in period (activation volume).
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

    // Subscription MRR/ARR — no local SaaS billing SoR in marketplace.
    metrics.push(metricUnavailable('subscription.mrrMinor', 'business', 'NO_LOCAL_SUBSCRIPTION_SOR', {
      unit: 'minor', currency: 'EGP',
      limitation: 'Kiorly Clinic/Pharmacy/Lab own subscription billing; Control Center must not invent MRR from price proposals',
    }));
    metrics.push(metricUnavailable('subscription.arrMinor', 'business', 'NO_LOCAL_SUBSCRIPTION_SOR', {
      unit: 'minor', currency: 'EGP',
      limitation: 'ARR would be 12× measured MRR when a product billing projection exists; none is mirrored here',
    }));

    // Commission claims on Business clinic charges (measured, separate from marketplace GBV).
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
