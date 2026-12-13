/**
 * Control Center support ticket isolation helpers (product + country + optional org/tenant scopes).
 * Authorization prefers `assignments` / allowedMarketsForAssignments when present;
 * otherwise falls back to flat roles / allowedMarketsForRoles — never from client headers alone.
 *
 * R-10 ownership: prefer `AuthUser.roleAssignments` / `assignments` (from Passport via the guard).
 * When org/tenant lists are empty, treat as unrestricted (synthesized seats). Kept Nest-free so unit tests stay pure.
 */
import type { AuthRoleAssignment, AuthUser } from '../common/auth';
import { allowedMarketsForAssignments, isAssignmentEffective, type RoleAssignment } from '../auth/assignments-public';
import { allowedMarketsForRoles, deploymentSupportedMarkets } from './control-center-p12';

export const TICKET_PRODUCT_SCOPES = ['marketplace', 'business', 'global'] as const;
export type TicketProductScope = (typeof TICKET_PRODUCT_SCOPES)[number];

export type TicketScope = {
  productScopes: TicketProductScope[];
  markets: string[];
  /**
   * R-10: when non-empty, the seat is organization-restricted (list/assert filter).
   * Empty / omitted ⇒ unrestricted (legacy flat roles and assignments without org lists).
   */
  organizationIds?: string[];
  /**
   * R-10: when non-empty, the seat is tenant-restricted.
   * Empty / omitted ⇒ unrestricted.
   */
  tenantIds?: string[];
};

/**
 * Product scopes a principal may list/mutate on support tickets.
 * - platform_owner / legacy super_admin → all three
 * - marketplace family → marketplace
 * - business family → business
 * - global finance/legal/hr → global (governance tickets only)
 */
export function ticketProductScopesForRoles(roles: readonly string[]): TicketProductScope[] {
  const out = new Set<TicketProductScope>();
  if (roles.some((r) => r === 'platform_owner' || r === 'super_admin')) {
    return ['marketplace', 'business', 'global'];
  }
  if (
    roles.some(
      (r) =>
        r === 'marketplace_super_admin' ||
        r === 'ops_admin' ||
        r === 'support' ||
        r === 'growth_admin' ||
        r === 'marketing' ||
        r === 'sales',
    )
  ) {
    out.add('marketplace');
  }
  if (roles.some((r) => r === 'business_super_admin' || r.startsWith('kiorly_'))) {
    out.add('business');
  }
  if (roles.some((r) => r === 'finance' || r === 'legal' || r === 'hr')) {
    out.add('global');
  }
  // No ticket-bearing role → no scope (fail closed; never default to a product).
  return [...out];
}

type TicketScopePrincipalObject = {
  roles: readonly string[];
  roleAssignments?: readonly AuthRoleAssignment[] | null;
  assignments?: readonly AuthRoleAssignment[] | null;
};

type TicketScopePrincipal =
  | readonly string[]
  | TicketScopePrincipalObject
  | Pick<AuthUser, 'roles' | 'roleAssignments' | 'assignments'>;

function isPrincipalObject(principal: TicketScopePrincipal): principal is TicketScopePrincipalObject {
  return typeof principal === 'object' && principal !== null && !Array.isArray(principal) && 'roles' in principal;
}

function rolesOf(principal: TicketScopePrincipal): readonly string[] {
  return isPrincipalObject(principal) ? principal.roles : principal;
}

/**
 * Structured assignments for ownership / markets, or empty (legacy flat fallback).
 */
function assignmentsOf(principal: TicketScopePrincipal): readonly AuthRoleAssignment[] {
  if (!isPrincipalObject(principal)) return [];
  if (principal.assignments?.length) return principal.assignments;
  return principal.roleAssignments?.length ? principal.roleAssignments : [];
}

/**
 * Collect org/tenant ownership from structured assignments.
 * - Only effective assignments count: ACTIVE and inside [effectiveFrom, effectiveUntil]. Expired, not-yet-effective
 *   or non-ACTIVE seats never widen (or narrow) ownership.
 * - Any effective assignment without an org (or with `*`) ⇒ org unrestricted (empty list).
 * - Same for tenants.
 * Empty input (legacy flat roles / resolveRoleAssignments fallback) ⇒ unrestricted.
 */
export function ownershipIdsFromAssignments(
  assignments: readonly AuthRoleAssignment[],
  now: Date = new Date(),
): {
  organizationIds: string[];
  tenantIds: string[];
} {
  if (!assignments.length) {
    return { organizationIds: [], tenantIds: [] };
  }
  let orgUnrestricted = false;
  let tenantUnrestricted = false;
  const orgs = new Set<string>();
  const tenants = new Set<string>();
  for (const a of assignments) {
    if (!isAssignmentEffective(a, now)) continue;
    if (!a.organizations?.length || a.organizations.some((x) => x === '*')) {
      orgUnrestricted = true;
    } else {
      for (const o of a.organizations) {
        const id = String(o).trim();
        if (id) orgs.add(id);
      }
    }
    if (!a.tenants?.length || a.tenants.some((x) => x === '*')) {
      tenantUnrestricted = true;
    } else {
      for (const t of a.tenants) {
        const id = String(t).trim();
        if (id) tenants.add(id);
      }
    }
  }
  return {
    organizationIds: orgUnrestricted ? [] : [...orgs],
    tenantIds: tenantUnrestricted ? [] : [...tenants],
  };
}

/**
 * Build ticket scope from flat roles (legacy) or AuthUser with optional structured assignments.
 * `ticketScopeFor(roles)` and `ticketScopeFor(authUser)` are both supported.
 */
