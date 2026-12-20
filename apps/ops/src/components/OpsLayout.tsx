import { useEffect, useMemo, useState } from "react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { BookOpen, HeartPulse, BookMarked, CreditCard, Users, ClipboardCheck, SearchCheck, FlaskConical, LayoutDashboard, Globe2, Tags, Activity, BarChart3, Banknote, CalendarRange, Crosshair, HandCoins, House, Siren, Building2, Flag, DatabaseZap, Handshake, UserPlus, Inbox, LogOut, MessagesSquare, Moon, Plug, PackageCheck, Receipt, Route, ScrollText, Send, Settings2, Scale, ShieldCheck, Sun, Waves, Star, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/auth/AuthProvider";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";
import { useLeadsUnread } from "@/api/partnerLeads";
import { useLabHoldCount } from "@/api/labHolds";
import { useSiteLeadSummary } from "@/api/siteLeads";
import { GrowthNav } from "@/components/growth/GrowthNav";
import { HeldCopyNotice, LanguageSwitcher } from "@/components/LanguageSwitcher";
import { KiorlyLogo, KiorlyMark } from "@/components/KiorlyLogo";
import { KIORLY_ROUTES, OPS_EDITION, isKiorly } from "@/lib/edition";
import { canOpen } from "@/lib/roleAccess";
import { CommandPalette, RailToggle, useDensity, useRail, type Command } from "@/brand/cards/ShellKit";
import { HelpLink } from "@/help/HelpLink";
import { GROWTH_SECTIONS } from "@/components/growth/sections";
import NoAccessPage from "@/pages/NoAccessPage";
import { canAccessWorkspace, defaultWorkspace, entryWorkspaceForRoles, readStoredWorkspace, storeWorkspace, workspaceForOpsPath, type ControlWorkspace } from "@/lib/workspaces";
import { isControlCenterShellPath } from "@/lib/control-center-shell-paths";
import { readFavorites, toggleFavorite } from "@/lib/favorites";
import { useQuery } from "@tanstack/react-query";
import { rawApi } from "@/api/client";

function environmentLabel(hostname: string): string {
  const h = hostname.toLowerCase();
  if (h.includes(".test.") || h.startsWith("localhost") || h === "127.0.0.1") return "test";
  if (h.includes(".pilot.")) return "pilot";
  if (h.includes(".staging.") || h.includes(".dev.")) return "nonprod";
  return "prod";
}

/** Unread count on the Partner leads entry (new leads this person has not opened yet). */
function LeadsBadge({ className }: { className?: string }) {
  const { t } = useTranslation(); const n = useLeadsUnread().data?.count ?? 0;
  if (n < 1) return null;
  return <span className={cn("kx-label-num ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold leading-5 text-primary-foreground", className)} data-testid="nav-leads-badge" role="status" aria-label={t("leads.alerts.unread", { count: n })}>{n > 99 ? "99+" : n}</span>;
}

/** G-P1-07 ops alert: lab results held for a decision (Control Center supers; the API refuses the count to anyone else). */
function LabHoldsBadge() {
  const { user } = useAuth();
  const privileged = !!user?.roles.some((r) => ["super_admin", "platform_owner", "marketplace_super_admin", "business_super_admin"].includes(r));
  const n = useLabHoldCount(privileged).data?.held ?? 0;
  if (n < 1) return null;
  return <span className="kx-label-num ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-bold leading-5 text-destructive-foreground" data-testid="nav-lab-holds-badge">{n}</span>;
}

/** New (not yet contacted) join requests from the Kiorly site. */
function SiteLeadsBadge() {
  const { t } = useTranslation(); const sum = useSiteLeadSummary().data; const n = sum?.byStatus?.NEW ?? 0; const due = (sum?.reminders?.remind ?? 0) + (sum?.reminders?.escalated ?? 0);
  if (n < 1 && due < 1) return null;
  return (
    <span className="ms-auto inline-flex items-center gap-1">
      {n > 0 ? <span className="kx-label-num inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold leading-5 text-primary-foreground" data-testid="site-leads-badge" aria-label={t("siteLeads.newBadge", { count: n })}>{n > 99 ? "99+" : n}</span> : null}
      {due > 0 ? <span className="kx-label-num inline-flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-bold leading-5 text-destructive-foreground" data-testid="site-leads-due-badge" aria-label={t("siteLeads.dueBadge", { count: due })}>{due > 99 ? "99+" : due}</span> : null}
    </span>
  );
}

