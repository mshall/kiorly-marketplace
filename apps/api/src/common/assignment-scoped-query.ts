/**
 * CC-SUP-002: assignment-preserving query policy (Control Center P0 §7.1–7.2 applied to row queries).
 *
 * Every structured assignment becomes ONE scope tuple (role + product + country + organization + tenant).
 * A row is visible when a single tuple covers every dimension of that row. Queries are an OR of complete
 * tuples — never `{ org: { in: unionOfOrgs } } AND { tenant: { in: unionOfTenants } }`, which would
 * cross-multiply separate seats and let a wildcard on one seat lift the restriction of another.
 *
 * Shared kernel (no Nest, no auth-module internals) so ops/auth/catalog/booking callers and pure unit specs
 * can all use it. Effective-window semantics mirror `auth/scoped-role-assignments` (`isAssignmentEffective`),
 * which re-exports the implementation from here so there is one definition.
 */
import type { AuthRoleAssignment } from './auth';

export const SCOPE_ANY = '*' as const;

export type ScopeDimension = 'product' | 'country' | 'organization' | 'tenant';
export const SCOPE_DIMENSIONS: readonly ScopeDimension[] = ['product', 'country', 'organization', 'tenant'];

/**
 * One authorization tuple. Per dimension: `null` = unrestricted, otherwise the allowed values
 * (an empty list allows nothing, so the tuple contributes no rows).
 */
export interface ScopeTuple {
  role: string;
  product: readonly string[] | null;
  country: readonly string[] | null;
  organization: readonly string[] | null;
  tenant: readonly string[] | null;
  source: 'assignment' | 'legacy-role';
}

/** Column that carries each dimension on a given model. An unmapped dimension cannot be enforced on that model. */
export type ScopeFieldMap = Partial<Record<ScopeDimension, string>>;

export type ScopeRow = Record<string, unknown>;

type Effectivity = Pick<AuthRoleAssignment, 'status' | 'effectiveFrom' | 'effectiveUntil'>;