export function ticketScopeFor(
  principal: TicketScopePrincipal,
  env: NodeJS.ProcessEnv = process.env,
  assignments?: readonly RoleAssignment[] | null,
): TicketScope {
  const roles = rolesOf(principal);
  const seatAssignments = assignments?.length ? assignments : assignmentsOf(principal);
  const now = new Date();
  // Seats that are all expired / not yet effective / non-ACTIVE grant no ticket access at all;
  // falling through to the empty-ownership branch would read as "unrestricted".
  const noEffectiveSeat = seatAssignments.length > 0 && !seatAssignments.some((a) => isAssignmentEffective(a, now));
  const ownership = ownershipIdsFromAssignments(seatAssignments, now);
  const markets = seatAssignments.length
    ? allowedMarketsForAssignments(seatAssignments, { deploymentMarkets: deploymentSupportedMarkets(env) })
    : allowedMarketsForRoles(roles, env);
  return {
    productScopes: noEffectiveSeat ? [] : ticketProductScopesForRoles(roles),
    markets,
    ...(ownership.organizationIds.length ? { organizationIds: ownership.organizationIds } : {}),
    ...(ownership.tenantIds.length ? { tenantIds: ownership.tenantIds } : {}),
  };
}

/** Prisma `where` fragment for ticket list/count — always applied server-side. */
export function ticketScopeWhere(scope: TicketScope): Record<string, unknown> {
  const where: Record<string, unknown> = {
    productScope: { in: scope.productScopes.length ? scope.productScopes : (['__none__'] as unknown as TicketProductScope[]) },
    market: { in: scope.markets.length ? scope.markets : ['__none__'] },
  };
  if (scope.organizationIds?.length) {
    where.organizationId = { in: scope.organizationIds };
  }
  if (scope.tenantIds?.length) {
    where.tenantId = { in: scope.tenantIds };
  }
  return where;
}

export function assertTicketInScope(
  scope: TicketScope,
  row: { productScope: string; market: string; organizationId?: string | null; tenantId?: string | null },
): boolean {
  if (
    !scope.productScopes.includes(row.productScope as TicketProductScope) ||
    !scope.markets.includes(row.market.toUpperCase())
  ) {
    return false;
  }
  if (scope.organizationIds?.length) {
    if (!row.organizationId || !scope.organizationIds.includes(row.organizationId)) return false;
  }
  if (scope.tenantIds?.length) {
    if (!row.tenantId || !scope.tenantIds.includes(row.tenantId)) return false;
  }
  return true;
}

export function parseTicketProductScope(
  raw: unknown,
  allowed: readonly TicketProductScope[],
): TicketProductScope | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase() as TicketProductScope;
  if (!(TICKET_PRODUCT_SCOPES as readonly string[]).includes(v)) return null;
  if (!allowed.includes(v)) return null;
  return v;
}

/**
 * Heuristic free-text findings — not PHI detection.
 * Prefer structured ref / organizationId fields over free text.
 * Create/patch refuse when any finding is present (R-11 hard-block).
 */
export function supportTicketFreeTextWarnings(subject: string, note: string | null): string[] {
  const warnings: string[] = [];
  const blob = normalizeFreeText(`${subject}\n${note ?? ''}`);
  if (/\b\d{10,}\b/.test(blob) || /\+20\d{8,}/.test(blob) || GROUPED_PHONE.test(blob)) {
    warnings.push('Possible phone or long numeric identifier in free text — prefer masked ref fields');
  }
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(blob)) {
    warnings.push('Possible email address in free text — prefer account lookup refs');
  }
  if (CLINICAL_EN.test(blob) || CLINICAL_AR.test(blob)) {
    warnings.push('Possible clinical wording in free text — do not paste clinical content into tickets');
  }
  return warnings;
}

/**
 * Phone written in groups (`010 1234 5678`, `010-1234-5678`, `+20 101 234 5678`, `(010) 1234.5678`): a `+` or leading `0`, then at
 * least 10 digits in total with single separators. Requiring `+`/`0` keeps grouped dates and amounts (`2026-12-13 10:30`) out.
 */
const GROUPED_PHONE = /(?<![\w+])(?:\+[ (]?\d(?:[ .\-()]{0,2}\d){9,}|\(?0\d(?:[ .\-()]{0,2}\d){8,})(?!\w)/;

/** ASCII word boundaries are fine for the English terms. */
const CLINICAL_EN = /\b(MRN|diagnosis|prescription|lab result|radiology)\b/i;

/**
 * Arabic terms are matched as substrings: `\b` is ASCII-only (never fires between Arabic letters) and Arabic attaches clitics
 * (ال / و / ب / لل…) to the word, so a boundary-anchored match would miss `التشخيص` or `بالروشتة`.
 */
const CLINICAL_AR = /(تشخيص|روشت[هة]|وصف[هة] طبي[هة]|نتيج[هة] (?:ال)?تحليل|نتائج (?:ال)?تحاليل|[اأإ]شع[هة])/;

/**
 * Arabic-Indic (U+0660–0669) and Extended Arabic-Indic (U+06F0–06F9) digits → ASCII, and tatweel / harakat stripped,
 * so `٠١٠١٢٣٤٥٦٧٨` or `تـشـخـيـص` cannot slip past the ASCII patterns.
 */
function normalizeFreeText(s: string): string {
  return s
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0640\u064B-\u065F\u0670]/g, '');
}

/** True when free text should be refused (same heuristics as warnings). */
export function supportTicketFreeTextBlocked(subject: string, note: string | null): boolean {
  return supportTicketFreeTextWarnings(subject, note).length > 0;
}
