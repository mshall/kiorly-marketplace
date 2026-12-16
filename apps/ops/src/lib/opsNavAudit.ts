/**
 * Workstream E — Ops nav audit for Control Center Final Enterprise.
 * Declarative expectations only (nav filter still uses roleAccess + workspaces).
 * CMS (#273), Commercial Management (#274), Provider 360 (#275) are tip-wired.
 */
import { canOpen } from "./roleAccess";
import { workspaceForOpsPath, type ControlWorkspace } from "./workspaces";

export type OpsNavExpectation = {
  path: string;
  workspace: ControlWorkspace;
  /** i18n nav.* key when the sidebar exposes this path */
  navKey?: string;
  /** Tip-main surface status for Final Enterprise programme */
  status: "wired" | "awaits_pr";
  awaitsPr?: number;
  /** Roles that must be allowed (subset check) */
  allow?: readonly string[];
  /** Roles that must be denied */
  deny?: readonly string[];
};

/** CMS (#273 on tip main) + commercial simulate + provider registry placeholders. */
export const OPS_NAV_AUDIT: readonly OpsNavExpectation[] = [
  {
    path: "/control-center/content/marketplace",
    workspace: "marketplace",
    navKey: "ccContentMx",
    status: "wired",
    allow: ["marketplace_super_admin", "ops_admin", "marketing", "growth_admin", "legal", "super_admin"],
    deny: ["business_super_admin", "kiorly_marketing", "finance"],
  },
  {
    path: "/control-center/content/business",
    workspace: "business",
    navKey: "ccContentBiz",
    status: "wired",
    allow: ["business_super_admin", "kiorly_marketing", "kiorly_legal", "super_admin"],
    deny: ["marketplace_super_admin", "marketing", "ops_admin"],
  },
  {
    path: "/control-center/content",
    workspace: "global",
    navKey: "ccContent",
    status: "wired",
    allow: ["super_admin", "platform_owner", "ops_admin", "marketing", "legal", "growth_admin"],
    deny: ["finance", "support"],
  },
  {
    path: "/control-center/commercial",
    workspace: "global",
    navKey: "ccCommercial",
    status: "wired",
    allow: ["super_admin", "finance", "ops_admin", "marketplace_super_admin", "business_super_admin"],
    deny: ["marketing", "kiorly_marketing", "support"],
  },
  {
    // Workstream C — Business Commercial Management Center (COM-01..15) — #274 MERGED
    path: "/control-center/commercial-management",
    workspace: "business",
    navKey: "ccComMgmt",
    status: "wired",
    allow: [
      "business_super_admin",
      "super_admin",
      "ops_admin",
      "finance",
      "marketing",
      "pricing_publisher",
      "kiorly_admin",
      "kiorly_ops",
      "kiorly_finance",
      "kiorly_marketing",
    ],
    deny: ["marketplace_super_admin", "support", "legal"],
  },
  {
    // PROV-01..15 Provider 360° registry + profile — #275 MERGED
    path: "/control-center/providers",
    workspace: "business",
    navKey: "ccProvider360",
    status: "wired",
    allow: [
      "super_admin",
      "platform_owner",
      "business_super_admin",
      "kiorly_admin",
      "kiorly_ops",
      "kiorly_support",
      "kiorly_sales",
      "kiorly_finance",
      "kiorly_legal",
    ],
    deny: ["marketplace_super_admin", "marketing", "support", "finance"],
  },
  {
    // M-9 wire: unit economics + manual cost lines (flag CONTROL_CENTER_UNIT_ECONOMICS_ENABLED, OFF); finance scope GLOBAL_FINANCIAL_GOVERNANCE
    path: "/control-center/unit-economics",
    workspace: "global",
    navKey: "ccUnitEconomics",
    status: "wired",
    allow: ["platform_owner", "super_admin", "ops_admin", "finance"],
    deny: ["support", "sales", "marketing", "legal", "kiorly_support", "kiorly_sales", "business_super_admin", "marketplace_super_admin", "kiorly_finance"],
  },
  {
    // Legacy Business provider list (tip main) — not Provider 360
    path: "/providers",
    workspace: "business",
    navKey: "providers",
    status: "wired",
    allow: ["ops_admin", "kiorly_ops", "business_super_admin", "super_admin"],
    deny: ["finance", "marketing"],
  },
];

export function assertOpsNavExpectation(row: OpsNavExpectation): string[] {
  const failures: string[] = [];
  if (row.status === "awaits_pr") return failures;
  const ws = workspaceForOpsPath(row.path);
  if (ws !== row.workspace) failures.push(`${row.path}: workspace ${ws ?? "undefined"} !== ${row.workspace}`);
  for (const r of row.allow ?? []) {
    if (!canOpen([r], row.path)) failures.push(`${row.path}: expected allow ${r}`);
  }
  for (const r of row.deny ?? []) {
    if (canOpen([r], row.path)) failures.push(`${row.path}: expected deny ${r}`);
  }
  return failures;
}

export function wiredOpsNavAudit(): readonly OpsNavExpectation[] {
  return OPS_NAV_AUDIT.filter((r) => r.status === "wired");
}

export function awaitingPrOpsNavAudit(): readonly OpsNavExpectation[] {
  return OPS_NAV_AUDIT.filter((r) => r.status === "awaits_pr");
}
