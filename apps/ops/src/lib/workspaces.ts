/**
 * Kiorly Control Center workspaces (mirrors apps/api/src/auth/control-center-workspaces.ts + productScope helpers).
 * Navigation filter only — the API remains the authority.
 */
export type ControlWorkspace = "global" | "marketplace" | "business";
export const CONTROL_WORKSPACES = ["global", "marketplace", "business"] as const;

const PLATFORM_OWNER = ["platform_owner", "super_admin"] as const;

export const ROLE_PRODUCT_SCOPE: Record<string, ControlWorkspace> = {
  platform_owner: "global",
  super_admin: "global",
  marketplace_super_admin: "marketplace",
  business_super_admin: "business",
  ops_admin: "marketplace",
  finance: "global",
  support: "marketplace",
  growth_admin: "marketplace",
  marketing: "marketplace",
  pricing_publisher: "business",
  sales: "marketplace",
  legal: "global",
  hr: "global",
  identity_provider_steward: "global",
  identity_org_steward: "global",
  identity_workforce_steward: "global",
  kiorly_admin: "business",
  kiorly_ops: "business",
  kiorly_marketing: "business",
  kiorly_sales: "business",
  kiorly_finance: "business",
  kiorly_legal: "business",
  kiorly_hr: "business",
  kiorly_support: "business",
};

/** Path prefix → workspace (keep in sync with API OPS_PATH_WORKSPACE). */
export const OPS_PATH_WORKSPACE: ReadonlyArray<readonly [string, ControlWorkspace]> = [
  // /control-center/calendar untagged — SHARED; assignment ABAC; product seats open it from their workspace (mirror API)
  ["/pay-control", "global"], ["/integrations", "global"], ["/identity-governance", "global"], ["/identity", "global"],
  ["/comms", "global"], ["/staff", "global"], ["/access-review", "global"], ["/insurance-control", "global"], ["/channels-config", "global"],
  ["/operations", "global"], ["/automation", "global"], ["/outbox", "global"], ["/seo", "global"], ["/finance", "global"],
  ["/commissions", "global"], ["/commission-policy", "global"], ["/pay-ops", "global"], ["/payments-connection", "global"],
  ["/reconciliation", "global"], ["/revenue-assurance", "global"], ["/support-lookup", "global"], ["/home", "global"],
  ["/executive", "global"], ["/queues", "global"], ["/control-center/migration", "global"],
  ["/control-center/approvals", "global"], ["/control-center/search", "global"], ["/control-center/permissions", "global"],
  ["/control-center/support", "global"], ["/control-center/patient-accounts", "marketplace"], ["/control-center/customer-success", "business"], ["/control-center/renewals", "business"], ["/control-center/customer-success/adoption", "business"], ["/control-center/providers", "business"],
  // R10-17/19/20 + R11-05 — keep in sync with API OPS_PATH_WORKSPACE (API-first; SPA pages may follow)
  ["/control-center/provider-acquisition", "business"], ["/control-center/activity-policies", "business"], ["/control-center/provider-followups", "business"],
  ["/control-center/jit", "global"], ["/control-center/content/marketplace", "marketplace"], ["/control-center/content/business", "business"], ["/control-center/content", "global"], ["/control-center/health", "global"],
  ["/control-center/compliance", "global"], ["/control-center/commercial", "global"],
  ["/control-center/commercial-management", "business"],
  ["/control-center/audit", "global"], ["/control-center/identity-providers", "global"],
  ["/control-center/reporting", "global"],
  ["/control-center/unit-economics", "global"],
  ["/control-center/passport-shadow", "global"],
  ["/bookings", "marketplace"], ["/moderation", "marketplace"], ["/reviews", "marketplace"], ["/liquidity", "marketplace"],
  ["/safety", "marketplace"], ["/held-deposits", "marketplace"], ["/home-gate", "marketplace"], ["/availability", "marketplace"],
  ["/acquisition", "marketplace"], ["/growth", "marketplace"], ["/growth-analytics", "marketplace"], ["/resolution", "marketplace"],
  ["/reliability", "marketplace"], ["/qualification", "marketplace"], ["/policy", "marketplace"],
  ["/providers", "business"], ["/orders", "business"], ["/onboarding", "business"], ["/partner-onboarding", "business"],
  ["/partner-leads", "business"], ["/leads", "business"], ["/kiorly-markets", "business"], ["/kiorly-plans", "business"],
  ["/reference-catalogues", "business"], ["/lab-facilities", "business"], ["/provider-ops", "business"], ["/provider-success", "business"],
  ["/onboarding-kpis", "business"], ["/fees", "business"], ["/rx-relay", "business"], ["/imaging-links", "business"],
  ["/lab-result-holds", "business"], ["/messaging", "business"],
  // Stable workspace entry routes on the single admin origin (D-admin-single-origin): the path selects the view, never the authority.
  ["/global", "global"], ["/marketplace", "marketplace"], ["/business", "business"],
];

