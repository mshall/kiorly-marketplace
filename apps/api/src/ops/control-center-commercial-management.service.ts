import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { forbidden } from '../common/errors';
import { PlanPriceProposalService } from '../site-plans/plan-price-proposals.service';
import { ProductPlansClient } from '../site-plans/product-plans.client';
import { SitePlansService } from '../site-plans/site-plans.service';
import { OffersService } from '../site-plans/offers.service';
import {
  COM_PANELS,
  comCapabilities,
  commercialManagementDenial,
  denyMarketplaceCommercialMutation,
  dentalPlanPriceStatus,
} from './control-center-commercial-management';

function denyOrThrow(u: AuthUser) {
  const off = commercialManagementDenial();
  if (off) throw forbidden(off.code, off.message, { key: off.key, scope: off.scope });
  if (!comCapabilities(u.roles).canRead) throw forbidden('FORBIDDEN_ROLE', 'Commercial Management Center is not in your role allow-list');
}

/**
 * Business Commercial Management Center — aggregates existing commercial SoRs.
 * Mutations for drafts go through PlanPriceProposalService / OffersService (maker-checker).
 */
@Injectable()
export class ControlCenterCommercialManagementService {
  constructor(
    private readonly sitePlans: SitePlansService,
    private readonly prices: PlanPriceProposalService,
    private readonly products: ProductPlansClient,
    private readonly offers: OffersService,
  ) {}

  catalogue(u: AuthUser) {
    denyOrThrow(u);
    const caps = comCapabilities(u.roles);
    return {
      schema: 'kiorly.commercial-management.catalogue.v1',
      competingCatalogue: false,
      panels: COM_PANELS,
      capabilities: caps,
      residual: {
        dentalPlanPrice: 'Founder must publish Dental amounts; UI surfaces NO_ACTIVE_PRICE until then',
      },
    };
  }

  async overview(u: AuthUser) {
    denyOrThrow(u);
    const caps = comCapabilities(u.roles);
    const o = await this.sitePlans.overview(u);
    const extras = await this.prices.extras(u, o.clinic as never);
    const dental = await this.dentalStatus(u, 'EG');
    let offers: { count: number; pending: number; code?: string } = { count: 0, pending: 0 };
    try {
      const list = await this.offers.list(u);
      const rows = list.offers ?? [];
      offers = {
        count: rows.length,
        pending: rows.filter((r) => r.status === 'PENDING' || r.status === 'DRAFT').length,
      };
    } catch (e) {
      offers = { count: 0, pending: 0, code: (e as { code?: string }).code ?? 'OFFERS_UNAVAILABLE' };
    }
    const proposals = Array.isArray(extras.proposals) ? extras.proposals : [];
    const pendingProposals = proposals.filter((p: { status?: string }) => p.status === 'PENDING');
    const scheduled = proposals.filter((p: { status?: string; effectiveFrom?: string | Date }) => {
      if (p.status !== 'PENDING' && p.status !== 'APPROVED') return false;
      if (!p.effectiveFrom) return false;
      return new Date(p.effectiveFrom).getTime() > Date.now();
    });
    return {
      schema: 'kiorly.commercial-management.overview.v1',
      competingCatalogue: false,
      capabilities: caps,
      panels: COM_PANELS.map((p) => p.id),
      packages: {
        clinic: o.clinic,
        pharmacy: extras.pharmacy,
        lab: extras.lab,
        dental,
      },
      proposals: { total: proposals.length, pending: pendingProposals.length, scheduled: scheduled.length },
      offers,
      publicSync: {
        note: 'Public pricing/checkout reads product PlanPrice (CMS text ≠ financial amounts)',
        publicPlansPath: 'GET /api/v1/public/plans',
      },
      deepLinks: {
        plans: '/kiorly-plans',
        approvals: '/control-center/approvals',
        simulator: '/control-center/commercial',
        renewals: '/control-center/renewals',
      },
    };
  }

  async dentalStatus(u: AuthUser, marketCode = 'EG') {
    denyOrThrow(u);
    const configured = this.products.configured('DENTAL');
    let prices: Array<{ marketCode?: string; validFrom?: string; validTo?: string | null }> = [];
    if (configured) {
      try {
        const o = await this.products.overview('DENTAL');
        prices = o.prices ?? [];
      } catch {
        prices = [];
      }
    }
    return dentalPlanPriceStatus({ marketCode, configured, prices });
  }

  async changeHistory(u: AuthUser, q: { product?: string; status?: string } = {}) {
    denyOrThrow(u);
    const product = q.product?.toUpperCase();
    const allowed = !product || ['CLINIC', 'PHARMACY', 'LAB', 'DENTAL'].includes(product);
    return this.prices.list(u, { status: q.status, product: allowed ? product : undefined });
  }

  /**
   * COM-AT draft create: proxies to existing plan-price propose (maker).
   * Marketplace-only seats are refused here before the domain service runs.
   */
  async proposeDraft(u: AuthUser, body: unknown) {
    denyOrThrow(u);
    const denied = denyMarketplaceCommercialMutation(u.roles);
    if (denied) throw forbidden(denied.code, denied.message);
    if (!comCapabilities(u.roles).canPropose) throw forbidden('FORBIDDEN_ROLE', 'Not allowed to propose commercial changes');
    return this.prices.propose(u, body);
  }
}
