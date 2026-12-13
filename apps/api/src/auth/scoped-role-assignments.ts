/**
 * Control Center P0 §7.1–7.2: assignment-scoped authorization evaluation.
 *
 * Multiple role assignments must NEVER form a Cartesian product of
 * product × country × vertical (or org/tenant/resource). Each assignment is
 * evaluated as an atomic tuple — a request is allowed only when ONE assignment
 * simultaneously satisfies every dimension present in the request context.
 *
 * Integration seam (R-06 guard wiring):
 * - Passport may emit optional claim `kx_role_assignments` (structured).
 * - Until then, `assignmentsFromLegacyRoles` synthesizes one assignment per
 *   flat `kx_roles` entry (EG + unrestricted vertical within the role's product).
 * - `jwt-auth.guard` always resolves assignments onto `AuthUser.assignments` and
 *   evaluates country via `allowedMarketsForAssignmentsEnv` (claim when present;
 *   else synthesize from flat `kx_roles` — same EG pilot behavior as before).
 * - Guards/services also call `evaluateAssignmentAccess` / `marketsForProductVertical`
 *   via auth-public (and ops-public re-exports for market helpers).
 * - Stacks with #138 (country always), #157 (resource ABAC filters), #139 (JIT
 *   scopes already carry product/market/vertical — map via `assignmentFromJitScope`).
 */
import { internalRole, productScopeOf, type ProductScope } from './internal-roles';

/** Vertical codes used by Control Center / JIT scopes (align with control-center-jit when merged). */
export const CONTROL_CENTER_VERTICALS = [
  'clinic', 'nurse', 'pharmacy', 'lab', 'radiology', 'dental', 'homecare', 'surgical',
] as const;
export type ControlCenterVertical = (typeof CONTROL_CENTER_VERTICALS)[number];

/** Wildcard: assignment covers every value of that dimension (within other bounds). */
export const SCOPE_WILDCARD = '*' as const;

export type AssignmentStatus = 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED' | 'PENDING';

/**
 * Authoritative scoped role assignment (§7.1). Adapt to Passport/workforce rows
 * or JWT claims — do not invent a second IdP.
 */
export interface RoleAssignment {
  /** Opaque id when stored; optional on claim-only paths. */
  id?: string;
  role: string;
  /** Product workspace. When omitted, derived from INTERNAL_ROLES.productScope. */
  productScope: ProductScope | typeof SCOPE_WILDCARD;
  /** ISO country codes, or ['*'] for all (governance / break-glass only in practice). */
  countries: readonly string[];
  /** Vertical codes, or ['*'] when the seat is not vertical-bound. */
  verticals: readonly string[];
  organizations?: readonly string[];
  tenants?: readonly string[];
  resources?: readonly string[];
  effectiveFrom?: Date | string | null;
  effectiveUntil?: Date | string | null;
  status?: AssignmentStatus;
  approvalRef?: string | null;
  grantedBy?: string | null;
}

/** Request / resource context for evaluation (§7.2). Absent fields are not checked. */
export interface AssignmentEvalContext {
  role?: string;
  /** Any-of role need (like @Roles). */
  rolesAnyOf?: readonly string[];
  product?: ProductScope | string;
  country?: string;
  vertical?: string;
  organization?: string;
  tenant?: string;
  resource?: string;
  /** Optional wall clock for effective window (defaults to now). */
  now?: Date;
}

export type AssignmentDenyReason =
  | 'NO_ASSIGNMENTS'
  | 'NO_MATCHING_ASSIGNMENT'
  | 'INACTIVE'
  | 'OUTSIDE_EFFECTIVE_WINDOW'
  | 'PRODUCT_MISMATCH'
  | 'COUNTRY_MISMATCH'
  | 'VERTICAL_MISMATCH'
  | 'ORGANIZATION_MISMATCH'
  | 'TENANT_MISMATCH'
  | 'RESOURCE_MISMATCH'
  | 'ROLE_MISMATCH';