export function workspaceForOpsPath(pathname: string): ControlWorkspace | undefined {
  const p = pathname.startsWith("/") ? pathname : `/${pathname}`;
  let best: ControlWorkspace | undefined;
  let bestLen = -1;
  for (const [prefix, ws] of OPS_PATH_WORKSPACE) {
    if ((p === prefix || p.startsWith(`${prefix}/`)) && prefix.length > bestLen) {
      best = ws;
      bestLen = prefix.length;
    }
  }
  return best;
}

export function scopesOf(roles: readonly string[]): ControlWorkspace[] {
  const s = new Set<ControlWorkspace>();
  for (const r of roles) {
    const sc = ROLE_PRODUCT_SCOPE[r];
    if (sc) s.add(sc);
  }
  return [...s];
}

/**
 * Matches API `canAccessWorkspace`: product supers are hard-isolated; legacy broad ops roles
 * (ops_admin, finance, support, growth_admin) may enter every workspace during migration so OpsOnly
 * routes (onboarding, reconciliation, pharmacy, …) stay reachable. Nav still uses canOpen.
 */
export function canAccessWorkspace(roles: readonly string[], workspace: ControlWorkspace): boolean {
  if (roles.some((r) => (PLATFORM_OWNER as readonly string[]).includes(r))) return true;
  if (roles.some((r) => r === "ops_admin" || r === "finance" || r === "support" || r === "growth_admin")) return true;
  return scopesOf(roles).includes(workspace);
}

export function defaultWorkspace(roles: readonly string[], hostEdition: "marketplace" | "kiorly"): ControlWorkspace {
  if (hostEdition === "kiorly" && canAccessWorkspace(roles, "business")) return "business";
  if (canAccessWorkspace(roles, "marketplace")) return "marketplace";
  if (canAccessWorkspace(roles, "global")) return "global";
  if (canAccessWorkspace(roles, "business")) return "business";
  return "global";
}

const STORAGE_KEY = "kiorly.controlCenter.workspace";

export function readStoredWorkspace(): ControlWorkspace | null {
  try {
    const v = sessionStorage.getItem(STORAGE_KEY);
    if (v === "global" || v === "marketplace" || v === "business") return v;
  } catch { /* ignore */ }
  return null;
}

export function storeWorkspace(ws: ControlWorkspace): void {
  try { sessionStorage.setItem(STORAGE_KEY, ws); } catch { /* ignore */ }
}

/**
 * Stable entry routes of the single admin origin (D-admin-single-origin). The path only selects which workspace opens;
 * canAccessWorkspace (UI) and the API guard (authority) decide whether the person may see it.
 */
export const WORKSPACE_ENTRY_PATH: Readonly<Record<ControlWorkspace, string>> = { global: "/global", marketplace: "/marketplace", business: "/business" };

/** The workspace an entry path names, or undefined. Exact match only (a trailing slash is tolerated); a deeper path is a normal console route. */
export function workspaceFromEntryPath(pathname: string): ControlWorkspace | undefined {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return CONTROL_WORKSPACES.find((w) => WORKSPACE_ENTRY_PATH[w] === p);
}

/**
 * Where a signed-in person lands from "/" (no host input: one origin serves every role).
 * platform_owner (and the legacy super_admin) -> Global, marketplace_super_admin -> Marketplace, business_super_admin -> Business;
 * other roles keep the existing workspace order (Marketplace, Global, Business) limited to what they may open.
 * A role that opens nothing returns undefined so the caller shows the access-denied page instead of redirecting (no loop).
 */
export function entryWorkspaceForRoles(roles: readonly string[]): ControlWorkspace | undefined {
  if (roles.some((r) => (PLATFORM_OWNER as readonly string[]).includes(r))) return "global";
  if (roles.includes("marketplace_super_admin")) return "marketplace";
  if (roles.includes("business_super_admin")) return "business";
  const options = CONTROL_WORKSPACES.filter((w) => canAccessWorkspace(roles, w));
  if (options.length === 0) return undefined;
  return options.includes("marketplace") ? "marketplace" : options.includes("global") ? "global" : options[0];
}

export const entryPathForRoles = (roles: readonly string[]): string => {
  const w = entryWorkspaceForRoles(roles);
  return w ? WORKSPACE_ENTRY_PATH[w] : "/no-access";
};