function asDate(v: Date | string | null | undefined): Date | null {
  if (v == null || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const hasBound = (v: Date | string | null | undefined): boolean => v != null && v !== '';

/** ACTIVE (default) and inside its effective window. A bound that is set but unparseable fails closed (never "no bound"). */
export function isAssignmentEffective(a: Effectivity, now: Date = new Date()): boolean {
  if ((a.status ?? 'ACTIVE') !== 'ACTIVE') return false;
  const from = asDate(a.effectiveFrom ?? null);
  const until = asDate(a.effectiveUntil ?? null);
  if ((hasBound(a.effectiveFrom) && !from) || (hasBound(a.effectiveUntil) && !until)) return false;
  if (from && now < from) return false;
  if (until && now > until) return false;
  return true;
}

const normalizers: Record<ScopeDimension, (s: string) => string> = {
  product: (s) => s.trim().toLowerCase(),
  country: (s) => s.trim().toUpperCase(),
  organization: (s) => s.trim(),
  tenant: (s) => s.trim(),
};

export function normalizeScopeValue(dim: ScopeDimension, v: unknown): string {
  return v == null ? '' : normalizers[dim](String(v));
}

/** Organization / tenant list of an assignment: empty or containing `*` ⇒ unrestricted (`null`). */
export function ownershipList(list: readonly string[] | null | undefined, dim: 'organization' | 'tenant'): string[] | null {
  if (!list?.length || list.some((x) => String(x).trim() === SCOPE_ANY)) return null;
  const out = [...new Set(list.map((x) => normalizeScopeValue(dim, x)).filter(Boolean))];
  return out.length ? out : null;
}

/**
 * Build tuples from structured assignments. Callers decide which products / countries a single assignment
 * yields on their resource (e.g. ticket product scopes of the seat's role); org / tenant come from the seat.
 * `heldRoles`, when given, drops seats whose role the principal no longer holds (directory / token wins).
 */
export function buildScopeTuples(
  assignments: readonly AuthRoleAssignment[],
  opts: {
    products: (a: AuthRoleAssignment) => readonly string[] | null;
    countries: (a: AuthRoleAssignment) => readonly string[] | null;
    heldRoles?: readonly string[];
    now?: Date;
  },
): ScopeTuple[] {
  const now = opts.now ?? new Date();
  const held = opts.heldRoles ? new Set(opts.heldRoles) : null;
  const out: ScopeTuple[] = [];
  for (const a of assignments) {
    if (!a?.role || !isAssignmentEffective(a, now)) continue;
    if (held && !held.has(a.role)) continue;
    const product = opts.products(a);
    const country = opts.countries(a);
    out.push({
      role: a.role,
      product: product == null ? null : [...new Set(product.map((p) => normalizeScopeValue('product', p)).filter(Boolean))],
      country: country == null ? null : [...new Set(country.map((c) => normalizeScopeValue('country', c)).filter(Boolean))],
      organization: ownershipList(a.organizations, 'organization'),
      tenant: ownershipList(a.tenants, 'tenant'),
      source: 'assignment',
    });
  }
  return out;
}

/** False when the tuple can never match a row on this model (empty allow-list, or a restriction the model cannot carry). */
export function tupleEnforceable(t: ScopeTuple, fields: ScopeFieldMap): boolean {
  for (const dim of SCOPE_DIMENSIONS) {
    const allowed = t[dim];
    if (allowed == null) continue;
    if (!allowed.length || !fields[dim]) return false;
  }
  return true;
}

/** Prisma `where` for one tuple (AND of its restricted dimensions), or null when it can match nothing. */
export function tupleWhere(t: ScopeTuple, fields: ScopeFieldMap): Record<string, unknown> | null {
  if (!tupleEnforceable(t, fields)) return null;
  const where: Record<string, unknown> = {};
  for (const dim of SCOPE_DIMENSIONS) {
    const allowed = t[dim];
    if (allowed == null) continue;
    where[fields[dim]!] = { in: [...allowed] };
  }
  return where;
}

/**
 * Prisma `where` for a tuple set: `{ OR: [tuple1, tuple2, …] }`. No enforceable tuple ⇒ `{ OR: [] }`, which
 * Prisma evaluates as "no rows" (fail closed). Combine with other filters via `AND`, never by spreading next to
 * another `OR`.
 */
export function scopeTuplesWhere(tuples: readonly ScopeTuple[], fields: ScopeFieldMap): { OR: Record<string, unknown>[] } {
  const ors: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const t of tuples) {
    const w = tupleWhere(t, fields);
    if (!w) continue;
    const key = JSON.stringify(w);
    if (seen.has(key)) continue;
    seen.add(key);
    ors.push(w);
  }
  return { OR: ors };
}

/**
 * Row check for one tuple. A restricted dimension needs the row value to be present AND listed — a ticket with
 * no organization is not inside an organization-restricted seat (unlike request-context evaluation, where an
 * absent dimension is simply not checked).
 */
export function tupleMatchesRow(t: ScopeTuple, fields: ScopeFieldMap, row: ScopeRow): boolean {
  if (!tupleEnforceable(t, fields)) return false;
  for (const dim of SCOPE_DIMENSIONS) {
    const allowed = t[dim];
    if (allowed == null) continue;
    const v = normalizeScopeValue(dim, row[fields[dim]!]);
    if (!v || !allowed.includes(v)) return false;
  }
  return true;
}

/** The first single tuple covering the whole row, or null. Never combines dimensions across tuples. */
export function matchScopeTuple(tuples: readonly ScopeTuple[], fields: ScopeFieldMap, row: ScopeRow): ScopeTuple | null {
  return tuples.find((t) => tupleMatchesRow(t, fields, row)) ?? null;
}

/**
 * Narrow every tuple on one dimension to `value` (a filter that may only shrink scope, e.g. a requested market
 * or productScope query param). Tuples that do not allow the value are dropped.
 */
export function narrowScopeTuples(tuples: readonly ScopeTuple[], dim: ScopeDimension, value: string): ScopeTuple[] {
  const v = normalizeScopeValue(dim, value);
  if (!v) return [];
  return tuples.flatMap((t) => {
    const allowed = t[dim];
    if (allowed != null && !allowed.includes(v)) return [];
    return [{ ...t, [dim]: [v] }];
  });
}

/** Union of one dimension across tuples, for display and coarse request validation only — never as a query filter. `null` = some tuple is unrestricted. */
export function scopeDimensionUnion(tuples: readonly ScopeTuple[], dim: ScopeDimension): string[] | null {
  const out = new Set<string>();
  for (const t of tuples) {
    const allowed = t[dim];
    if (allowed == null) return null;
    for (const v of allowed) out.add(v);
  }
  return [...out];
}

/** Audit-friendly projection (ids only, no PHI). */
export function describeScopeTuples(tuples: readonly ScopeTuple[]): Array<Record<string, unknown>> {
  return tuples.map((t) => ({
    role: t.role,
    product: t.product ?? SCOPE_ANY,
    country: t.country ?? SCOPE_ANY,
    organization: t.organization ?? SCOPE_ANY,
    tenant: t.tenant ?? SCOPE_ANY,
    source: t.source,
  }));
}
