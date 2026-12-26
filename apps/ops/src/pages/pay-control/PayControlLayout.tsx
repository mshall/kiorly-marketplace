import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CreditCard } from "lucide-react";
import { PageHeader, StatusChip } from "@/components/kit";
import { useInForce } from "@/api/payControl";
import { cn } from "@/lib/utils";
import PayRecoveryNavItem from "@/pages/pay-recovery/PayRecoveryNavItem";

/** Kiorly Pay Payment Control Center (mandate section 30): one header, one tab per module. Each module is its own route so it can be linked, tested and gated on its own. */
export const PCC_MODULES = ["overview", "providers", "countries", "merchants", "routing", "operations", "governance"] as const;
export type PccModule = (typeof PCC_MODULES)[number];
const pathOf = (m: PccModule) => (m === "overview" ? "/pay-control" : `/pay-control/${m}`);

export default function PayControlLayout() {
  const { t } = useTranslation(); const cp = useInForce();
  const ks = cp.data?.killSwitches.length ?? 0;
  return (
    <div data-testid="pay-control">
      <PageHeader title={t("pcc.title")} hint={t("pcc.hint")} icon={<CreditCard />}
        badge={cp.data ? <span className="flex flex-wrap gap-1.5"><StatusChip tone="brand" data-testid="pcc-version">{t("pcc.version", { v: cp.data.version, source: t(`pcc.source.${cp.data.source}`) })}</StatusChip>{ks > 0 && <StatusChip tone="danger" data-testid="pcc-kill-active">{t("pcc.killActive", { count: ks })}</StatusChip>}</span> : undefined} />
      <nav aria-label={t("pcc.modules")} className="-mx-1 mb-5 overflow-x-auto px-1">
        <ul className="flex min-w-max gap-1 border-b">
          {PCC_MODULES.map((m) => (
            <li key={m}>
              <NavLink end={m === "overview"} to={pathOf(m)} data-testid={`pcc-tab-${m}`}
                className={({ isActive }) => cn("inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium transition-colors", isActive ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t(`pcc.tabs.${m}`)}
              </NavLink>
            </li>
          ))}
          <PayRecoveryNavItem />
        </ul>
      </nav>
      <Outlet />
    </div>
  );
}