/** Pending maker-checker counts from the unified approvals inbox. */
function ApprovalsBadge() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const enabled = !!user?.roles.some((r) => ["super_admin", "platform_owner", "marketplace_super_admin", "business_super_admin", "ops_admin"].includes(r));
  const q = useQuery({
    queryKey: ["control-center-approvals-inbox-badge"],
    queryFn: () => rawApi<{ totalPending: number }>("GET", "/admin/internal/control-center/approvals-inbox"),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });
  const n = q.data?.totalPending ?? 0;
  if (n < 1) return null;
  return <span className="kx-label-num ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold leading-5 text-white" data-testid="nav-approvals-badge" role="status" aria-label={t("controlCenter.approvals.badge", { count: n })}>{n > 99 ? "99+" : n}</span>;
}

function SideLink({ to, Icon, k, t, collapsed }: { to: string; Icon: typeof LayoutDashboard; k: string; t: (key: string) => string; collapsed: boolean }) {
  return (
    <NavLink to={to} title={collapsed ? t(`nav.${k}`) : undefined} className={({ isActive }) => cn("flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors duration-150 hover:bg-accent", isActive && "bg-accent text-accent-foreground ring-1 ring-pulse/40")}>
      <Icon className="h-4 w-4" aria-hidden="true" /><span data-kx-hide>{t(`nav.${k}`)}</span>{k === "partnerLeads" || k === "siteLeads" || k === "labHolds" || k === "ccApprovals" ? <span data-kx-count className="ms-auto inline-flex">{k === "partnerLeads" ? <LeadsBadge /> : k === "siteLeads" ? <SiteLeadsBadge /> : k === "ccApprovals" ? <ApprovalsBadge /> : <LabHoldsBadge />}</span> : null}
    </NavLink>
  );
}

