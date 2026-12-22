import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import type { ExecutionContext } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ApiError } from '@kiorly/platform/common/errors';
import { CommissionOpsController } from '@kiorly/platform/commissions/commission-ops.controller';
import { CommissionPolicyController } from '@kiorly/platform/commissions/commission-policy.controller';
import { CommissionRatesController } from '@kiorly/platform/commissions/commission-rates.controller';
import { MarketplaceCommissionController } from '@kiorly/platform/commissions/marketplace-commission.controller';
import { ControlPlaneController } from '@kiorly/platform/control-plane/control-plane.controller';
import { EmpiController } from '@kiorly/platform/empi/empi.controller';
import { RewardsAdminController } from '../growth/rewards/rewards-admin.controller';
import { LeadsAdminController, LeadsPublicController } from '../leads/leads.controller';
import { IdentityController } from '@kiorly/platform/organization-registry/identity.controller';
import { PayControlPlaneController } from '@kiorly/platform/pay/orchestration/pay-control-plane.controller';
import { PayOpsController } from '@kiorly/platform/pay/pay-ops.controller';
import { PayFinanceController } from '@kiorly/platform/pay/pay-finance.controller';
import { ProvidersController } from '@kiorly/platform/providers/providers.controller';
import { ReliabilityOpsController } from '@kiorly/platform/reliability/reliability.controller';
import { RevenueAssuranceController } from '../revenue-assurance/revenue-assurance.controller';
import { routeKeyOf } from '@kiorly/platform/auth/auth-public';
import { aoJ_killSwitchIndependent, isControlCenterAdminWriteAction, isControlCenterElevationAction, isControlCenterFinancialMutationAction } from '@kiorly/platform/ops/control-center-ao';
import {
  CONTROL_CENTER_EMERGENCY_GATES,
  CONTROL_CENTER_EMERGENCY_UNGATED,
  emergencyGateDenial,
  emergencyGateForRequest,
  emergencyGateForRouteKey,
  emergencyGatesFor,
  type EmergencyCapability,
} from '@kiorly/platform/ops/control-center-emergency-gates';
import { ControlCenterEmergencyGuard } from '@kiorly/platform/ops/control-center-emergency.guard';
import { CONTROL_CENTER_CAPABILITY_ENV } from '@kiorly/platform/ops/control-center-enablement';
import { validateMigrationApplyRequest } from '@kiorly/platform/ops/control-center-migration';
import { IdpProviderOpsController } from '@kiorly/platform/ops/idp-provider-ops.controller';
import { InternalDashboardsController } from '@kiorly/platform/ops/internal-dashboards.controller';
import { ControlCenterReportingController } from '@kiorly/platform/ops/control-center-reporting.controller';
import { ControlCenterCommercialManagementController } from '@kiorly/platform/ops/control-center-commercial-management.controller';
import { EnterpriseOpsController } from '@kiorly/platform/enterprise-ops/enterprise-ops.controller';
import { OpsController } from '@kiorly/platform/ops/ops.controller';
import { OpsModule } from '@kiorly/platform/ops/ops.module';

const CONTROLLERS = [
  InternalDashboardsController, OpsController, IdpProviderOpsController, CommissionOpsController, CommissionPolicyController, CommissionRatesController,
  MarketplaceCommissionController, PayOpsController, PayFinanceController, PayControlPlaneController, RevenueAssuranceController, RewardsAdminController,
  IdentityController, EmpiController, LeadsAdminController, ProvidersController,
  ReliabilityOpsController, ControlPlaneController, ControlCenterReportingController, ControlCenterCommercialManagementController, EnterpriseOpsController,
];
type Handler = { cls: Function; handler: object; key: string };
const HANDLERS: Handler[] = (CONTROLLERS as Function[]).flatMap((cls) => {
  const proto = cls.prototype as unknown as Record<string, object>;
  return Object.getOwnPropertyNames(proto)
    .filter((n) => n !== 'constructor' && typeof proto[n] === 'function')
    .flatMap((n) => {
      const key = routeKeyOf(cls, proto[n]);
      return key ? [{ cls, handler: proto[n], key }] : [];
    });
});
const LIVE_KEYS = new Set(HANDLERS.map((h) => h.key));
const handlerFor = (key: string) => HANDLERS.find((h) => h.key === key)!;

const CAPS: EmergencyCapability[] = ['adminWrites', 'elevation', 'financialMutations'];
const off = (cap: EmergencyCapability): NodeJS.ProcessEnv => ({ [CONTROL_CENTER_CAPABILITY_ENV[cap]]: 'false' });

