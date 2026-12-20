/**
 * Console roles and what each may open (ADR-062). One table for the navigation, the route gate and the role dashboards. It mirrors what the API enforces; the API
 * stays the authority (a refused route answers 403 FORBIDDEN_ROLE, the console then shows the "no access" page), the table only keeps the UI from offering what a role cannot open.
 * `test/ops-role-matrix.int.spec.ts` in the API proves the Kiorly rows against the real route table. Money pages also need their finance scope (financeScopes.ts).
 */
import { financeAllowsPath } from "./financeScopes";

/** Mirrors apps/api/src/auth/internal-roles.ts (test/internal-roles.int.spec.ts fails on drift). */
export const CONSOLE_ROLES = [
  "platform_owner", "super_admin", "marketplace_super_admin", "business_super_admin",
  "ops_admin", "finance", "support", "growth_admin", "marketing", "sales", "legal", "hr",
  "kiorly_admin", "kiorly_ops", "kiorly_marketing", "kiorly_sales", "kiorly_finance", "kiorly_legal", "kiorly_hr", "kiorly_support",
  "pricing_publisher",
  "identity_provider_steward", "identity_org_steward", "identity_workforce_steward",
  // PASSPORT V2 g7 s23: narrow Passport operations queue seats (no clinical access; the API enforces queue, market, organization and branch)
  "passport_ops_identity", "passport_ops_privacy", "passport_ops_integration",
] as const;
export type ConsoleRole = (typeof CONSOLE_ROLES)[number];
export const KIORLY_ONLY_ROLES: readonly string[] = CONSOLE_ROLES.filter((r) => r.startsWith("kiorly_") || r === "business_super_admin");
/** Wire Brand keys (NX-CC-BRAND-KIORX-ALIAS): `marketplace` = Marketplace host family, `kiorly` = Business. Prefer brandProductLabel for UI. */
export const ROLE_BRAND: Record<string, "marketplace" | "kiorly"> = Object.fromEntries(
  CONSOLE_ROLES.map((r) => [r, r.startsWith("kiorly_") || r === "business_super_admin" ? "kiorly" : "marketplace"]),
);

/** Operator-facing product label for a wire Brand key (Control Center §37). */
export function brandProductLabel(brand: "marketplace" | "kiorly"): "Marketplace" | "Business" {
  return brand === "kiorly" ? "Business" : "Marketplace";
}

/** Accept `marketplace`|`business` query aliases alongside legacy wire keys. */
export function normalizeBrandKey(input: string | null | undefined): "marketplace" | "kiorly" | undefined {
  if (!input) return undefined;
  const s = input.trim().toLowerCase();
  if (s === "marketplace" || s === "marketplace") return "marketplace";
  if (s === "kiorly" || s === "business") return "kiorly";
  return undefined;
}
const ALL_DASH = ["operations", "marketing", "sales", "finance", "legal", "hr", "support", "access-review"];
export const DASHBOARDS_BY_ROLE: Record<string, readonly string[]> = {
  platform_owner: ALL_DASH, super_admin: ALL_DASH, marketplace_super_admin: ALL_DASH, business_super_admin: ALL_DASH,
  ops_admin: ["operations"], finance: ["finance"], support: ["support"], growth_admin: ["marketing"], marketing: ["marketing"], sales: ["sales"], legal: ["legal"], hr: ["hr", "access-review"],
  kiorly_admin: ["operations"], kiorly_ops: ["operations"], kiorly_marketing: ["marketing"], kiorly_sales: ["sales"], kiorly_finance: ["finance"], kiorly_legal: ["legal"], kiorly_hr: ["hr", "access-review"], kiorly_support: ["support"],
  // Pricing publisher lands on marketing (plan editor); publish still API-gated.
  pricing_publisher: ["marketing"],
  // Stewards have no dashboard: home opens the Identity Governance Center.
  identity_provider_steward: [], identity_org_steward: [], identity_workforce_steward: [],
  // PASSPORT V2 g7: queue seats use the operations dashboard, as in internal-roles.ts
  passport_ops_identity: ["operations"], passport_ops_privacy: ["operations"], passport_ops_integration: ["operations"],
};
export const isConsoleRole = (r: string): r is ConsoleRole => (CONSOLE_ROLES as readonly string[]).includes(r);
export const hasConsoleRole = (roles: readonly string[]): boolean => roles.some(isConsoleRole);
/** A sign-in that holds Kiorly roles must hold nothing else (separate accounts); the API refuses a mixed token everywhere. */
export const isKiorlyOnly = (roles: readonly string[]): boolean => roles.some((r) => KIORLY_ONLY_ROLES.includes(r));
export const isMixed = (roles: readonly string[]): boolean => isKiorlyOnly(roles) && roles.some((r) => !KIORLY_ONLY_ROLES.includes(r));

