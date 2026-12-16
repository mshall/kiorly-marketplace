import { lazy } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { workspaceFromEntryPath, type ControlWorkspace } from "@/lib/workspaces";

const SuperAdminDashboard = lazy(() => import("./dashboards/SuperAdminDashboard"));
const OpsAdminDashboard = lazy(() => import("./dashboards/OpsAdminDashboard"));
const KiorlyDashboard = lazy(() => import("./dashboards/KiorlyDashboard"));

function Body({ ws }: { ws: ControlWorkspace }) {
  if (ws === "global") return <SuperAdminDashboard />;
  if (ws === "marketplace") return <OpsAdminDashboard />;
  return <KiorlyDashboard admin />;
}

/**
 * Stable entry route of one workspace on the single admin origin (/global, /marketplace, /business).
 * OpsLayout has already refused the route for a person who may not open the workspace (access-denied page, no redirect), so reaching this page
 * means the UI allows it; the cards read the existing admin APIs with the person's own token and the API authorizes every call.
 * The cards show a loading, refused or failed state instead of a number they could not read: there are no placeholder zeros here.
 */
export default function WorkspaceEntryPage() {
  const { t } = useTranslation(); const { pathname } = useLocation();
  const ws = workspaceFromEntryPath(pathname);
  if (!ws) return null;
  return (
    <div data-testid="workspace-entry" data-workspace={ws}>
      <PageHeader title={t(`controlCenter.entry.${ws}.title`)} hint={t(`controlCenter.entry.${ws}.hint`)}
        actions={<Link to="/home" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm hover:bg-accent" data-testid="workspace-entry-role-home">{t("controlCenter.entry.roleDashboard")}</Link>} />
      <Body ws={ws} />
    </div>
  );
}