export interface AssignmentEvalResult {
  allowed: boolean;
  /** The single assignment that satisfied every dimension (never a cross-product). */
  matched?: RoleAssignment;
  reason?: AssignmentDenyReason;
  /** Short machine-readable detail for audits (no PHI). */
  detail?: string;
}

const GLOBAL_GOVERNANCE = new Set(['platform_owner', 'super_admin']);

function asDate(v: Date | string | null | undefined): Date | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function normCountry(c: string): string {
  return c.trim().toUpperCase();
}

function normVertical(v: string): string {
  return v.trim().toLowerCase();
}

function normProduct(p: string): string {
  return p.trim().toLowerCase();
}

function listIncludes(list: readonly string[] | undefined, value: string, normalize: (s: string) => string): boolean {
  if (!list?.length) return false;
  if (list.some((x) => x === SCOPE_WILDCARD)) return true;
  const want = normalize(value);
  return list.some((x) => normalize(String(x)) === want);
}

/** True when the assignment is ACTIVE (default) and inside its effective window. */
export function isAssignmentEffective(a: RoleAssignment, now: Date = new Date()): boolean {
  const status = a.status ?? 'ACTIVE';
  if (status !== 'ACTIVE') return false;
  const from = asDate(a.effectiveFrom ?? null);
  const until = asDate(a.effectiveUntil ?? null);
  if (from && now < from) return false;
  if (until && now > until) return false;
  return true;
}

function resolvedProduct(a: RoleAssignment): ProductScope | typeof SCOPE_WILDCARD {
  if (a.productScope) return a.productScope;
  const fromRole = productScopeOf(a.role);
  return fromRole ?? SCOPE_WILDCARD;
}

function roleMatchesNeed(a: RoleAssignment, ctx: AssignmentEvalContext): boolean {
  if (ctx.role) return a.role === ctx.role || GLOBAL_GOVERNANCE.has(a.role);
  if (ctx.rolesAnyOf?.length) {
    if (ctx.rolesAnyOf.includes(a.role)) return true;
    // Break-glass satisfies any need list that includes legacy super_admin / platform_owner.
    if (GLOBAL_GOVERNANCE.has(a.role) && ctx.rolesAnyOf.some((r) => GLOBAL_GOVERNANCE.has(r) || r === 'ops_admin')) return true;
    return false;
  }
  return true; // no role dimension in context → do not filter by role
}

/**
 * Evaluate whether ANY single assignment covers the full request context.
 * Dimensions present on the context must all match the same assignment.
 */
export function evaluateAssignmentAccess(
  assignments: readonly RoleAssignment[],
  ctx: AssignmentEvalContext,
): AssignmentEvalResult {
  if (!assignments.length) return { allowed: false, reason: 'NO_ASSIGNMENTS', detail: 'no role assignments' };
  const now = ctx.now ?? new Date();

  for (const a of assignments) {
    if (!isAssignmentEffective(a, now)) continue;
    if (!roleMatchesNeed(a, ctx)) continue;

    if (ctx.product != null && String(ctx.product).trim() !== '') {
      const want = normProduct(String(ctx.product));
      const have = resolvedProduct(a);
      if (have !== SCOPE_WILDCARD && have !== 'global' && normProduct(have) !== want) continue;
    }

    if (ctx.country != null && String(ctx.country).trim() !== '') {
      if (!listIncludes(a.countries, String(ctx.country), normCountry)) continue;
    }

    if (ctx.vertical != null && String(ctx.vertical).trim() !== '') {
      if (!listIncludes(a.verticals, String(ctx.vertical), normVertical)) continue;
    }

    if (ctx.organization != null && String(ctx.organization).trim() !== '') {
      // Empty organizations ⇒ no org restriction on this assignment.
      if (a.organizations?.length && !listIncludes(a.organizations, String(ctx.organization), (s) => s.trim())) continue;
    }

    if (ctx.tenant != null && String(ctx.tenant).trim() !== '') {
      if (a.tenants?.length && !listIncludes(a.tenants, String(ctx.tenant), (s) => s.trim())) continue;
    }

    if (ctx.resource != null && String(ctx.resource).trim() !== '') {
      if (a.resources?.length && !listIncludes(a.resources, String(ctx.resource), (s) => s.trim())) continue;
    }

    return { allowed: true, matched: a };
  }

  return {
    allowed: false,
    reason: 'NO_MATCHING_ASSIGNMENT',
    detail: 'no single assignment covers product×country×vertical×role together',
  };
}

