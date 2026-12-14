import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { PrismaService } from '../prisma/prisma.service';
import { ProductPlansClient, type ProductKind } from '../site-plans/site-plans-public';
import {
  assembleBillingReadSnapshot,
  summariseVerticalSor,
  type BillingReadSnapshot,
  type OverviewOrgCount,
  type OverviewPriceFact,
} from './billing-read-contracts';
import { EXEC_BILLING_PROJECTION_ENV, execBillingProjectionEnabled } from './executive-billing-projection';

/**
 * FIN-01 Marketplace billing read facade.
 * Reuses ProductPlansClient (Pharmacy/Lab overview) and documents Clinic/Nurse/Dental/Radiology as unavailable.
 * Does not create a competing ledger; estimated aggregates stay behind the existing exec billing kill-switch.
 */
@Injectable()
export class BillingReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductPlansClient,
  ) {}

  async snapshot(user: AuthUser, market: string): Promise<BillingReadSnapshot & {
    projectionNote: string;
    verticalSummary: ReturnType<typeof summariseVerticalSor>;
  }> {
    const includeEstimated = execBillingProjectionEnabled();
    let pharmacyOverview: { prices: OverviewPriceFact[]; organisations: OverviewOrgCount[] } | null = null;
    let labOverview: { prices: OverviewPriceFact[]; organisations: OverviewOrgCount[] } | null = null;

    if (includeEstimated && this.products.configured()) {
      pharmacyOverview = await this.loadOverview('PHARMACY');
      labOverview = await this.loadOverview('LAB');
    } else if (includeEstimated) {
      pharmacyOverview = null;
      labOverview = null;
    }

    const snap = assembleBillingReadSnapshot({
      market,
      includeEstimatedAggregates: includeEstimated,
      pharmacyOverview,
      labOverview,
    });

    await this.prisma.auditLog.create({
      data: {
        actor: user.sub,
        action: 'internal.billing_read_snapshot',
        resource: 'control-center',
        metadata: {
          market,
          includeEstimated,
          estimatedLineCount: snap.estimatedAggregates.length,
          unavailableCount: snap.unavailable.length,
          subscriptionRowCount: snap.subscriptions.length,
        } as object,
      },
    }).catch(() => undefined);

    return {
      ...snap,
      projectionNote: includeEstimated
        ? `${EXEC_BILLING_PROJECTION_ENV} is ON — Pharmacy/Lab estimated aggregates included (not authoritative contracted MRR)`
        : `${EXEC_BILLING_PROJECTION_ENV} is OFF (safe default) — estimated aggregates omitted; vertical source registry + UNAVAILABLE slots still returned`,
      verticalSummary: summariseVerticalSor(),
    };
  }

  private async loadOverview(kind: ProductKind): Promise<{
    prices: OverviewPriceFact[];
    organisations: OverviewOrgCount[];
  } | null> {
    try {
      const o = await this.products.overview(kind);
      return {
        prices: o.prices.map((p) => ({
          edition: p.edition,
          marketCode: p.marketCode,
          interval: p.interval,
          currency: p.currency,
          amount: p.amount,
          validFrom: p.validFrom,
          validTo: p.validTo,
          priceVersion: p.priceVersion,
        })),
        organisations: o.organisations.map((x) => ({
          edition: x.edition,
          marketCode: x.marketCode,
          count: x.count,
        })),
      };
    } catch {
      return null;
    }
  }
}