const NAV = [
  { to: "/executive", icon: LayoutDashboard, key: "executive" },
  { to: "/queues", icon: Inbox, key: "queues" },
  { to: "/control-center/approvals", icon: Inbox, key: "ccApprovals" },
  { to: "/control-center/search", icon: SearchCheck, key: "ccSearch" },
  { to: "/control-center/permissions", icon: ShieldCheck, key: "ccPermissions" },
  { to: "/control-center/support", icon: SearchCheck, key: "ccSupport" },
  { to: "/control-center/patient-accounts", icon: Users, key: "ccPatientAccounts" },
  { to: "/control-center/customer-success", icon: Handshake, key: "ccCustomerSuccess" },
  { to: "/control-center/providers", icon: Building2, key: "ccProvider360" },
  { to: "/control-center/jit", icon: ShieldCheck, key: "ccJit" },
  { to: "/control-center/content/marketplace", icon: Globe2, key: "ccContentMx" },
  { to: "/control-center/content/business", icon: Globe2, key: "ccContentBiz" },
  { to: "/control-center/content", icon: Globe2, key: "ccContent" },
  { to: "/control-center/health", icon: HeartPulse, key: "ccHealth" },
  { to: "/control-center/compliance", icon: ScrollText, key: "ccCompliance" },
  { to: "/control-center/commercial", icon: Banknote, key: "ccCommercial" },
  { to: "/control-center/commercial-management", icon: Tags, key: "ccComMgmt" },
  { to: "/control-center/renewals", icon: CalendarRange, key: "ccRenewals" },
  { to: "/control-center/customer-success/adoption", icon: BarChart3, key: "ccProductAdoption" },
  { to: "/control-center/audit", icon: ClipboardCheck, key: "ccAudit" },
  { to: "/control-center/reporting", icon: LayoutDashboard, key: "ccReporting" },
  { to: "/control-center/calendar", icon: CalendarRange, key: "ccCalendar" },
  { to: "/control-center/unit-economics", icon: Banknote, key: "ccUnitEconomics" },
  { to: "/control-center/passport-shadow", icon: ShieldCheck, key: "ccPassportShadow" },
  { to: "/control-center/migration", icon: ClipboardCheck, key: "ccMigration" },
  { to: "/control-center/identity-providers", icon: ShieldCheck, key: "identityProviders" },
  { to: "/providers", icon: Building2, key: "providers" }, { to: "/staff", icon: Users, key: "staff" }, { to: "/access-review", icon: ClipboardCheck, key: "accessReview" }, { to: "/support-lookup", icon: SearchCheck, key: "supportLookup" }, { to: "/bookings", icon: Route, key: "bookings" }, { to: "/outbox", icon: Activity, key: "outbox" },
  { to: "/finance", icon: Banknote, key: "finance" }, { to: "/moderation", icon: ShieldCheck, key: "moderation" }, { to: "/onboarding-kpis", icon: BarChart3, key: "onboardingKpis" }, { to: "/provider-success", icon: HeartPulse, key: "providerSuccess" }, { to: "/reviews", icon: Star, key: "reviews" }, { to: "/resolution", icon: ShieldCheck, key: "resolution" }, { to: "/identity", icon: ShieldCheck, key: "identity" }, { to: "/identity-governance", icon: ShieldCheck, key: "identityGovernance" }, { to: "/qualification", icon: ShieldCheck, key: "qualification" }, { to: "/reliability", icon: ShieldCheck, key: "reliability" }, { to: "/liquidity", icon: Waves, key: "liquidity" }, { to: "/messaging", icon: MessagesSquare, key: "messaging" }, { to: "/integrations", icon: Plug, key: "integrationsCenter" }, { to: "/automation", icon: Workflow, key: "automation" }, { to: "/orders", icon: PackageCheck, key: "orders" }, { to: "/fees", icon: Receipt, key: "fees" }, { to: "/policy", icon: Scale, key: "policy" }, { to: "/operations", icon: Settings2, key: "operations" }, { to: "/safety", icon: Siren, key: "safety" }, { to: "/held-deposits", icon: HandCoins, key: "held" }, { to: "/payments-connection", icon: Plug, key: "payConn" }, { to: "/reconciliation", icon: Scale, key: "recon" }, { to: "/revenue-assurance", icon: ShieldCheck, key: "revenueAssurance" }, { to: "/pay-control", icon: CreditCard, key: "payControl" }, { to: "/pay-ops", icon: Scale, key: "payOps" }, { to: "/commissions", icon: Banknote, key: "commissions" }, { to: "/commission-policy", icon: Scale, key: "commissionPolicy" }, { to: "/home-gate", icon: House, key: "homeGate" }, { to: "/availability", icon: Globe2, key: "availability" }, { to: "/flags", icon: Flag, key: "flags" }, { to: "/onboarding", icon: DatabaseZap, key: "onboarding" }, { to: "/partner-onboarding", icon: Handshake, key: "partnerOnboarding" }, { to: "/provider-ops", icon: Workflow, key: "providerOps" }, { to: "/partner-leads", icon: UserPlus, key: "partnerLeads" }, { to: "/leads", icon: Inbox, key: "siteLeads" }, { to: "/kiorly-markets", icon: Globe2, key: "kiorlyMarkets" }, { to: "/kiorly-plans", icon: Tags, key: "kiorlyPlans" }, { to: "/reference-catalogues", icon: BookMarked, key: "referenceCatalogues" }, { to: "/lab-facilities", icon: FlaskConical, key: "labFacilities" }, { to: "/rx-relay", icon: Send, key: "rxRelay" }, { to: "/imaging-links", icon: Building2, key: "imagingLinks" }, { to: "/lab-result-holds", icon: FlaskConical, key: "labHolds" }, { to: "/comms", icon: MessagesSquare, key: "comms" }, { to: "/seo", icon: Globe2, key: "seoSettings" }, { to: "/growth-analytics", icon: BarChart3, key: "growthAnalytics" }, { to: "/acquisition", icon: Crosshair, key: "acquisition" },
] as const;