/** Convenience boolean for callers that do not need the matched row. */
export function assignmentAllows(assignments: readonly RoleAssignment[], ctx: AssignmentEvalContext): boolean {
  return evaluateAssignmentAccess(assignments, ctx).allowed;
}

/**
 * Markets authorized for a *specific* product (+ optional vertical) together.
 * Used by resource ABAC (#157) so Marketplace×EG and Business×AE never become
 * Marketplace×AE / Business×EG via set cross-product.
 */
export function marketsForProductVertical(
  assignments: readonly RoleAssignment[],
  product: ProductScope | string,
  vertical?: string | null,
  now: Date = new Date(),
): string[] {
  const out = new Set<string>();
  const wantProduct = normProduct(String(product));
  for (const a of assignments) {
    if (!isAssignmentEffective(a, now)) continue;
    const have = resolvedProduct(a);
    if (have !== SCOPE_WILDCARD && have !== 'global' && normProduct(have) !== wantProduct) continue;
    if (vertical != null && String(vertical).trim() !== '') {
      if (!listIncludes(a.verticals, String(vertical), normVertical)) continue;
    }
    for (const c of a.countries) {
      if (c === SCOPE_WILDCARD) {
        // Wildcard country on a non-governance seat still fails closed to EG at the market helper layer;
        // here we only record the sentinel for the caller to expand against deployment markets.
        out.add(SCOPE_WILDCARD);
      } else {
        out.add(normCountry(c));
      }
    }
  }
  return [...out];
}

/** Countries that appear on any effective assignment (header pre-check only — not product-bound). */
export function marketsFromAnyAssignment(
  assignments: readonly RoleAssignment[],
  now: Date = new Date(),
): string[] {
  const out = new Set<string>();
  for (const a of assignments) {
    if (!isAssignmentEffective(a, now)) continue;
    for (const c of a.countries) out.add(c === SCOPE_WILDCARD ? SCOPE_WILDCARD : normCountry(c));
  }
  return [...out];
}

/**
 * Assignment markets ∩ deployment-supported markets.
 * Prefer passing `product` (+ optional `vertical`) so Marketplace×EG and Business×AE
 * never authorize Marketplace×AE via a flat country union.
 */
export function allowedMarketsForAssignments(
  assignments: readonly RoleAssignment[],
  opts: {
    product?: string;
    vertical?: string | null;
    deploymentMarkets: readonly string[];
    now?: Date;
  },
): string[] {
  const deployment = [...new Set(opts.deploymentMarkets.map(normCountry).filter(Boolean))];
  const deploySet = new Set(deployment);
  const raw = opts.product
    ? marketsForProductVertical(assignments, opts.product, opts.vertical, opts.now)
    : marketsFromAnyAssignment(assignments, opts.now);
  if (raw.includes(SCOPE_WILDCARD)) return deployment;
  return raw.filter((m) => deploySet.has(m));
}

/**
 * Roles that are active for a concrete (product, country, vertical) context.
 * Never returns the flat union of all roles across all countries.
 */
export function rolesInContext(
  assignments: readonly RoleAssignment[],
  ctx: Pick<AssignmentEvalContext, 'product' | 'country' | 'vertical' | 'now'>,
): string[] {
  const now = ctx.now ?? new Date();
  const roles = new Set<string>();
  for (const a of assignments) {
    if (!isAssignmentEffective(a, now)) continue;
    const probe: AssignmentEvalContext = { ...ctx, now };
    // Re-use dimension checks without role need.
    if (evaluateAssignmentAccess([a], probe).allowed) roles.add(a.role);
  }
  return [...roles];
}

