import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { badRequest, forbidden } from '../common/errors';
import {
  OffersService,
  PlanPriceProposalService,
  ProductPlansClient,
  SitePlansService,
} from '../site-plans/site-plans-public';
import {
  COM_PANELS,
  comCapabilities,
  commercialManagementDenial,
  denyMarketplaceCommercialMutation,
  dentalPlanPriceStatus,
} from './control-center-commercial-management';
import {
  COM_HISTORY_PRODUCTS,
  assertComResourceAccess,
  comScopeFor,
  parseComProductFilter,
  resolveComMarkets,
} from './control-center-commercial-scope';

function denyOrThrow(u: AuthUser, action: 'read' | 'propose' = 'read', opts: {
  market?: string | null;
  product?: string | null;
} = {}) {
  const off = commercialManagementDenial();
  if (off) throw forbidden(off.code, off.message, { key: off.key, scope: off.scope });
  const decision = assertComResourceAccess({
    principal: u,
    action,
    market: opts.market,
    product: opts.product,
  });
  if (!decision.ok) {
    throw forbidden(decision.reason === 'FORBIDDEN_ROLE' || decision.reason === 'FORBIDDEN_WORKSPACE'
      ? decision.reason
      : 'FORBIDDEN_SCOPE', decision.detail, {
      reason: decision.reason,
      markets: decision.markets,
    });
  }
  return decision;
}

/**
 * Business Commercial Management Center — aggregates existing commercial SoRs.
 * Mutations for drafts go through PlanPriceProposalService / OffersService (maker-checker).
 * R10-04: assignment-preserving product/vertical/market ABAC on every wrapper.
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
    const decision = denyOrThrow(u, 'read');
    const caps = decision.capabilities ?? comCapabilities(u.roles);
    const scope = comScopeFor(u, { action: 'read' });
    return {
      schema: 'kiorly.commercial-management.catalogue.v1',
      competingCatalogue: false,
      panels: COM_PANELS,
      capabilities: caps,
      allowedMarkets: scope.markets,
      historyProducts: COM_HISTORY_PRODUCTS,
      residual: {
        dentalPlanPrice: 'Founder must publish Dental amounts; UI surfaces NO_ACTIVE_PRICE until then',
        radiologyNurse: 'Radiology + Nursing appear in history/selection when the catalogue knows them; no invented Egypt prices',
      },
    };
  }

  async overview(u: AuthUser) {
    const decision = denyOrThrow(u, 'read');
    const caps = decision.capabilities ?? comCapabilities(u.roles);
    const markets = resolveComMarkets({ principal: u, action: 'read' });
    const o = await this.sitePlans.overview(u);
    const extras = await this.prices.extras(u, o.clinic as never);
    // Default EG is evaluated against seats — SA-only editors do not inherit EG authorization.
    const dentalMarket = markets.includes('EG') ? 'EG' : (markets[0] ?? null);
    let dental: Awaited<ReturnType<ControlCenterCommercialManagementService['dentalStatus']>>;
    if (!dentalMarket) {
      dental = {
        product: 'DENTAL',
        marketCode: '',
        priceStatus: 'NO_ACTIVE_PRICE',
        reasonCode: 'NO_ACTIVE_PRICE',
        editions: ['LITE', 'PRO', 'CHAIN'],
        activePriceCount: 0,
        configured: false,
        messageEn: 'No authorized commercial market for Dental PlanPrice.',
        messageAr: 'لا توجد سوق تجارية مصرح بها لأسعار باقات طب الأسنان.',
      };
    } else {
      // Overview panel: market already seat-scoped; avoid vertical-only deny on the residual card.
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
      dental = dentalPlanPriceStatus({ marketCode: dentalMarket, configured, prices });
    }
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
      allowedMarkets: markets,
      panels: COM_PANELS.map((p) => p.id),
      packages: {
        clinic: o.clinic,
        pharmacy: extras.pharmacy,
        lab: extras.lab,
        dental,
        // Catalogue already knows radiology + nurse on public selection; commercial SoR prices
        // remain unset here (NO_ACTIVE_PRICE residual — never invent Egypt amounts).
        radiology: {
          product: 'RADIOLOGY',
          priceStatus: 'NO_ACTIVE_PRICE',
          reasonCode: 'NO_ACTIVE_PRICE',
          messageEn: 'Radiology PlanPrice not published in Commercial Management — catalogue selection may still list the product.',
        },
        nurse: {
          product: 'NURSE',
          priceStatus: 'NO_ACTIVE_PRICE',
          reasonCode: 'NO_ACTIVE_PRICE',
          messageEn: 'Nursing PlanPrice not published in Commercial Management — catalogue selection may still list the product.',
        },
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
    // Default EG does not imply authorization — assertComResourceAccess evaluates the market.
    denyOrThrow(u, 'read', { market: marketCode, product: 'DENTAL' });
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

  async changeHistory(u: AuthUser, q: { product?: string; status?: string; market?: string } = {}) {
    const parsed = parseComProductFilter(q.product);
    if (!parsed.ok) throw badRequest(parsed.code, parsed.message);
    denyOrThrow(u, 'read', { market: q.market, product: parsed.product });
    const markets = resolveComMarkets({
      principal: u,
      action: 'read',
      requestedMarket: q.market,
    });
    if (!markets.length) {
      return [];
    }
    const rows = await this.prices.list(u, { status: q.status, product: parsed.product });
    // Defence in depth: keep only proposals whose market is inside assignment scope.
    if (!Array.isArray(rows)) return rows;
    const allowed = new Set(markets);
    return rows.filter((r: { marketCode?: string }) => {
      const m = String(r.marketCode ?? '').toUpperCase();
      return !m || allowed.has(m);
    });
  }

  /**
   * COM-AT draft create: proxies to existing plan-price propose (maker).
   * Marketplace-only seats are refused here before the domain service runs.
   * Maker-checker / StepUp / audit remain on plan-price-proposals routes.
   */
  async proposeDraft(u: AuthUser, body: unknown) {
    const off = commercialManagementDenial();
    if (off) throw forbidden(off.code, off.message, { key: off.key, scope: off.scope });
    const denied = denyMarketplaceCommercialMutation(u.roles);
    if (denied) throw forbidden(denied.code, denied.message);
    const b = (body && typeof body === 'object' ? body : {}) as {
      marketCode?: string; product?: string; planRef?: string; planKey?: string;
    };
    denyOrThrow(u, 'propose', {
      market: b.marketCode,
      product: b.product,
    });
    return this.prices.propose(u, body);
  }
}