/** Sidebar sections (order of first appearance); a key not listed lands in "More" so a new route is never hidden. */
const NAV_GROUP: Record<string, "Operate" | "Money" | "Growth" | "People" | "Identity" | "System"> = {
  providers: "Operate", bookings: "Operate", outbox: "Operate", orders: "Operate", moderation: "Operate", onboardingKpis: "Operate", providerSuccess: "Operate", reviews: "Operate", resolution: "Operate", reliability: "Operate", safety: "Operate", held: "Operate", homeGate: "Operate", availability: "Operate", liquidity: "Operate", messaging: "Operate",
  finance: "Money", fees: "Money", commissions: "Money", commissionPolicy: "Money", recon: "Money", revenueAssurance: "Money", payControl: "Money", payOps: "Money", payConn: "Money", policy: "Money",
  partnerLeads: "Growth", siteLeads: "Growth", kiorlyPlans: "Growth", referenceCatalogues: "Operate", labFacilities: "Operate", rxRelay: "Operate", imagingLinks: "Operate", labHolds: "Operate", seoSettings: "Growth", comms: "Operate", acquisition: "Growth", onboarding: "Growth", partnerOnboarding: "Growth", kiorlyMarkets: "Growth", kiorlyPrices: "Growth",
  staff: "People", accessReview: "People", supportLookup: "Operate",
  identity: "Identity", identityGovernance: "Identity", identityProviders: "Identity",
  flags: "System", integrationsCenter: "System", automation: "System", operations: "System", growthAnalytics: "Growth",
  executive: "Operate", queues: "Operate", ccApprovals: "Operate", ccSearch: "Operate", ccSupport: "Operate", ccPatientAccounts: "Operate", ccCustomerSuccess: "Operate", ccProvider360: "Operate", ccProductAdoption: "Operate", ccHealth: "Operate", ccCommercial: "Money", ccComMgmt: "Money", ccRenewals: "Money",
  ccPermissions: "People", ccJit: "People", ccMigration: "People", ccPassportShadow: "System", ccCompliance: "People", ccContent: "Growth", ccContentMx: "Growth", ccContentBiz: "Growth", ccAudit: "People", ccReporting: "Operate", ccCalendar: "Operate", ccUnitEconomics: "Money",
};
const GROUP_ORDER = ["Operate", "Money", "Growth", "People", "Identity", "System", "More"] as const;