/** Which dashboard a person lands on when they hold several roles: the first in this order (they can switch to the others they hold). */
export const DASHBOARD_PRIORITY: readonly ConsoleRole[] = CONSOLE_ROLES;
export const heldRoles = (roles: readonly string[]): ConsoleRole[] => DASHBOARD_PRIORITY.filter((r) => roles.includes(r));
export const dashboardRole = (roles: readonly string[], wanted?: string | null): ConsoleRole | null => {
  const held = heldRoles(roles);
  return (wanted && (held as string[]).includes(wanted) ? (wanted as ConsoleRole) : held[0]) ?? null;
};

const SUPERS: readonly string[] = ["super_admin", "platform_owner", "marketplace_super_admin", "business_super_admin"];
const OPS: readonly string[] = ["ops_admin", ...SUPERS];
const KIORLY: readonly string[] = ["kiorly_ops", "kiorly_admin", "business_super_admin"]; // ADR-062 operations + Business super
const MONEY: readonly string[] = [...SUPERS, "finance"];
const ALL: readonly string[] = CONSOLE_ROLES;
export const STEWARDS: readonly string[] = ["identity_provider_steward", "identity_org_steward", "identity_workforce_steward"];
export const PAY_CONTROL: readonly string[] = [...SUPERS, "ops_admin", "finance"];

