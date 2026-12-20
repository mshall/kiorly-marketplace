import { lazy } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/AuthProvider";
import { PageHeader } from "@/components/PageHeader";
import { DASHBOARDS_BY_ROLE, ROLE_BRAND, STEWARDS, brandProductLabel, dashboardRole, heldRoles, type ConsoleRole } from "@/lib/roleAccess";
import type { Brand } from "@/api/internal";
import { cn } from "@/lib/utils";

const SuperAdminDashboard = lazy(() => import("./dashboards/SuperAdminDashboard"));
const OpsAdminDashboard = lazy(() => import("./dashboards/OpsAdminDashboard"));
const FinanceDashboard = lazy(() => import("./dashboards/FinanceDashboard"));
const GrowthDashboard = lazy(() => import("./dashboards/GrowthDashboard"));
const KiorlyDashboard = lazy(() => import("./dashboards/KiorlyDashboard"));
const InternalDashboard = lazy(() => import("./dashboards/InternalDashboard"));

/** Roles that had a dashboard before the department dashboards (3 Dec 2026): it stays their first tab ("overview"). */
const LEGACY: readonly string[] = [
  "platform_owner", "super_admin", "marketplace_super_admin", "business_super_admin",
  "ops_admin", "finance", "growth_admin", "kiorly_admin", "kiorly_ops",
];
const BOTH_BRANDS: readonly string[] = ["platform_owner", "super_admin"];

/** Home of the console: every role lands on its OWN dashboard (ADR-062). A person who holds several roles sees the first and can switch with ?role=. */
export default function RoleHomePage() {
  const { t } = useTranslation(); const { user } = useAuth(); const [sp] = useSearchParams();
  const roles = user?.roles ?? []; const role = dashboardRole(roles, sp.get("role"));
  if (!role) return <Navigate to="/no-access" replace />;
  const held = heldRoles(roles);
  // Identity stewards have no dashboard of their own: their work is the governance center.
  if (STEWARDS.includes(role)) return <Navigate to="/identity-governance" replace />;
  return (
    <div data-testid="role-home" data-role={role}>
      <PageHeader title={t(`roleHome.titles.${role}`)} hint={t(`roleHome.hints.${role}`)} />
      {held.length > 1 && (
        <nav className="mb-4 flex flex-wrap gap-2" aria-label={t("roleHome.switch")} data-testid="role-switch">
          {held.map((r) => <Link key={r} to={`/home?role=${r}`} aria-current={r === role ? "page" : undefined} className={cn("inline-flex min-h-11 items-center rounded-lg border px-3 text-sm", r === role ? "bg-accent font-semibold" : "hover:bg-accent")}>{t(`roleHome.roles.${r}`)}</Link>)}
        </nav>
      )}
      <DepartmentTabs role={role} />
    </div>
  );
}
/** Every role lands on its own dashboard; a role with several (HR: directory and access review; super admin: every department of both brands) switches with ?dash=&brand=. */
function DepartmentTabs({ role }: { role: ConsoleRole }) {
  const { t } = useTranslation(); const [sp] = useSearchParams();
  const brands: Brand[] = BOTH_BRANDS.includes(role) ? ["marketplace", "kiorly"] : [ROLE_BRAND[role] as Brand];
  const tabs = [...(LEGACY.includes(role) ? [{ id: "overview", key: "overview", brand: brands[0] }] : []), ...brands.flatMap((b) => (DASHBOARDS_BY_ROLE[role] ?? []).map((k) => ({ id: `${b}:${k}`, key: k, brand: b })))];
  const want = sp.get("dash") && sp.get("brand") ? `${sp.get("brand")}:${sp.get("dash")}` : null;
  const cur = tabs.find((x) => x.id === want) ?? tabs[0];
  const showBrandChip = BOTH_BRANDS.includes(role) || role === "marketplace_super_admin" || role === "business_super_admin";
  return (
    <>
      {tabs.length > 1 && (
        <nav className="mb-4 flex gap-2 overflow-x-auto pb-1" aria-label={t("internal.tabsLabel")} data-testid="dash-tabs">
          {tabs.map((x) => (
            <Link key={x.id} to={x.id === "overview" ? `/home?role=${role}` : `/home?role=${role}&dash=${x.key}&brand=${x.brand}`} aria-current={x.id === cur.id ? "page" : undefined} data-testid={`dash-tab-${x.id}`}
              className={cn("inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm", x.id === cur.id ? "border-primary bg-primary/10 font-semibold text-primary" : "hover:bg-accent")}>
              {x.id === "overview" ? t("internal.overview") : t(`internal.dashboards.${x.key}`)}{showBrandChip && x.id !== "overview" && <span className="rounded bg-muted px-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">{brandProductLabel(x.brand)}</span>}
            </Link>
          ))}
        </nav>
      )}
      {cur.id === "overview" ? <Dashboard role={role} /> : <InternalDashboard key={cur.id} dashKey={cur.key} brand={cur.brand} />}
    </>
  );
}

function Dashboard({ role }: { role: ConsoleRole }) {
  switch (role) {
    case "platform_owner":
    case "super_admin":
    case "marketplace_super_admin":
      return <SuperAdminDashboard />;
    case "business_super_admin":
      return <KiorlyDashboard admin />;
    case "ops_admin": return <OpsAdminDashboard />;
    case "finance": return <FinanceDashboard />;
    case "growth_admin": return <GrowthDashboard />;
    case "kiorly_admin": return <KiorlyDashboard admin />;
    case "kiorly_ops": return <KiorlyDashboard admin={false} />;
    default: return null; // department roles have no legacy overview (DepartmentTabs renders their dashboards)
  }
}