/** Flat role list for display / legacy @Roles — NOT an authorization authority by itself. */
export function rolesFromAssignments(assignments: readonly RoleAssignment[], now: Date = new Date()): string[] {
  return [...new Set(assignments.filter((a) => isAssignmentEffective(a, now)).map((a) => a.role))];
}

/**
 * Synthesize assignments from legacy flat `kx_roles` (Passport today).
 * Each role becomes ONE assignment: role's productScope + EG (or deployment for governance) + vertical *.
 * This preserves today's EG-only department seats without inventing cross-country privilege.
 */
export function assignmentsFromLegacyRoles(
  roles: readonly string[],
  opts: { deploymentMarkets?: readonly string[]; defaultCountry?: string } = {},
): RoleAssignment[] {
  const defaultCountry = normCountry(opts.defaultCountry ?? 'EG');
  const deployment = (opts.deploymentMarkets?.length ? opts.deploymentMarkets : [defaultCountry]).map(normCountry);
  const out: RoleAssignment[] = [];
  for (const role of roles) {
    if (!role || typeof role !== 'string') continue;
    const ir = internalRole(role);
    const productScope: ProductScope | typeof SCOPE_WILDCARD = ir?.productScope ?? SCOPE_WILDCARD;
    const countries = GLOBAL_GOVERNANCE.has(role) ? deployment : [defaultCountry];
    out.push({
      role,
      productScope,
      countries,
      verticals: [SCOPE_WILDCARD],
      status: 'ACTIVE',
    });
  }
  return out;
}

/** Map a JIT PAM scope (#139) onto a RoleAssignment for evaluation. */
export function assignmentFromJitScope(input: {
  role: string;
  product: string;
  market: string;
  vertical?: string | null;
  orgId?: string | null;
  effectiveUntil?: Date | string | null;
  grantedBy?: string | null;
  approvalRef?: string | null;
}): RoleAssignment {
  const vertical = input.vertical == null || input.vertical === '' ? SCOPE_WILDCARD : normVertical(input.vertical);
  return {
    role: input.role,
    productScope: normProduct(input.product) as ProductScope,
    countries: [normCountry(input.market)],
    verticals: [vertical],
    organizations: input.orgId ? [String(input.orgId)] : undefined,
    effectiveUntil: input.effectiveUntil ?? null,
    status: 'ACTIVE',
    grantedBy: input.grantedBy ?? null,
    approvalRef: input.approvalRef ?? null,
  };
}

type RawAssignmentClaim = Record<string, unknown>;

function parseCountries(raw: RawAssignmentClaim): string[] {
  if (Array.isArray(raw.countries)) return raw.countries.map((c) => normCountry(String(c))).filter(Boolean);
  if (typeof raw.country === 'string' && raw.country.trim()) return [normCountry(raw.country)];
  if (typeof raw.market === 'string' && raw.market.trim()) return [normCountry(raw.market)];
  return ['EG'];
}

function parseVerticals(raw: RawAssignmentClaim): string[] {
  if (Array.isArray(raw.verticals)) return raw.verticals.map((v) => (String(v).trim() === SCOPE_WILDCARD ? SCOPE_WILDCARD : normVertical(String(v)))).filter(Boolean);
  if (typeof raw.vertical === 'string' && raw.vertical.trim()) {
    return raw.vertical.trim() === SCOPE_WILDCARD ? [SCOPE_WILDCARD] : [normVertical(raw.vertical)];
  }
  return [SCOPE_WILDCARD];
}

function parseStringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v.map((x) => String(x).trim()).filter(Boolean);
  return list.length ? list : undefined;
}

/**
 * Parse optional Passport claim `kx_role_assignments`.
 * Returns null when the claim is absent/empty so callers fall back to legacy roles.
 */
