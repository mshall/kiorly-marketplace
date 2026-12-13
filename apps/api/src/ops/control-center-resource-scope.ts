/**
 * Control Center resource-level ABAC helpers (MP-P0-02 / master prompt §7.3–7.4).
 *
 * Country scopes for admin list/search/count/export paths.
 * Authorization prefers `assignments` / allowedMarketsForAssignments when present;
 * otherwise roles via allowedMarketsForRoles — never from client headers as authority.
 * Missing/invalid country → fail closed (empty), never expand access
 * (coord with #136 ticket ABAC + #138 country patterns).
 *
 * Product-family defence-in-depth uses RESOURCE_PRODUCT + canAccessWorkspace (auth-public)
 * at the controller.
 */
import { allowedMarketsForAssignments, type RoleAssignment } from '../auth/assignments-public';
import { allowedMarketsForRoles, assertMarketAllowed, deploymentSupportedMarkets } from './control-center-p12';

/** Sentinel used in Prisma `in: []` replacements so an empty allow-list matches nothing. */
export const SCOPE_NONE = '__none__';

/**
 * Resource families that carry an implicit Control Center product workspace.
 * Controllers combine with `canAccessWorkspace(roles, RESOURCE_PRODUCT[family])`.
 */
export const RESOURCE_PRODUCT = {
  bookings: 'marketplace',
  liquidity: 'marketplace',
  providers: 'business',
  partner_connections: 'business',
  leads: 'business',
} as const;

export type ResourceFamily = keyof typeof RESOURCE_PRODUCT;
export type ResourceProductScope = (typeof RESOURCE_PRODUCT)[ResourceFamily];

export type ResourceScope = {
  markets: string[];
};

/** Role-derived market scope for resource queries. Empty markets ⇒ no rows (fail closed). */
export function resourceScopeFor(
  roles: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  assignments?: readonly RoleAssignment[] | null,
  product?: string,
): ResourceScope {
  const markets = assignments?.length
    ? allowedMarketsForAssignments(assignments, {
      product,
      deploymentMarkets: deploymentSupportedMarkets(env),
    })
    : allowedMarketsForRoles(roles, env);
  return { markets };
}

/**
 * Resolve the market set a list/count may return.
 * - Base = assignments (preferred) or allowedMarketsForRoles (server-side; never trust client).
 * - Optional `product` binds markets to a workspace (no product×country Cartesian).
 * - Optional client `requestedMarket` may only *narrow* to one allowed market.
 * - Unknown / out-of-scope requested market ⇒ empty (fail closed; do not fall back to all allowed).
 */
export function resolveResourceMarkets(opts: {
  roles: readonly string[];
  /** R-06 structured seats from AuthUser.assignments when the guard attached them. */
  assignments?: readonly RoleAssignment[] | null;
  /** Product workspace for assignment-bound market lists (e.g. RESOURCE_PRODUCT.bookings). */
  product?: string;
  /** Query/header hint — advisory only; must intersect with role allow-list. */
  requestedMarket?: string | undefined;
  env?: NodeJS.ProcessEnv;
}): string[] {
  const allowed = opts.assignments?.length
    ? allowedMarketsForAssignments(opts.assignments, {
      product: opts.product,
      deploymentMarkets: deploymentSupportedMarkets(opts.env),
    })
    : allowedMarketsForRoles(opts.roles, opts.env);
  if (!allowed.length) return [];
  if (opts.requestedMarket === undefined || opts.requestedMarket === null || String(opts.requestedMarket).trim() === '') {
    return allowed;
  }
  const check = assertMarketAllowed(allowed, String(opts.requestedMarket));
  return check.ok ? [check.market] : [];
}

/** Prisma `where` fragment for models with a `market` column. Empty ⇒ matches nothing. */
export function marketScopeWhere(markets: readonly string[]): { market: { in: string[] } } {
  return { market: { in: markets.length ? [...markets] : [SCOPE_NONE] } };
}

/** True when a stored row market is inside the caller's allow-list. */
export function assertRowMarketInScope(markets: readonly string[], rowMarket: string | null | undefined): boolean {
  if (!markets.length) return false;
  const m = (rowMarket ?? '').trim().toUpperCase();
  if (!m) return false;
  return markets.includes(m);
}

/**
 * Filter in-memory rows by market (for exports / post-query guards).
 * Rows without a market field are dropped (fail closed).
 */
export function filterRowsByMarkets<T extends { market?: string | null }>(
  markets: readonly string[],
  rows: readonly T[],
): T[] {
  if (!markets.length) return [];
  const set = new Set(markets.map((m) => m.toUpperCase()));
  return rows.filter((r) => typeof r.market === 'string' && set.has(r.market.trim().toUpperCase()));
}

/**
 * Pure product-family matrix check used by unit tests (mirrors canAccessWorkspace rules for
 * marketplace_super_admin / business_super_admin / platform_owner without importing Nest).
 * Controllers should call canAccessWorkspace(roles, RESOURCE_PRODUCT[family]) as the authority.
 */
export function resourceFamilyAllowedByRoles(
  roles: readonly string[],
  family: ResourceFamily,
  opts: { legacyBroadEnabled?: boolean } = {},
): boolean {
  const needed = RESOURCE_PRODUCT[family];
  if (roles.some((r) => r === 'platform_owner' || r === 'super_admin')) return true;
  const legacyBroad = roles.some((r) => r === 'ops_admin' || r === 'finance' || r === 'support' || r === 'growth_admin');
  if (legacyBroad && opts.legacyBroadEnabled !== false) return true;
  if (roles.includes('marketplace_super_admin') && needed === 'marketplace') return true;
  if (roles.includes('business_super_admin') && needed === 'business') return true;
  if (roles.some((r) => r.startsWith('kiorly_')) && needed === 'business') return true;
  // Other marketplace-family department roles (marketing/sales) when legacy is off:
  if (
    opts.legacyBroadEnabled === false &&
    needed === 'marketplace' &&
    roles.some((r) => r === 'marketing' || r === 'sales' || r === 'marketplace_super_admin')
  ) {
    return true;
  }
  return false;
}
