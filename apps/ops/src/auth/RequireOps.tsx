import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/states";
import { useAuth } from "./AuthProvider";
import { isKiorly, isSingleOrigin } from "@/lib/edition";
import { CONSOLE_ROLES, isKiorlyOnly, isMixed } from "@/lib/roleAccess";

/** Every internal back-office role (lib/roleAccess.ts, mirrored from the API matrix) may open the console; what it sees is decided per route. */
export const OPS_ROLES: readonly string[] = CONSOLE_ROLES;
export const isOps = (roles: string[]) => roles.some((r) => OPS_ROLES.includes(r));
export const isSuperAdmin = (roles: string[]) => roles.includes("super_admin");

/** Console is for the internal back-office roles only (client kiorex-ops). The API enforces roles too; this is UX. */
export function RequireOps({ children }: { children: ReactNode }) {
  const { status, user, login, logout } = useAuth();
  const { t } = useTranslation();
  useEffect(() => { if (status === "signedOut") void login(window.location.pathname + window.location.search); }, [status, login]);
  if (status !== "signedIn") return <LoadingState />;
  // Kiorly-only roles belong to the Kiorly admin: the Kiorly console refuses them, and a sign-in that mixes Kiorly and Kiorly roles is refused in both (separate accounts, ADR-062)
  const wrongHome = !!user && !isSingleOrigin() && isKiorlyOnly(user.roles) && !isKiorly;
  if (!user || !isOps(user.roles) || wrongHome || isMixed(user.roles)) {
    return (
      <div className="mx-auto mt-24 max-w-md space-y-4 text-center" role="alert">
        <ShieldAlert className="mx-auto h-10 w-10 text-destructive" aria-hidden="true" />
        <h1 className="text-xl">{wrongHome ? t("auth.kiorlyOnlyTitle") : t("auth.noAccessTitle")}</h1>
        <p className="text-muted-foreground" data-testid="no-access-reason">{wrongHome ? t("auth.kiorlyOnlyBody") : t("auth.noAccessBody")}</p>
        <Button variant="outline" onClick={() => void logout()}>{t("nav.signOut")}</Button>
      </div>
    );
  }
  return <>{children}</>;
}