export function parseRoleAssignmentClaims(claim: unknown): RoleAssignment[] | null {
  if (claim == null) return null;
  if (!Array.isArray(claim) || claim.length === 0) return null;
  const out: RoleAssignment[] = [];
  for (const row of claim) {
    if (!row || typeof row !== 'object') continue;
    const r = row as RawAssignmentClaim;
    const role = typeof r.role === 'string' ? r.role.trim() : '';
    if (!role) continue;
    const productRaw = r.productScope ?? r.product ?? internalRole(role)?.productScope ?? SCOPE_WILDCARD;
    const productScope = (String(productRaw).trim() || SCOPE_WILDCARD) as ProductScope | typeof SCOPE_WILDCARD;
    const statusRaw = typeof r.status === 'string' ? r.status.trim().toUpperCase() : 'ACTIVE';
    const status = (['ACTIVE', 'SUSPENDED', 'EXPIRED', 'REVOKED', 'PENDING'].includes(statusRaw)
      ? statusRaw
      : 'ACTIVE') as AssignmentStatus;
    out.push({
      id: typeof r.id === 'string' ? r.id : undefined,
      role,
      productScope: productScope === SCOPE_WILDCARD ? SCOPE_WILDCARD : (normProduct(String(productScope)) as ProductScope),
      countries: parseCountries(r),
      verticals: parseVerticals(r),
      organizations: parseStringList(r.organizations ?? r.organizationIds),
      tenants: parseStringList(r.tenants ?? r.tenantIds),
      resources: parseStringList(r.resources ?? r.resourceIds),
      effectiveFrom: (r.effectiveFrom as string | undefined) ?? null,
      effectiveUntil: (r.effectiveUntil as string | undefined) ?? null,
      status,
      approvalRef: typeof r.approvalRef === 'string' ? r.approvalRef : null,
      grantedBy: typeof r.grantedBy === 'string' ? r.grantedBy : null,
    });
  }
  return out.length ? out : null;
}

/**
 * Resolve the authoritative assignment list for a token payload.
 * Prefer structured `kx_role_assignments`; otherwise synthesize from `kx_roles`.
 * Optional `extra` (e.g. active JIT rows mapped via assignmentFromJitScope) are appended.
 */
export function resolveRoleAssignments(input: {
  kxRoles?: readonly string[] | null;
  kxRoleAssignments?: unknown;
  deploymentMarkets?: readonly string[];
  extra?: readonly RoleAssignment[];
}): RoleAssignment[] {
  const fromClaim = parseRoleAssignmentClaims(input.kxRoleAssignments);
  const base = fromClaim ?? assignmentsFromLegacyRoles(input.kxRoles ?? [], {
    deploymentMarkets: input.deploymentMarkets,
  });
  if (!input.extra?.length) return base;
  return [...base, ...input.extra];
}

/**
 * Cartesian-expansion probe used by unit tests and security regression.
 * Returns unauthorized mixes that a naive roles×countries×verticals union would allow
 * but assignment-scoped evaluation must deny for the founder §7.2 example.
 */
export function unauthorizedCartesianMixes(assignments: readonly RoleAssignment[]): Array<{
  label: string;
  ctx: AssignmentEvalContext;
}> {
  const products = new Set(assignments.map((a) => resolvedProduct(a)));
  const countries = new Set(assignments.flatMap((a) => [...a.countries]));
  const verticals = new Set(assignments.flatMap((a) => [...a.verticals]));
  const roles = new Set(assignments.map((a) => a.role));
  // Only meaningful when there are at least two distinct scoped seats.
  if (assignments.length < 2) return [];
  const mixes: Array<{ label: string; ctx: AssignmentEvalContext }> = [];
  for (const role of roles) {
    for (const product of products) {
      if (product === SCOPE_WILDCARD) continue;
      for (const country of countries) {
        if (country === SCOPE_WILDCARD) continue;
        for (const vertical of verticals) {
          if (vertical === SCOPE_WILDCARD) continue;
          const ctx: AssignmentEvalContext = {
            role,
            product: product as ProductScope,
            country,
            vertical,
          };
          if (!assignmentAllows(assignments, ctx)) {
            mixes.push({
              label: `${role} @ ${product}/${country}/${vertical}`,
              ctx,
            });
          }
        }
      }
    }
  }
  return mixes;
}
