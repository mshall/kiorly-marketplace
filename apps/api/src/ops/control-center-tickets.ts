/**
 * Control Center support ticket isolation helpers (product + country scopes).
 * Authorization is derived from roles / allowedMarketsForRoles — never from client headers alone.
 */
import { allowedMarketsForRoles } from './control-center-p12';

export const TICKET_PRODUCT_SCOPES = ['marketplace', 'business', 'global'] as const;
export type TicketProductScope = (typeof TICKET_PRODUCT_SCOPES)[number];

export type TicketScope = {
  productScopes: TicketProductScope[];
  markets: string[];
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

export function ticketScopeFor(
  roles: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): TicketScope {
  return {
    productScopes: ticketProductScopesForRoles(roles),
    markets: allowedMarketsForRoles(roles, env),
  };
}

/** Prisma `where` fragment for ticket list/count — always applied server-side. */
export function ticketScopeWhere(scope: TicketScope): {
  productScope: { in: TicketProductScope[] };
  market: { in: string[] };
} {
  return {
    productScope: { in: scope.productScopes.length ? scope.productScopes : (['__none__'] as unknown as TicketProductScope[]) },
    market: { in: scope.markets.length ? scope.markets : ['__none__'] },
  };
}

export function assertTicketInScope(
  scope: TicketScope,
  row: { productScope: string; market: string },
): boolean {
  return (
    scope.productScopes.includes(row.productScope as TicketProductScope) &&
    scope.markets.includes(row.market.toUpperCase())
  );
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
  const blob = `${subject}\n${note ?? ''}`;
  if (/\b\d{10,}\b/.test(blob) || /\+20\d{8,}/.test(blob)) {
    warnings.push('Possible phone or long numeric identifier in free text — prefer masked ref fields');
  }
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(blob)) {
    warnings.push('Possible email address in free text — prefer account lookup refs');
  }
  if (/\b(MRN|diagnosis|prescription|lab result|radiology|تشخيص|روشته)\b/i.test(blob)) {
    warnings.push('Possible clinical wording in free text — do not paste clinical content into tickets');
  }
  return warnings;
}

/** True when free text should be refused (same heuristics as warnings). */
export function supportTicketFreeTextBlocked(subject: string, note: string | null): boolean {
  return supportTicketFreeTextWarnings(subject, note).length > 0;
}
