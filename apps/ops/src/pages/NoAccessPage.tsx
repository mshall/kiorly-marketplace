import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { entryWorkspaceForRoles, WORKSPACE_ENTRY_PATH } from "@/lib/workspaces";

/** Shown inside the console when the role may not open the address (typed by hand or from an old bookmark). The API refuses the same calls with 403 FORBIDDEN_ROLE. */
export default function NoAccessPage() {
  const { t } = useTranslation(); const { pathname } = useLocation(); const { user } = useAuth();
  // The way back is the person's own workspace entry (never the refused address, never "/no-access" itself): no redirect loop and no hint about what else exists.
  const ws = entryWorkspaceForRoles(user?.roles ?? []);
  const back = ws && WORKSPACE_ENTRY_PATH[ws] !== pathname ? WORKSPACE_ENTRY_PATH[ws] : null;
  return (
    <div className="mx-auto mt-16 max-w-md space-y-4 text-center" role="alert" data-testid="no-access-page">
      <ShieldAlert className="mx-auto h-10 w-10 text-destructive" aria-hidden="true" />
      <h1 className="text-xl">{t("roleHome.noAccess.title")}</h1>
      <p className="text-muted-foreground">{t("roleHome.noAccess.body")}</p>
      <p className="text-xs text-muted-foreground" dir="ltr">{pathname}</p>
      {back && <Link to={back} className="inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium hover:bg-accent" data-testid="no-access-home">{t("roleHome.noAccess.home")}</Link>}
    </div>
  );
}