function httpCtx(cls: Function, handler: object, user?: { sub: string; roles: string[] }): ExecutionContext {
  return {
    getType: () => 'http',
    getClass: () => cls,
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

async function withEnv<T>(env: NodeJS.ProcessEnv, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) { prev[k] = process.env[k]; process.env[k] = env[k]; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

/**
 * Routes whose controllers moved to kiorly-provider-services. Derived, not hand-listed: a route is provider-owned when a providerRule of the gateway
 * map (the same source the two-service harness and Caddy use) matches its path AND the committed provider OpenAPI (at apps/api/test-two-service/provider.ref)
 * declares it, so a typo or a route that exists nowhere still fails. Their gating is proved in the provider repository (control-center-emergency-parity).
 * The CI `api` job checks out only apps/api/openapi of the provider at that ref; locally set PROVIDER_OPENAPI to the provider's kiorly-provider.v1.openapi.json.
 */
const ROUTE_MAP = JSON.parse(readFileSync(resolve(__dirname, '../../boundaries/service-route-map.json'), 'utf8')) as { providerRules: Array<{ regex: string }>; unresolved?: string[] };
const PROVIDER_RULES = ROUTE_MAP.providerRules.map((r) => new RegExp(r.regex));
const PROVIDER_OPENAPI_FILE = process.env.PROVIDER_OPENAPI ?? resolve(__dirname, '../../../../../kiorly-provider-services/apps/api/openapi/kiorly-provider.v1.openapi.json');
const norm = (p: string) => p.replace(/\{[^}]+\}|:[A-Za-z_]+/g, ':p');
const PROVIDER_OPENAPI_KEYS = (() => {
  let doc: { paths: Record<string, Record<string, unknown>> };
  try { doc = JSON.parse(readFileSync(PROVIDER_OPENAPI_FILE, 'utf8')); } catch (e) { throw new Error(`provider OpenAPI not readable at ${PROVIDER_OPENAPI_FILE} (set PROVIDER_OPENAPI; CI checks it out at provider.ref): ${(e as Error).message}`); }
  const keys = new Set<string>();
  for (const [p, ops] of Object.entries(doc.paths)) for (const m of Object.keys(ops)) keys.add(`${m.toUpperCase()} ${norm(p.replace(/^\/api\/v1\//, ''))}`);
  return keys;
})();
const isProviderOwned = (routeKey: string) => {
  const [method, path] = routeKey.split(' ');
  if (!PROVIDER_RULES.some((re) => re.test(`/api/v1/${path.replace(/:[A-Za-z_]+/g, 'x')}`))) return false;
  return PROVIDER_OPENAPI_KEYS.has(`${method} ${norm(path)}`);
};

describe('CC-SUP-007 emergency gates: inventory', () => {
  it('CC-SUP-SEC-029: every gated and every documented ungated route is a live controller route (no stubs, no drift)', () => {
    expect(LIVE_KEYS.size).toBeGreaterThan(150);
    expect(CONTROL_CENTER_EMERGENCY_GATES.map((x) => x.route).filter((k) => !LIVE_KEYS.has(k) && !isProviderOwned(k))).toEqual([]);
    expect(CONTROL_CENTER_EMERGENCY_UNGATED.map((x) => x.route).filter((k) => !LIVE_KEYS.has(k) && !isProviderOwned(k))).toEqual([]);
  });

  it('gated and ungated lists are disjoint and unique', () => {
    const gated = CONTROL_CENTER_EMERGENCY_GATES.map((x) => x.route);
    expect(new Set(gated).size).toBe(gated.length);
    for (const u of CONTROL_CENTER_EMERGENCY_UNGATED) expect(emergencyGateForRouteKey(u.route)).toBeNull();
  });

  it('covers every approved high-risk category where a route exists', () => {
    const cats = new Set(CONTROL_CENTER_EMERGENCY_GATES.map((x) => x.category));
    for (const c of ['role_change', 'jit_elevation', 'break_glass', 'migration_apply', 'pricing_publication', 'commission_publication', 'refund_execution',
      'settlement_initiation', 'financial_adjustment', 'suspension', 'sensitive_export', 'bulk_operation'] as const) {
      expect(cats.has(c)).toBe(true);
    }
    for (const cap of CAPS) expect(emergencyGatesFor(cap).length).toBeGreaterThan(3);
  });

  it('Docs/CONTROL_CENTER.md lists every gated and ungated route', () => {
    const doc = readFileSync(resolve(__dirname, '../../../../Docs/CONTROL_CENTER.md'), 'utf8');
    const missing = [...CONTROL_CENTER_EMERGENCY_GATES.map((x) => x.route), ...CONTROL_CENTER_EMERGENCY_UNGATED.map((x) => x.route)]
      .filter((k) => !doc.includes(`\`${k}\``));
    expect(missing).toEqual([]);
  });
});

describe('CC-SUP-007 emergency gates: decisions (CC-SUP-SEC-021..028)', () => {
  it('CC-SUP-SEC-021: elevation OFF refuses JIT request / approve / activate, legacy break-glass request, staff role grants and FINAL-013 seat apply', () => {
    for (const k of ['POST admin/internal/control-center/jit/:id/approve', 'POST admin/internal/control-center/jit/:id/activate', 'POST admin/internal/control-center/jit/requests',
      'POST admin/internal/control-center/jit', 'POST admin/internal/staff', 'POST admin/internal/staff/:id/reassign',
      'POST admin/internal/control-center/seat-assignments/apply']) {
      expect(emergencyGateDenial(k, off('elevation'))).toMatchObject({ code: 'FEATURE_DISABLED', key: 'CONTROL_CENTER_ELEVATION_ENABLED', capability: 'elevation', route: k });
    }
  });

  it('CC-SUP-SEC-022: financialMutations OFF refuses pricing + commission publication, refunds, settlement initiation and adjustments', () => {
    for (const k of ['POST admin/kiorly-plans/proposals/:id/approve', 'POST admin/kiorly-plans/proposals/:id/reject',
      'POST admin/internal/control-center/commercial-management/proposals/:id/approve',
      'POST admin/internal/control-center/commercial-management/offers/:id/approve',
      'POST admin/commissions/rates/:id/decide',
      'POST admin/commissions/policy/versions/:id/decide', 'POST admin/commissions/marketplace/:id/decide', 'POST admin/commissions/config/:id/decide',
      'POST admin/payments/refund', 'POST admin/payments/refunds/:refundId/retry', 'POST admin/payouts/run', 'POST admin/payments/payouts/:id/approve',
      'POST admin/commissions/runs/trigger', 'POST revenue-assurance/fees/:id/adjustments/approve', 'POST admin/growth/credit/goodwill']) {
      expect(emergencyGateDenial(k, off('financialMutations'))).toMatchObject({ code: 'FEATURE_DISABLED', capability: 'financialMutations' });
    }
  });

  it('CC-SUP-SEC-023: adminWrites OFF refuses suspensions, migration apply, sensitive exports and bulk ops', () => {
    for (const k of ['POST identity/records/:type/:id/status', 'POST admin/onboarding/partners/:id/pause', 'POST admin/empi/migration/apply',
      'GET admin/leads/export.csv', 'GET admin/commissions/export/:view', 'POST admin/onboarding/imports/:id/commit', 'POST admin/leads/test/remove']) {
      expect(emergencyGateDenial(k, off('adminWrites'))).toMatchObject({ code: 'FEATURE_DISABLED', capability: 'adminWrites' });
    }
  });

  it('CC-SUP-SEC-024: switches are independent; unset / true leave every gate open', () => {
    for (const x of CONTROL_CENTER_EMERGENCY_GATES) {
      expect(emergencyGateDenial(x.route, {})).toBeNull();
      expect(emergencyGateDenial(x.route, { [CONTROL_CENTER_CAPABILITY_ENV[x.capability]]: 'true' })).toBeNull();
      for (const other of CAPS.filter((c) => c !== x.capability)) expect(emergencyGateDenial(x.route, off(other))).toBeNull();
      expect(emergencyGateDenial(x.route, { CONTROL_CENTER_ENABLED: 'false' })).toBeNull();
    }
  });

  it('CC-SUP-SEC-025: commercial-simulate and every "end exposure" action stay up with all three switches off', () => {
    const allOff = { ...off('adminWrites'), ...off('elevation'), ...off('financialMutations') };
    for (const u of CONTROL_CENTER_EMERGENCY_UNGATED) expect(emergencyGateDenial(u.route, allOff)).toBeNull();
    expect(emergencyGateDenial('POST admin/internal/control-center/commercial-simulate', allOff)).toBeNull();
    expect(emergencyGateDenial('POST admin/kiorly-plans/proposals', allOff)).toBeNull();
    expect(emergencyGateDenial('POST admin/kiorly-plans/proposals/:id/withdraw', allOff)).toBeNull();
  });

  it('CC-SUP-SEC-026: Scenario J — no patient booking / product path is in the inventory', () => {
    expect(aoJ_killSwitchIndependent()).toBe(true);
    for (const [m, p] of [['POST', 'bookings'], ['POST', 'api/v1/bookings/bk_1/confirm'], ['GET', 'admin/bookings'], ['POST', 'me/profile'], ['POST', 'pay/l/tok/checkout']] as const) {
      expect(emergencyGateForRequest(m, p)).toBeNull();
    }
  });

  it('concrete request paths resolve to the most literal template', () => {
    expect(emergencyGateForRequest('POST', '/api/v1/admin/payments/refund')?.route).toBe('POST admin/payments/refund');
    expect(emergencyGateForRequest('POST', 'admin/payments/pay_1/review/refund')?.route).toBe('POST admin/payments/:paymentId/review/refund');
    expect(emergencyGateForRequest('POST', 'admin/payments/payouts/batches')?.route).toBe('POST admin/payments/payouts/batches');
    expect(emergencyGateForRequest('GET', 'admin/leads/export.csv?status=NEW')?.route).toBe('GET admin/leads/export.csv');
    expect(emergencyGateForRequest('GET', 'admin/leads/exportXcsv')).toBeNull();
    expect(emergencyGateForRequest('POST', 'admin/internal/control-center/jit/g1/revoke')).toBeNull();
  });

  it('A–O classifiers read the same inventory', () => {
    expect(isControlCenterElevationAction('POST', 'admin/internal/staff')).toBe(true);
    expect(isControlCenterElevationAction('POST', 'admin/internal/staff/s1/offboard')).toBe(false);
    expect(isControlCenterFinancialMutationAction('POST', 'admin/payments/refund')).toBe(true);
    expect(isControlCenterFinancialMutationAction('POST', 'admin/commissions/rates/r1/decide')).toBe(true);
    expect(isControlCenterFinancialMutationAction('POST', 'admin/commissions/rates/defaults')).toBe(false);
    expect(isControlCenterAdminWriteAction('GET', 'admin/leads/export.csv')).toBe(true);
    expect(isControlCenterAdminWriteAction('POST', 'admin/onboarding/partners/p1/pause')).toBe(true);
    expect(isControlCenterAdminWriteAction('POST', 'admin/payments/refund')).toBe(false);
  });

  it('CC-SUP-SEC-030: migration apply hook refuses with FEATURE_DISABLED while elevation is frozen', () => {
    const r = validateMigrationApplyRequest({ founderApprovalRef: 'FOUNDER-DEADBEEFDEADBEEF', mappings: [] }, off('elevation'));
    expect(r).toMatchObject({ ok: false, code: 'FEATURE_DISABLED', details: { capability: 'elevation', category: 'migration_apply' } });
    expect(validateMigrationApplyRequest({ founderApprovalRef: 'FOUNDER-DEADBEEFDEADBEEF', mappings: [] }, {})).toMatchObject({
      ok: false,
      code: 'TRUSTED_APPROVAL_REQUIRED',
    });
  });
});

describe('ControlCenterEmergencyGuard', () => {
  const audits: unknown[] = [];
  const prisma = { auditLog: { create: async (a: unknown) => { audits.push(a); return a; } } };
  const guard = new ControlCenterEmergencyGuard(new Reflector(), prisma as never);
  const owner = { sub: 'owner_1', roles: ['platform_owner'] };

  it('is registered as a global guard in OpsModule', () => {
    const providers = (Reflect.getMetadata('providers', OpsModule) ?? []) as Array<{ provide?: unknown; useClass?: unknown }>;
    expect(providers.some((p) => p.provide === APP_GUARD && p.useClass === ControlCenterEmergencyGuard)).toBe(true);
  });

  it('refuses a real gated handler with 403 FEATURE_DISABLED and audits the refusal', async () => {
    audits.length = 0;
    const h = handlerFor('POST admin/payments/refunds/:refundId/retry');
    const err = await withEnv(off('financialMutations'), () => guard.canActivate(httpCtx(h.cls, h.handler, owner)).then(() => null, (e: unknown) => e));
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(403);
    expect((err as ApiError).getResponse()).toMatchObject({ code: 'FEATURE_DISABLED', capability: 'financialMutations', category: 'refund_execution' });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).toContain('internal.emergency_gate_refused');
  });

  it('fails closed without a user (guard order can never become a bypass)', async () => {
    const h = handlerFor('POST admin/internal/control-center/jit/:id/approve');
    await expect(withEnv(off('elevation'), () => guard.canActivate(httpCtx(h.cls, h.handler)))).rejects.toBeInstanceOf(ApiError);
  });

  it('passes gated handlers when switches are on, and ungated / public handlers when switches are off', async () => {
    const gated = handlerFor('POST admin/internal/control-center/jit/:id/approve');
    expect(await guard.canActivate(httpCtx(gated.cls, gated.handler, owner))).toBe(true);
    const allOff = { ...off('adminWrites'), ...off('elevation'), ...off('financialMutations') };
    const revoke = handlerFor('POST admin/internal/control-center/jit/:id/revoke');
    expect(await withEnv(allOff, () => guard.canActivate(httpCtx(revoke.cls, revoke.handler, owner)))).toBe(true);
    const pub = LeadsPublicController.prototype as unknown as Record<string, object>;
    const pubName = Object.getOwnPropertyNames(pub).find((n) => n !== 'constructor' && routeKeyOf(LeadsPublicController, pub[n]))!;
    expect(await withEnv(allOff, () => guard.canActivate(httpCtx(LeadsPublicController, pub[pubName])))).toBe(true);
  });
});
