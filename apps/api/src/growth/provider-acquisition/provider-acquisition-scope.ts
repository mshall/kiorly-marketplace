/**
 * R11-02 — Provider Acquisition CRM resource ABAC (assignment-preserving).
 *
 * Role allow-lists remain a coarse gate. Business product × country/market × vertical
 * must sit on ONE eligible assignment. Omitted client market/vertical filters never
 * broaden past the seat allow-list (list/count fail closed to empty scoped set).
 *
 * Pure helpers — no Nest, no Prisma.
 */
import type { AuthRoleAssignment, AuthUser } from '@kiorly/platform/common/auth';
import { evaluateAbacAccess } from '@kiorly/platform/common/abac-dimensions';
import {
  SCOPE_ANY,
  buildScopeTuples,
  narrowScopeTuples,
  scopeDimensionUnion,
  type ScopeTuple,
} from '@kiorly/platform/common/assignment-scoped-query';
import { DEFAULT_MARKET } from '@kiorly/platform/market/market-core-public';
import { PAC_IMPORT_ROLES, PAC_READ_ROLES, PAC_WRITE_ROLES } from './provider-acquisition';

export const PAC_PRODUCT = 'business' as const;

/**
 * Nest-free mirrors of ops/control-center-p12 market helpers (module-boundary safe).
 * Keep semantics aligned with CONTROL_CENTER_MARKETS + default-market-only non-governance seats.
 */
const GOVERNANCE_ROLES = ['platform_owner', 'super_admin'] as const;

function deploymentSupportedMarkets(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = (env.CONTROL_CENTER_MARKETS ?? DEFAULT_MARKET).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  return raw.length ? [...new Set(raw)] : [DEFAULT_MARKET];
}

function allowedMarketsForRoles(roles: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const deployment = deploymentSupportedMarkets(env);
  if (roles.some((r) => (GOVERNANCE_ROLES as readonly string[]).includes(r))) return deployment;
  return deployment.includes(DEFAULT_MARKET) ? [DEFAULT_MARKET] : [deployment[0] ?? DEFAULT_MARKET];
}

export type PacAction = 'read' | 'write' | 'import';

export type PacScope = {
  markets: string[];
  tuples: ScopeTuple[];
  source: 'assignments' | 'legacy-roles';
};

export type PacAccessDecision =
  | { ok: true; matched?: AuthRoleAssignment; markets: string[] }
  | { ok: false; reason: string; detail: string; markets: string[] };

type PrincipalObject = { roles: readonly string[]; assignments?: readonly AuthRoleAssignment[] | null };
type Principal = readonly string[] | PrincipalObject | Pick<AuthUser, 'roles' | 'assignments'>;

function isPrincipalObject(principal: Principal): principal is PrincipalObject {
  return typeof principal === 'object' && principal !== null && !Array.isArray(principal) && 'roles' in principal;
}

function rolesOf(principal: Principal): readonly string[] {
  return isPrincipalObject(principal) ? principal.roles : principal;
}

function assignmentsOf(principal: Principal): readonly AuthRoleAssignment[] {
  if (!isPrincipalObject(principal)) return [];
  return principal.assignments?.length ? principal.assignments : [];
}

function roleCan(role: string, action: PacAction): boolean {
  if (action === 'import') return (PAC_IMPORT_ROLES as readonly string[]).includes(role);
  if (action === 'write') return (PAC_WRITE_ROLES as readonly string[]).includes(role);
  return (PAC_READ_ROLES as readonly string[]).includes(role);
}

function marketsForAssignment(a: AuthRoleAssignment, deployment: readonly string[]): string[] {
  const list = (a.countries ?? []).map((c) => String(c).trim().toUpperCase()).filter(Boolean);
  if (!list.length) return [];
  if (list.includes(SCOPE_ANY)) return [...deployment];
  return list.filter((c) => deployment.includes(c));
}

function productsForAssignment(a: AuthRoleAssignment): string[] {
  if (!roleCan(a.role, 'read')) return [];
  const seat = String(a.productScope ?? '').trim().toLowerCase();
  if (!seat || seat === SCOPE_ANY || seat === 'global' || a.source === 'legacy') {
    return [PAC_PRODUCT];
  }
  return seat === PAC_PRODUCT ? [PAC_PRODUCT] : [];
}

export function pacScopeFor(
  principal: Principal,
  opts: { action?: PacAction; env?: NodeJS.ProcessEnv; now?: Date } = {},
): PacScope {
  const action = opts.action ?? 'read';
  const roles = rolesOf(principal);
  const assignments = assignmentsOf(principal);
  const deployment = deploymentSupportedMarkets(opts.env);

  if (assignments.length) {
    const tuples = buildScopeTuples(assignments, {
      heldRoles: roles,
      products: (a) => (roleCan(a.role, action) ? productsForAssignment(a) : []),
      countries: (a) => marketsForAssignment(a, deployment),
    }).filter((t) => (t.product?.length ?? 1) > 0 && (t.country?.length ?? 1) > 0);
    if (!tuples.length) return { markets: [], tuples: [], source: 'assignments' };
    return {
      source: 'assignments',
      markets: scopeDimensionUnion(tuples, 'country') ?? [],
      tuples,
    };
  }

  const tuples: ScopeTuple[] = [];
  for (const role of new Set(roles)) {
    if (!roleCan(role, action)) continue;
    const markets = allowedMarketsForRoles([role], opts.env);
    if (!markets.length) continue;
    tuples.push({
      role,
      product: [PAC_PRODUCT],
      country: markets,
      organization: null,
      tenant: null,
      resourceType: null,
      source: 'legacy-role',
    });
  }
  if (!tuples.length) return { markets: [], tuples: [], source: 'legacy-roles' };
  return {
    source: 'legacy-roles',
    markets: scopeDimensionUnion(tuples, 'country') ?? [],
    tuples,
  };
}

