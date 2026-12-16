/**
 * Financial permission scopes: mirrors apps/api/src/auth/finance-scopes.ts (the API unit test finance-scopes.unit.spec.ts fails on drift).
 * The API stays the authority (403 FORBIDDEN_FINANCE_SCOPE); this table only keeps the console from offering a money page whose scope the role does not hold.
 */
export const FINANCE_SCOPES = ["MARKETPLACE_FINANCE", "BUSINESS_FINANCE", "GLOBAL_FINANCIAL_GOVERNANCE"] as const;
export type FinanceScope = (typeof FINANCE_SCOPES)[number];
export type FinanceAccess = "read" | "write";
export type FinanceGrant = Partial<Record<FinanceScope, FinanceAccess>>;

const ALL_WRITE: FinanceGrant = { MARKETPLACE_FINANCE: "write", BUSINESS_FINANCE: "write", GLOBAL_FINANCIAL_GOVERNANCE: "write" };
export const ROLE_FINANCE_GRANTS: Readonly<Record<string, FinanceGrant>> = {
  platform_owner: ALL_WRITE,
  super_admin: ALL_WRITE,
  ops_admin: ALL_WRITE,
  finance: { GLOBAL_FINANCIAL_GOVERNANCE: "write", MARKETPLACE_FINANCE: "write" },
  marketplace_super_admin: { MARKETPLACE_FINANCE: "write", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  business_super_admin: { BUSINESS_FINANCE: "write", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  kiorly_finance: { BUSINESS_FINANCE: "write", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  kiorly_ops: { BUSINESS_FINANCE: "read", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  kiorly_admin: { BUSINESS_FINANCE: "read", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  marketing: { MARKETPLACE_FINANCE: "write", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  growth_admin: { MARKETPLACE_FINANCE: "write", GLOBAL_FINANCIAL_GOVERNANCE: "read" },
  sales: { GLOBAL_FINANCIAL_GOVERNANCE: "read" },
};

/**
 * Console money pages → the finance scope (and access) the page needs. Longest prefix wins.
 * Pay rails desks need governance WRITE: their APIs are Global-only, so product supers (governance read) are not offered them; they read policy and rates instead.
 */
export const OPS_PATH_FINANCE_SCOPE: ReadonlyArray<readonly [string, FinanceScope, FinanceAccess]> = [
  ["/pay-ops", "GLOBAL_FINANCIAL_GOVERNANCE", "write"], ["/pay-control", "GLOBAL_FINANCIAL_GOVERNANCE", "write"], ["/payments-connection", "GLOBAL_FINANCIAL_GOVERNANCE", "write"],
  ["/reconciliation", "GLOBAL_FINANCIAL_GOVERNANCE", "write"], ["/finance", "GLOBAL_FINANCIAL_GOVERNANCE", "write"], ["/held-deposits", "GLOBAL_FINANCIAL_GOVERNANCE", "write"],
  ["/commissions", "GLOBAL_FINANCIAL_GOVERNANCE", "read"], ["/commission-policy", "GLOBAL_FINANCIAL_GOVERNANCE", "read"],
  ["/revenue-assurance", "MARKETPLACE_FINANCE", "read"], ["/growth/finance", "MARKETPLACE_FINANCE", "read"], ["/growth/rewards/finance", "MARKETPLACE_FINANCE", "read"],
  ["/fees", "BUSINESS_FINANCE", "read"],
  ["/control-center/unit-economics", "GLOBAL_FINANCIAL_GOVERNANCE", "read"],
];

const isBusinessFamily = (r: string): boolean => r === "business_super_admin" || r.startsWith("kiorly_");
const rank = (a: FinanceAccess | undefined): number => (a === "write" ? 2 : a === "read" ? 1 : 0);

export function financeGrantOf(roles: readonly string[]): FinanceGrant {
  const business = roles.some(isBusinessFamily);
  const out: FinanceGrant = {};
  for (const r of roles) {
    let g = ROLE_FINANCE_GRANTS[r];
    if (!g) continue;
    if (r === "finance" && business) g = { GLOBAL_FINANCIAL_GOVERNANCE: g.GLOBAL_FINANCIAL_GOVERNANCE };
    for (const s of FINANCE_SCOPES) if (rank(g[s]) > rank(out[s])) out[s] = g[s];
  }
  return out;
}

export const financeNeedForOpsPath = (pathname: string): { scope: FinanceScope; access: FinanceAccess } | undefined => {
  let best: { scope: FinanceScope; access: FinanceAccess } | undefined; let bestLen = -1;
  for (const [prefix, scope, access] of OPS_PATH_FINANCE_SCOPE) if ((pathname === prefix || pathname.startsWith(`${prefix}/`)) && prefix.length > bestLen) { best = { scope, access }; bestLen = prefix.length; }
  return best;
};

/** A money page opens only when the token holds its finance scope at the page's access level; every other page is not decided here. */
export const financeAllowsPath = (roles: readonly string[], pathname: string): boolean => {
  const need = financeNeedForOpsPath(pathname);
  return !need || rank(financeGrantOf(roles)[need.scope]) >= rank(need.access);
};