/** Longest matching prefix wins. A path nobody lists is refused for every role (deny by default, like the API). */
const RULES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["/home", ALL],
  // Workspace entry routes of the single admin origin: every console role may ask, OpsLayout then applies canAccessWorkspace (the API still authorizes each call)
  ["/global", ALL], ["/marketplace", ALL], ["/business", ALL],
  ["/executive", ALL],
  ["/queues", ALL],
  ["/control-center/migration", SUPERS],
  ["/control-center/approvals", [...SUPERS, "ops_admin"]],
  ["/control-center/search", [...SUPERS, "support", "kiorly_support"]],
  ["/control-center/permissions", ALL],
  // Help Center: every console role may open it; the API decides which articles each seat may read (help-authz.ts).
  ["/help", ALL],
  ["/control-center/support", [...SUPERS, "support", "ops_admin", "kiorly_support"]],
  // Marketplace patient-account admin only — Business kiorly_support excluded (needs_product_api)
  ["/control-center/patient-accounts", [...SUPERS.filter((r) => r !== "business_super_admin"), "support", "ops_admin"]],
  // OPS-01 Customer Success Center (Business) — mirrors CS_READ_ROLES
  ["/control-center/customer-success", [...SUPERS.filter((r) => r !== "marketplace_super_admin"), "kiorly_admin", "kiorly_ops", "kiorly_support", "kiorly_sales"]],
  ["/control-center/providers", [...SUPERS.filter((r) => r !== "marketplace_super_admin"), "kiorly_admin", "kiorly_ops", "kiorly_support", "kiorly_sales", "kiorly_finance", "kiorly_legal"]],
  ["/control-center/jit", SUPERS],
  ["/control-center/content", [...SUPERS, "ops_admin", "marketing", "kiorly_marketing", "legal", "kiorly_legal", "growth_admin"]],
  ["/control-center/content/marketplace", [...SUPERS.filter((r) => r !== "business_super_admin"), "ops_admin", "marketing", "growth_admin", "legal"]],
  ["/control-center/content/business", [...SUPERS.filter((r) => r !== "marketplace_super_admin"), "kiorly_marketing", "kiorly_legal"]],
  ["/control-center/health", [...SUPERS, "ops_admin"]],
  ["/control-center/compliance", [...SUPERS, "ops_admin", "legal", "hr", "kiorly_legal", "kiorly_hr"]],
  ["/control-center/commercial", [...SUPERS, "finance", "ops_admin"]],
  ["/control-center/commercial-management", [...SUPERS.filter((r) => r !== "marketplace_super_admin"), "ops_admin", "finance", "marketing", "pricing_publisher", "kiorly_admin", "kiorly_ops", "kiorly_finance", "kiorly_marketing"]],
  ["/control-center/renewals", [...SUPERS, "kiorly_admin", "kiorly_ops", "kiorly_support", "kiorly_sales"]],
  ["/control-center/customer-success/adoption", [...SUPERS, "business_super_admin", "kiorly_admin", "kiorly_ops", "kiorly_support", "kiorly_sales"]],
  ["/control-center/audit", [...SUPERS, "ops_admin", "legal", "finance", "support", "kiorly_legal", "kiorly_support"]],
  ["/control-center/reporting", ALL],
  ["/control-center/calendar", CONSOLE_ROLES.filter((r) => !r.startsWith("passport_ops_"))],
  // Unit economics + manual cost lines: mirrors UNIT_ECONOMICS_READ_ROLES. Global workspace and GLOBAL_FINANCIAL_GOVERNANCE, like the Pay rails: product supers are not offered it
  ["/control-center/unit-economics", ["platform_owner", "super_admin", "ops_admin", "finance"]],
  ["/identity-governance", [...SUPERS, ...STEWARDS]],
  // IDP-05: platform break-glass + identity_provider_steward only — product supers intentionally excluded
  ["/control-center/identity-providers", ["platform_owner", "super_admin", "identity_provider_steward"]],
  // internal back office (internal-roles.ts): HR directory and access review per brand, masked support lookup, SEO settings (owned by the SEO settings work)
  ["/staff", [...SUPERS, "hr", "kiorly_hr"]], ["/access-review", [...SUPERS, "hr", "kiorly_hr"]], ["/support-lookup", [...SUPERS, "support", "kiorly_support"]],
  ["/seo", [...SUPERS, "ops_admin", "marketing", "kiorly_marketing"]],
  // patient feedback engine (1.64.0): ops moderate; marketing edits the questions (the page shows marketing the Questions tab only)
  ["/reviews", [...SUPERS, "ops_admin", "marketing", "growth_admin"]],
  // Kiorly-side work: Kiorly ops and super admin and the two Kiorly roles
  ["/providers", [...OPS, ...KIORLY]], ["/leads", [...OPS, ...KIORLY, "sales", "kiorly_sales"]], ["/partner-leads", [...OPS, ...KIORLY, "sales", "kiorly_sales"]], ["/onboarding", [...OPS, ...KIORLY]], ["/partner-onboarding", [...OPS, ...KIORLY]],
  ["/fees", [...OPS, ...KIORLY, "kiorly_finance"]], ["/kiorly-markets", [...OPS, ...KIORLY]],
  // Pricing editor: ops + marketing (API gates propose vs publish; publish needs pricing_publisher or super_admin)
  ["/kiorly-plans", [...OPS, ...KIORLY, "marketing", "kiorly_marketing", "pricing_publisher"]],
  ["/reference-catalogues", [...OPS, ...KIORLY]], ["/lab-facilities", [...OPS, ...KIORLY]],
  ["/commission-policy", [...MONEY, ...KIORLY, "kiorly_finance"]], // the Kiorly roles read the policy and the rates only; maker and checker stay super_admin
  // money
  // Money ledger: finance/super_admin. Marketplace rule drafts: also ops/marketing (API still gates money tabs).
  ["/commissions", [...MONEY, "ops_admin", "marketing", "growth_admin"]], ["/pay-ops", MONEY],
  // Kiorly Pay WS6 Payment Control Center: read for ops and finance (each panel says when the API refuses its call); every change is a super-admin proposal approved by a second super admin
  ["/pay-control", PAY_CONTROL],
  // Surgical revenue assurance: the same staff the API allows (ra.policy STAFF_ROLES)
  ["/revenue-assurance", PAY_CONTROL],
  // E34 Insurance Control Center (programme 2026-12-08): ops + finance read; API still flag-gated
  ["/insurance-control", [...OPS, "finance"]],
  // OB-15 / OB-21 Provider Operations Center, provisioning and enterprise onboarding: Kiorly ops and super admin (the API enforces OpsOnly and SuperAdminOnly)
  ["/provider-ops", OPS],
  // Passport V2 shadow check: super admins only (the API also demands MFA step-up)
  ["/control-center/passport-shadow", SUPERS],
  // Kiorly operations (ops_admin and super_admin only; refused for every other role by the API)
  ["/bookings", OPS], ["/outbox", OPS], ["/finance", OPS], ["/moderation", OPS], ["/onboarding-kpis", OPS], ["/provider-success", OPS], ["/identity", OPS], ["/qualification", [...OPS, "support"]], ["/reliability", OPS], ["/resolution", [...OPS, "support", "finance"]], ["/liquidity", OPS], ["/messaging", OPS], ["/integrations", OPS], ["/orders", OPS], ["/policy", OPS],
  ["/operations", OPS], ["/safety", OPS], ["/held-deposits", OPS], ["/payments-connection", OPS], ["/channels-config", OPS], ["/reconciliation", OPS], ["/home-gate", OPS], ["/availability", OPS], ["/flags", OPS],
  ["/growth-analytics", OPS], ["/acquisition", OPS], ["/rx-relay", OPS], ["/imaging-links", OPS], ["/lab-result-holds", SUPERS], ["/comms", OPS],
  // growth engine: read for ops, finance and growth_admin; the money views of it for finance and supers
  ["/growth", [...SUPERS, "ops_admin", "finance", "growth_admin"]], ["/growth/finance", MONEY], ["/growth/rewards/finance", MONEY],
];

export const rolesAllowedFor = (pathname: string): readonly string[] => {
  let best: readonly string[] = []; let bestLen = -1;
  for (const [prefix, roles] of RULES) if ((pathname === prefix || pathname.startsWith(`${prefix}/`)) && prefix.length > bestLen) { best = roles; bestLen = prefix.length; }
  return best;
};
export const canOpen = (roles: readonly string[], pathname: string): boolean =>
  rolesAllowedFor(pathname).some((r) => roles.includes(r)) && financeAllowsPath(roles, pathname);