export function OpsLayout() {
  const { t, i18n } = useTranslation();
  // R-18: marketplace host uses an explicit Control Center product title (not legacy "Kiorly Ops").
  usePageTitle(isKiorly ? t("edition.kiorlyTitle") : t("edition.marketplaceTitle"));
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const { pathname } = useLocation();
  const rolesKey = (user?.roles ?? []).join("\0");
  const roles = useMemo(() => (rolesKey ? rolesKey.split("\0") : []), [rolesKey]);
  const meCc = useQuery({
    queryKey: ["control-center-me-enablement"],
    queryFn: () => rawApi<{ controlCenter?: { enabled?: boolean } }>("GET", "/admin/internal/me"),
    staleTime: 60_000,
    retry: false,
  });
  // Default ON when me has not loaded yet (matches API default); hide only when explicitly disabled.
  const ccEnabled = meCc.data?.controlCenter?.enabled !== false;
  const pathWs = workspaceForOpsPath(pathname);
  const [picked, setPicked] = useState<ControlWorkspace | null>(() =>
    typeof window !== "undefined" ? readStoredWorkspace() : null,
  );
  // Follow a newly navigated path tag by adjusting state during render (not in an effect).
  const [lastPathWs, setLastPathWs] = useState(pathWs);
  if (pathWs !== lastPathWs) {
    setLastPathWs(pathWs);
    if (pathWs && canAccessWorkspace(roles, pathWs)) setPicked(pathWs);
  }
  const workspace = useMemo(() => {
    if (picked && canAccessWorkspace(roles, picked)) return picked;
    return entryWorkspaceForRoles(roles) ?? defaultWorkspace(roles, OPS_EDITION);
  }, [picked, roles]);
  useEffect(() => {
    storeWorkspace(workspace);
  }, [workspace]);
  const setWs = (ws: ControlWorkspace) => {
    if (!canAccessWorkspace(roles, ws)) return;
    setPicked(ws);
    storeWorkspace(ws);
  };
  const env = typeof window !== "undefined" ? environmentLabel(window.location.hostname) : "test";
  const VISIBLE_NAV = useMemo(() => {
    const items = NAV.filter((n) => {
      if (!canOpen(roles, n.to)) return false;
      if (!ccEnabled && isControlCenterShellPath(n.to)) return false;
      const ws = workspaceForOpsPath(n.to);
      if (ws && ws !== workspace) return false;
      // Soft host edition filter retained for Business-only accounts on Business host
      if (isKiorly && roles.every((r) => r.startsWith("kiorly_") || r === "business_super_admin") && !(KIORLY_ROUTES as readonly string[]).includes(n.to)) return false;
      return true;
    });
    return [{ to: "/home", icon: LayoutDashboard, key: "home" }, ...items] as const;
  }, [roles, workspace, ccEnabled]);
  const allowed =
    pathname === "/" ||
    pathname === "/no-access" ||
    ((ccEnabled || !isControlCenterShellPath(pathname)) &&
      canOpen(roles, pathname) &&
      (!pathWs || canAccessWorkspace(roles, pathWs)));
  const showGrowth = workspace === "marketplace" && canOpen(roles, "/growth");
  const rail = useRail();
  const density = useDensity();
  const go = useNavigate();
  const workspaceOptions = (["global", "marketplace", "business"] as const).filter((w) => canAccessWorkspace(roles, w));
  const favorites = readFavorites();
  const commands: Command[] = [
    ...favorites.map((f) => ({ id: `fav:${f.to}`, label: f.label, group: t("controlCenter.favorites.group"), run: () => void go(f.to) })),
    ...VISIBLE_NAV.map((n) => ({ id: n.to, label: t(`nav.${n.key}`), group: n.key === "home" ? undefined : t(`nav.group${NAV_GROUP[n.key] ?? "More"}`), run: () => void go(n.to) })),
    ...(showGrowth ? GROWTH_SECTIONS.map((g) => ({ id: g.to, label: t(`growth.sections.${g.key}.nav`), group: t("growth.nav.group"), run: () => void go(g.to) })) : []),
    { id: "fav-toggle", label: t("controlCenter.favorites.toggle"), run: () => { toggleFavorite(pathname, t(`nav.${VISIBLE_NAV.find((n) => n.to === pathname)?.key ?? "home"}`, { defaultValue: pathname })); } },
    { id: "rail", label: rail.collapsed ? t("shell.railExpand") : t("shell.railCollapse"), run: rail.toggle },
    { id: "density", label: density.density === "compact" ? t("shell.densityComfortable") : t("shell.densityCompact"), run: density.toggle },
  ];
  return (
    <div className="flex min-h-screen" data-control-workspace={workspace} data-env={env}>
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-primary-foreground" onClick={(e) => { e.preventDefault(); document.getElementById("main-content")?.focus(); }}>{t("common.skipToContent")}</a>
      <aside data-kx-rail={rail.state} className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-e bg-card p-4 md:flex" aria-label={t("nav.main")}>
        <RailToggle collapsed={rail.collapsed} onToggle={rail.toggle} expandLabel={t("shell.railExpand")} collapseLabel={t("shell.railCollapse")} />
        <div data-kx-hide>
        <KiorlyLogo className="mb-2" height={44} arabic={i18n.language.startsWith("ar")} />
        <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("controlCenter.title")}</p>
        <p className="mb-1 text-[11px] text-muted-foreground" data-testid="env-indicator">{t("controlCenter.env", { env })}</p>
        <p className="mb-4 text-[11px] text-muted-foreground" data-testid="country-indicator">{t("controlCenter.country", { code: "EG" })}</p>
        </div>
        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto" data-testid="sidebar-nav">
          {VISIBLE_NAV.filter((n) => n.key === "home").map(({ to, icon: Icon, key }) => <SideLink key={to} to={to} Icon={Icon} k={key} t={t} collapsed={rail.collapsed} />)}
          {GROUP_ORDER.map((g) => {
            const items = VISIBLE_NAV.filter((n) => n.key !== "home" && (NAV_GROUP[n.key] ?? "More") === g);
            if (items.length === 0) return null;
            return (
              <div key={g} role="group" aria-label={t(`nav.group${g}`)} className="mt-3 flex flex-col gap-1">
                <p data-kx-hide className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground rtl:tracking-normal">{t(`nav.group${g}`)}</p>
                {items.map(({ to, icon: Icon, key }) => <SideLink key={to} to={to} Icon={Icon} k={key} t={t} collapsed={rail.collapsed} />)}
              </div>
            );
          })}
          {showGrowth ? <GrowthNav /> : null}
        </nav>
        <div className="mt-2 border-t pt-2" data-testid="sidebar-help"><SideLink to="/help" Icon={BookOpen} k="helpGuide" t={t} collapsed={rail.collapsed} /></div>
        <div data-kx-hide className="space-y-1 border-t pt-3 text-xs text-muted-foreground"><ScrollText className="inline h-3 w-3" aria-hidden="true" /> {user?.name ?? user?.sub}<br />{user?.roles.join(", ")}</div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-x-2 border-b bg-card/90 px-4 backdrop-blur-sm">
          <span className="shrink-0 md:hidden" dir="ltr" data-testid="mobile-logo"><KiorlyMark height={28} /></span>
          <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="workspace-switcher" role="tablist" aria-label={t("controlCenter.workspaces")}>
            {workspaceOptions.map((w) => (
              <Button key={w} type="button" size="sm" variant={workspace === w ? "default" : "ghost"} role="tab" aria-selected={workspace === w} data-testid={`workspace-${w}`} onClick={() => setWs(w)}>
                {t(`controlCenter.workspace.${w}`)}
              </Button>
            ))}
            {env !== "prod" ? <span className="hidden rounded-md bg-amber-500/15 px-2 py-1 text-[11px] font-semibold uppercase text-amber-700 dark:text-amber-300 sm:inline" data-testid="env-chip">{env}</span> : null}
          </div>
          <nav className="order-last flex w-full min-w-0 gap-1 overflow-x-auto md:hidden" aria-label={t("nav.main")}>
            {VISIBLE_NAV.map(({ to, key }) => <NavLink key={to} to={to} className={({ isActive }) => cn("min-h-11 whitespace-nowrap rounded-lg px-3 py-2.5 text-sm", isActive && "bg-accent font-semibold text-accent-foreground")}><span className="inline-flex items-center gap-1.5">{t(`nav.${key}`)}{key === "partnerLeads" ? <LeadsBadge className="ms-1" /> : null}</span></NavLink>)}
            <NavLink to="/help" className={({ isActive }) => cn("min-h-11 whitespace-nowrap rounded-lg px-3 py-2.5 text-sm", isActive && "bg-accent font-semibold text-accent-foreground")} data-testid="mobile-help-link">{t("nav.helpGuide")}</NavLink>
            {showGrowth ? <NavLink to="/growth" className={({ isActive }) => cn("min-h-11 whitespace-nowrap rounded-lg px-3 py-2.5 text-sm", (isActive || pathname.startsWith("/growth")) && "bg-accent font-semibold text-accent-foreground")} data-testid="mobile-growth-link">{t("growth.nav.group")}</NavLink> : null}
          </nav>
          <div className="ms-auto flex items-center gap-1">
            {pathname.startsWith("/help") || !allowed ? null : <HelpLink route={pathname} />}
            <CommandPalette commands={commands} labels={{ title: t("shell.palette"), placeholder: t("shell.paletteHint"), empty: t("shell.paletteEmpty") }} />
            <LanguageSwitcher />
            <Button variant="ghost" size="icon" onClick={toggle} aria-label={t("nav.theme")}>{theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}</Button>
            <Button variant="outline" size="sm" onClick={() => void logout()}><LogOut className="rtl-flip" aria-hidden="true" />{t("nav.signOut")}</Button>
          </div>
        </header>
        <HeldCopyNotice />
        <main key={pathname} id="main-content" className="kx-page flex-1 p-4 md:p-8" tabIndex={-1}>{allowed ? <Outlet /> : <NoAccessPage />}</main>
      </div>
    </div>
  );
}
