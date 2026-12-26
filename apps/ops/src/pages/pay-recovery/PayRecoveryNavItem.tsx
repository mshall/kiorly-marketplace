import { NavLink } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/AuthProvider";
import { cn } from "@/lib/utils";
import { PAY_RECOVERY_NAV_PATH, canSeePayControlNav } from "./payRecoveryModel";

export function PayRecoveryNavItemView({ roles, label }: { readonly roles: readonly string[]; readonly label: string }) {
  if (!canSeePayControlNav(roles)) return null;
  return (
    <li>
      <NavLink
        to={PAY_RECOVERY_NAV_PATH}
        end
        data-testid="pay-recovery-nav-entry"
        className={({ isActive }) => cn("inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium transition-colors", isActive ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
      >
        {label}
      </NavLink>
    </li>
  );
}

export default function PayRecoveryNavItem() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const tr = (k: string) => t(`recoveryDesk.${k}`);
  return <PayRecoveryNavItemView roles={user?.roles ?? []} label={tr("title")} />;
}