export function resolvePacMarkets(opts: {
  principal: Principal;
  action?: PacAction;
  requestedMarket?: string | undefined;
  env?: NodeJS.ProcessEnv;
}): string[] {
  const scope = pacScopeFor(opts.principal, { action: opts.action, env: opts.env });
  if (!scope.markets.length) return [];
  const requested = opts.requestedMarket == null ? '' : String(opts.requestedMarket).trim();
  if (!requested) return scope.markets;
  const narrowed = narrowScopeTuples(scope.tuples, 'country', requested);
  return scopeDimensionUnion(narrowed, 'country') ?? [];
}

/** Prisma where for GrowthProviderProspect list/count — fail closed when empty. */
export function pacProspectScopeWhere(
  scope: PacScope,
  opts: { markets?: readonly string[]; vertical?: string } = {},
): Record<string, unknown> {
  let tuples = scope.tuples;
  if (opts.markets?.length) {
    const allow = new Set(opts.markets.map((m) => m.toUpperCase()));
    tuples = tuples
      .map((t) => {
        if (!t.country?.length) return { ...t, country: [...allow] };
        return { ...t, country: t.country.filter((c) => allow.has(c)) };
      })
      .filter((t) => (t.country?.length ?? 0) > 0);
  }
  if (!tuples.length) return { id: '__none__' };

  const ors: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const t of tuples) {
    const countries = t.country?.length ? t.country : null;
    if (!countries?.length) continue;
    const w: Record<string, unknown> = { market: { in: [...countries] } };
    if (opts.vertical) {
      w.vertical = opts.vertical.toUpperCase();
    } else if (t.vertical?.length) {
      w.vertical = { in: t.vertical.map((v) => v.toUpperCase()) };
    }
    const key = JSON.stringify(w);
    if (seen.has(key)) continue;
    seen.add(key);
    ors.push(w);
  }
  return ors.length ? { OR: ors } : { id: '__none__' };
}

export function assertPacResourceAccess(opts: {
  principal: Principal;
  action: PacAction;
  market?: string | null;
  vertical?: string | null;
  resourceId?: string;
  now?: Date;
  env?: NodeJS.ProcessEnv;
}): PacAccessDecision {
  const roles = rolesOf(opts.principal);
  if (!roles.some((r) => roleCan(r, opts.action))) {
    return {
      ok: false,
      reason: 'FORBIDDEN_ROLE',
      detail: 'Insufficient role for provider acquisition CRM',
      markets: [],
    };
  }

  const scope = pacScopeFor(opts.principal, { action: opts.action, now: opts.now, env: opts.env });
  if (!scope.tuples.length || !scope.markets.length) {
    return {
      ok: false,
      reason: 'FORBIDDEN_SCOPE',
      detail: 'no provider-acquisition assignment covers Business × market',
      markets: scope.markets,
    };
  }

  const marketRaw = opts.market == null || String(opts.market).trim() === ''
    ? undefined
    : String(opts.market).trim().toUpperCase();
  if (marketRaw) {
    if (!/^[A-Z]{2}$/.test(marketRaw)) {
      return { ok: false, reason: 'COUNTRY_MISMATCH', detail: 'market must be an ISO country code', markets: scope.markets };
    }
    if (!scope.markets.includes(marketRaw)) {
      return {
        ok: false,
        reason: 'FORBIDDEN_SCOPE',
        detail: `market ${marketRaw} is outside provider-acquisition assignment scope`,
        markets: scope.markets,
      };
    }
  }

  const vertical = opts.vertical == null || String(opts.vertical).trim() === ''
    ? undefined
    : String(opts.vertical).trim().toLowerCase();

  const needsActionAuth = !!(marketRaw || vertical || opts.resourceId);
  if (!needsActionAuth) {
    return { ok: true, markets: scope.markets };
  }

  const assignments = assignmentsOf(opts.principal);
  const seats = assignments.length
    ? assignments
    : roles.filter((r) => roleCan(r, opts.action)).map((role): AuthRoleAssignment => ({
      role,
      productScope: PAC_PRODUCT,
      countries: allowedMarketsForRoles([role], opts.env),
      verticals: ['*'],
      status: 'ACTIVE',
      source: 'legacy',
    }));

  const decision = evaluateAbacAccess(seats, {
    product: PAC_PRODUCT,
    country: marketRaw,
    vertical,
    resourceType: 'provider.acquisition.prospect',
    resourceId: opts.resourceId ?? undefined,
    now: opts.now,
  });

  if (!decision.allowed) {
    return {
      ok: false,
      reason: decision.reason ?? 'NO_MATCHING_ASSIGNMENT',
      detail: decision.detail ?? 'no single assignment covers the provider-acquisition operation',
      markets: scope.markets,
    };
  }

  return { ok: true, matched: decision.matched, markets: scope.markets };
}
