import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { APP_GUARD, Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { CommissionOpsController } from '@kiorly/platform/commissions/commission-ops.controller';
import { CommissionPolicyController } from '@kiorly/platform/commissions/commission-policy.controller';
import { CommissionRatesController } from '@kiorly/platform/commissions/commission-rates.controller';
import { MarketplaceCommissionController } from '@kiorly/platform/commissions/marketplace-commission.controller';
import { FinanceDocumentsController } from '@kiorly/platform/finance-documents/finance-documents.controller';
import { GrowthAdminController } from '../growth/admin/growth-admin.controller';
import { CorporateAdminController } from '../growth/corporate/corporate-admin.controller';
import { RewardsAdminController } from '../growth/rewards/rewards-admin.controller';
import { OpsController } from '@kiorly/platform/ops/ops.controller';
import { PayControlCenterController } from '@kiorly/platform/pay/orchestration/pay-control-center.controller';
import { PayControlPlaneController } from '@kiorly/platform/pay/orchestration/pay-control-plane.controller';
import { PayFinanceController } from '@kiorly/platform/pay/pay-finance.controller';
import { PayOpsController } from '@kiorly/platform/pay/pay-ops.controller';
import { PayMoneyOpsController } from '@kiorly/platform/pay/pay-money-ops.controller';
import { RevenueAssuranceController, RevenueAssurancePartnerController } from '../revenue-assurance/revenue-assurance.controller';
import { AuthModule } from '@kiorly/platform/auth/auth.module';
import { FinanceScopeGuard } from '@kiorly/platform/auth/finance-scope.guard';
import {
  FINANCE_SCOPES, ROLE_FINANCE_GRANTS, canFinance, financeDecision, financeGrantOf, financeScopeForApiRoute, financeScopeTable, financeScopesOf,
  type FinanceScope,
} from '@kiorly/platform/auth/finance-scopes';
import { canCommission, commissionRolesFor } from '@kiorly/platform/commissions/commission-access';
import { classifyAdminRoute } from '@kiorly/platform/auth/admin-route-classification';
import { workspaceForApiRoute } from '@kiorly/platform/auth/control-center-workspaces';
import { INTERNAL_ROLE_NAMES, rolesSatisfyNeed } from '@kiorly/platform/auth/internal-roles';
import { JwtAuthGuard } from '@kiorly/platform/auth/jwt-auth.guard';
import { routeKeyOf } from '@kiorly/platform/auth/kiorly-roles';
// The console mirror is plain TypeScript outside this package's rootDir: loaded at run time (same as test/internal-roles.int.spec.ts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const opsFinance = require('../../../ops/src/lib/financeScopes') as { FINANCE_SCOPES: readonly string[]; ROLE_FINANCE_GRANTS: Record<string, unknown>; financeGrantOf: (r: readonly string[]) => unknown };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const opsRoles = require('../../../ops/src/lib/roleAccess') as { canOpen: (roles: readonly string[], p: string) => boolean };

const CONTROLLERS = [
  PayOpsController, PayFinanceController, PayControlCenterController, PayControlPlaneController, OpsController, PayMoneyOpsController,
  CommissionOpsController, CommissionPolicyController, CommissionRatesController, MarketplaceCommissionController, FinanceDocumentsController,
  GrowthAdminController, RewardsAdminController, CorporateAdminController, RevenueAssuranceController, RevenueAssurancePartnerController,
];
/** Every route key the finance controllers declare, with its finance scope (undefined = not a finance route). */
const ROUTES = CONTROLLERS.flatMap((cls) => { const proto = cls.prototype as unknown as Record<string, object>; return Object.getOwnPropertyNames(proto)
  .filter((n) => n !== 'constructor' && typeof proto[n] === 'function')
  .map((n) => routeKeyOf(cls, proto[n]))
  .filter((k): k is string => !!k)
  .map((key) => ({ key, scope: financeScopeForApiRoute(key.replace(/^\S+\s+/, '')) })); });
const routesOf = (scope: FinanceScope) => ROUTES.filter((r) => r.scope === scope);

const MARKETPLACE_FINANCE_TOKENS = [['marketplace_super_admin'], ['finance'], ['marketplace_super_admin', 'finance'], ['marketplace_super_admin', 'support'], ['marketplace_super_admin', 'growth_admin'], ['marketing'], ['growth_admin'], ['sales']];
const BUSINESS_FINANCE_TOKENS = [['business_super_admin'], ['kiorly_finance'], ['kiorly_ops'], ['kiorly_admin'], ['business_super_admin', 'finance']];

describe('financial permission scopes: registry', () => {
  it('grants only known scopes to known internal roles', () => {
    for (const [role, grant] of Object.entries(ROLE_FINANCE_GRANTS)) {
      expect(INTERNAL_ROLE_NAMES).toContain(role);
      for (const [s, a] of Object.entries(grant)) { expect(FINANCE_SCOPES).toContain(s); expect(['read', 'write']).toContain(a); }
    }
  });

  it('classifies the key finance admin APIs', () => {
    expect(financeScopeForApiRoute('admin/fee-statements')).toBe('BUSINESS_FINANCE');
    expect(financeScopeForApiRoute('admin/commissions/marketplace/:id/decide')).toBe('MARKETPLACE_FINANCE');
    expect(financeScopeForApiRoute('ops/growth/finance')).toBe('MARKETPLACE_FINANCE');
    expect(financeScopeForApiRoute('admin/growth/rewards/finance.csv')).toBe('MARKETPLACE_FINANCE');
    expect(financeScopeForApiRoute('admin/growth/corporate/accounts/:id/statement')).toBe('MARKETPLACE_FINANCE');
    expect(financeScopeForApiRoute('revenue-assurance/fees/:id/invoice/approve')).toBe('MARKETPLACE_FINANCE');
    expect(financeScopeForApiRoute('admin/commissions/rates/:id/decide')).toBe('GLOBAL_FINANCIAL_GOVERNANCE');
    expect(financeScopeForApiRoute('admin/commissions/policy/versions/:id/decide')).toBe('GLOBAL_FINANCIAL_GOVERNANCE');
    expect(financeScopeForApiRoute('admin/payments/payouts/:id/approve')).toBe('GLOBAL_FINANCIAL_GOVERNANCE');
    expect(financeScopeForApiRoute('admin/payments/control-plane/proposals')).toBe('GLOBAL_FINANCIAL_GOVERNANCE');
    expect(financeScopeForApiRoute('admin/reconciliation/psp/run')).toBe('GLOBAL_FINANCIAL_GOVERNANCE');
    expect(financeScopeForApiRoute('admin/payouts/run')).toBe('GLOBAL_FINANCIAL_GOVERNANCE');
  });

  it('leaves non-finance routes and carve-outs undecided', () => {
    for (const p of ['admin/payments/fraud/:id/review', 'revenue-assurance/partner/:partyRef/overview', 'revenue-assurance/agency/:orgRef/actions', 'revenue-assurance/my/cases/:caseId/payments',
      'revenue-assurance/clinician/cases/:caseId/evidence', 'admin/bookings', 'admin/growth/campaigns', 'admin/commissionsX', 'admin/fee-statementsX', 'partner/commissions/invoices.csv', undefined]) {
      expect(financeScopeForApiRoute(p)).toBeUndefined();
    }
  });

  it('covers every route under a finance root except the declared carve-outs', () => {
    const root = /^(admin\/(payments|payouts|reconciliation|commissions|fee-statements)|revenue-assurance)(\/|$)/;
    const carve = /^(admin\/payments\/fraud|revenue-assurance\/(partner|agency|clinician|my))(\/|$)/;
    const missed = ROUTES.filter((r) => { const p = r.key.replace(/^\S+\s+/, ''); return root.test(p) && !carve.test(p) && !r.scope; });
    expect(missed).toEqual([]);
    expect(ROUTES.length).toBeGreaterThan(100);
    for (const s of FINANCE_SCOPES) expect(routesOf(s).length).toBeGreaterThan(0);
  });
});

describe('financial permission scopes: cross-product denial', () => {
  it('marketplace finance can never reach Business finance (any method, every real route)', () => {
    for (const roles of MARKETPLACE_FINANCE_TOKENS) {
      expect(canFinance(roles, 'BUSINESS_FINANCE', 'read')).toBe(false);
      for (const r of routesOf('BUSINESS_FINANCE')) {
        const d = financeDecision(roles, r.key);
        expect(d).toMatchObject({ ok: false, scope: 'BUSINESS_FINANCE' });
      }
    }
  });

  it('Business finance can never reach marketplace finance (any method, every real route)', () => {
    for (const roles of BUSINESS_FINANCE_TOKENS) {
      expect(canFinance(roles, 'MARKETPLACE_FINANCE', 'read')).toBe(false);
      for (const r of routesOf('MARKETPLACE_FINANCE')) expect(financeDecision(roles, r.key)).toMatchObject({ ok: false, scope: 'MARKETPLACE_FINANCE' });
    }
  });

  it('product finance reads governance but never mutates it', () => {
    for (const roles of [['marketplace_super_admin'], ['business_super_admin'], ['kiorly_finance'], ['kiorly_ops'], ['marketing'], ['sales'], ['business_super_admin', 'finance']]) {
      const g = financeGrantOf(roles);
      expect(g.GLOBAL_FINANCIAL_GOVERNANCE === 'write').toBe(roles.includes('finance'));
      if (roles.includes('finance')) continue;
      expect(financeDecision(roles, 'GET admin/commissions/policy')).toEqual({ ok: true, scope: 'GLOBAL_FINANCIAL_GOVERNANCE' });
      for (const k of ['POST admin/commissions/rates/:id/decide', 'POST admin/commissions/policy/versions/:id/decide', 'POST admin/payments/payouts/:id/approve', 'PUT admin/payments/settings/:psp', 'POST admin/payments/control-plane/proposals', 'POST admin/payouts/run']) {
        expect(financeDecision(roles, k)).toMatchObject({ ok: false, scope: 'GLOBAL_FINANCIAL_GOVERNANCE', access: 'write' });
      }
    }
  });

  it('JIT finance elevation of a Business super adds governance only, never marketplace money', () => {
    expect(financeGrantOf(['business_super_admin', 'finance'])).toEqual({ BUSINESS_FINANCE: 'write', GLOBAL_FINANCIAL_GOVERNANCE: 'write' });
    expect(financeGrantOf(['finance'])).toEqual({ MARKETPLACE_FINANCE: 'write', GLOBAL_FINANCIAL_GOVERNANCE: 'write' });
  });

  it('roles without a finance grant hold no finance scope at all', () => {
    for (const roles of [['support'], ['hr'], ['legal'], ['kiorly_support'], ['kiorly_marketing'], ['pricing_publisher'], ['identity_org_steward'], ['patient'], []]) {
      expect(financeScopesOf(roles)).toEqual([]);
      for (const r of ROUTES.filter((x) => x.scope)) expect(financeDecision(roles, r.key).ok).toBe(false);
    }
  });

  it('break-glass and the legacy broad ops role keep every scope', () => {
    for (const roles of [['platform_owner'], ['super_admin'], ['ops_admin']]) {
      for (const r of ROUTES) expect(financeDecision(roles, r.key).ok).toBe(true);
    }
  });

  it('keeps the paths the existing allow-lists depend on', () => {
    expect(financeDecision(['kiorly_finance'], 'GET admin/fee-statements').ok).toBe(true);
    expect(financeDecision(['kiorly_ops'], 'GET admin/commissions/rates/defaults').ok).toBe(true);
    expect(financeDecision(['marketing'], 'POST admin/commissions/marketplace/drafts').ok).toBe(true);
    expect(financeDecision(['sales'], 'GET admin/commissions/summary').ok).toBe(true);
    expect(financeDecision(['finance'], 'POST revenue-assurance/fees/:id/invoice/approve').ok).toBe(true);
    expect(financeDecision(['support'], 'POST admin/payments/fraud/:id/review').ok).toBe(true);
  });
});

describe('financial permission scopes: workspace classification of finance surfaces', () => {
  it('commission governance reads are SHARED, the COM-1 ledger stays GLOBAL, marketplace rules are MARKETPLACE', () => {
    for (const p of ['admin/commissions/policy', 'admin/commissions/policy/:market', 'admin/commissions/rates/defaults', 'admin/commissions/rates/orgs/:orgRef', 'admin/commissions/capabilities']) {
      expect([p, classifyAdminRoute(p)?.class]).toEqual([p, 'SHARED']);
    }
    for (const p of ['admin/commissions/summary', 'admin/commissions/runs/trigger', 'admin/commissions/config', 'admin/payments/matching/queue']) expect([p, classifyAdminRoute(p)?.class]).toEqual([p, 'GLOBAL']);
    for (const p of ['admin/commissions/marketplace', 'admin/commissions/marketplace/:id/decide']) expect([p, classifyAdminRoute(p)?.class]).toEqual([p, 'MARKETPLACE']);
    expect(classifyAdminRoute('admin/fee-statements')?.class).toBe('BUSINESS');
  });

  it('product supers and product finance read commission governance, never write it', () => {
    for (const r of ['marketplace_super_admin', 'business_super_admin']) {
      expect(canCommission([r], 'readGovernance')).toBe(true);
      expect(rolesSatisfyNeed([r], commissionRolesFor('readGovernance'), workspaceForApiRoute('admin/commissions/policy'))).toBe(true);
      for (const cap of ['proposeConfig', 'approveConfig', 'proposeRate', 'approveRate'] as const) {
        expect(rolesSatisfyNeed([r], commissionRolesFor(cap), workspaceForApiRoute('admin/commissions/policy'))).toBe(false);
      }
    }
    for (const roles of [['marketplace_super_admin'], ['business_super_admin'], ['kiorly_finance'], ['kiorly_ops']]) {
      expect(financeDecision(roles, 'GET admin/commissions/policy/:market').ok).toBe(true);
      expect(financeDecision(roles, 'POST admin/commissions/policy/:market/propose')).toMatchObject({ ok: false, access: 'write' });
      expect(financeDecision(roles, 'POST admin/commissions/rates/:id/decide')).toMatchObject({ ok: false, access: 'write' });
    }
  });

  it('marketplace commission publication: the Marketplace super passes, the Business super is refused twice (workspace and finance scope)', () => {
    const ws = workspaceForApiRoute('admin/commissions/marketplace/:id/decide');
    expect(rolesSatisfyNeed(['marketplace_super_admin'], commissionRolesFor('approveMarketplace'), ws)).toBe(true);
    expect(financeDecision(['marketplace_super_admin'], 'POST admin/commissions/marketplace/:id/decide').ok).toBe(true);
    expect(rolesSatisfyNeed(['business_super_admin'], commissionRolesFor('approveMarketplace'), ws)).toBe(false);
    expect(financeDecision(['business_super_admin'], 'POST admin/commissions/marketplace/:id/decide').ok).toBe(false);
  });
});

describe('FinanceScopeGuard', () => {
  const guard = new FinanceScopeGuard(new Reflector());
  const ctx = (cls: object, handler: object, roles?: string[]): ExecutionContext => ({
    getClass: () => cls, getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => (roles ? { user: { sub: 's1', roles } } : {}) }),
  }) as unknown as ExecutionContext;
  const fees = PayMoneyOpsController.prototype.feeStatements; // the fee statements moved from the ops controller to the pay money ops controller (package #50)
  const mxDecide = MarketplaceCommissionController.prototype.decide;
  const err = (f: () => unknown) => { try { f(); } catch (e) { return e as { status?: number; getStatus?: () => number; code?: string; response?: unknown }; } return undefined; };

  it('refuses a marketplace super on Business fee statements with FORBIDDEN_FINANCE_SCOPE', () => {
    const e = err(() => guard.canActivate(ctx(PayMoneyOpsController, fees, ['marketplace_super_admin', 'support'])));
    expect(JSON.stringify(e)).toContain('FORBIDDEN_FINANCE_SCOPE');
    expect(JSON.stringify(e)).toContain('BUSINESS_FINANCE');
    expect(guard.canActivate(ctx(PayMoneyOpsController, fees, ['business_super_admin']))).toBe(true);
  });

  it('refuses Business finance on marketplace commission publication', () => {
    const e = err(() => guard.canActivate(ctx(MarketplaceCommissionController, mxDecide, ['business_super_admin', 'finance'])));
    expect(JSON.stringify(e)).toContain('MARKETPLACE_FINANCE');
    expect(guard.canActivate(ctx(MarketplaceCommissionController, mxDecide, ['marketplace_super_admin']))).toBe(true);
  });

  it('fails closed without a user on a finance route and ignores non-finance routes', () => {
    expect(JSON.stringify(err(() => guard.canActivate(ctx(PayMoneyOpsController, fees))))).toContain('UNAUTHENTICATED');
    expect(guard.canActivate(ctx(OpsController, OpsController.prototype.bookingsList, ['support']))).toBe(true);
  });

  it('is registered after JwtAuthGuard (it reads req.user)', () => {
    const providers = Reflect.getMetadata('providers', AuthModule) as Array<{ provide?: unknown; useClass?: unknown }>;
    const at = (c: unknown) => providers.findIndex((p) => p.provide === APP_GUARD && p.useClass === c);
    expect(at(JwtAuthGuard)).toBeGreaterThanOrEqual(0);
    expect(at(FinanceScopeGuard)).toBeGreaterThan(at(JwtAuthGuard));
  });
});

describe('financial permission scopes: drift', () => {
  it('the ops console mirror matches the API table', () => {
    expect([...opsFinance.FINANCE_SCOPES]).toEqual([...FINANCE_SCOPES]);
    expect(opsFinance.ROLE_FINANCE_GRANTS).toEqual(ROLE_FINANCE_GRANTS);
    for (const roles of [...MARKETPLACE_FINANCE_TOKENS, ...BUSINESS_FINANCE_TOKENS]) expect(opsFinance.financeGrantOf(roles)).toEqual(financeGrantOf(roles));
  });

  it('the console hides the other product money pages', () => {
    expect(opsRoles.canOpen(['marketplace_super_admin'], '/fees')).toBe(false);
    expect(opsRoles.canOpen(['business_super_admin'], '/fees')).toBe(true);
    expect(opsRoles.canOpen(['kiorly_finance'], '/fees')).toBe(true);
    for (const p of ['/revenue-assurance', '/growth/finance', '/growth/rewards/finance']) {
      expect(opsRoles.canOpen(['business_super_admin'], p)).toBe(false);
      expect(opsRoles.canOpen(['finance'], p)).toBe(true);
    }
    expect(opsRoles.canOpen(['kiorly_finance'], '/commission-policy')).toBe(true);
  });

  it('the console offers Pay rails desks only to governance-write seats; product supers get policy and rates', () => {
    for (const r of ['marketplace_super_admin', 'business_super_admin']) {
      for (const p of ['/pay-ops', '/pay-control', '/payments-connection', '/reconciliation', '/finance', '/held-deposits']) expect([r, p, opsRoles.canOpen([r], p)]).toEqual([r, p, false]);
      expect(opsRoles.canOpen([r], '/commission-policy')).toBe(true);
    }
    expect(opsRoles.canOpen(['finance'], '/pay-ops')).toBe(true);
    expect(opsRoles.canOpen(['super_admin'], '/pay-control')).toBe(true);
    expect(opsRoles.canOpen(['ops_admin'], '/reconciliation')).toBe(true);
  });

  it('Docs/INTERNAL_ROLES.md carries the current finance scope table', () => {
    const doc = readFileSync(resolve(__dirname, '../../../../Docs/INTERNAL_ROLES.md'), 'utf8');
    expect(doc).toContain(financeScopeTable());
  });
});
