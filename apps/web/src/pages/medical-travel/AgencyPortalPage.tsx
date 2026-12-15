import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Briefcase } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { MT, useGet, type Named } from "@/api/medicalTravel";
import { ActionForm, Section, Tabs, currencyOf, nameOf, useArabic, useStatus } from "./shared";
import { CrmTab, OverviewTab, PackagesTab, PartnersTab, RequestsTab, profileFields } from "./AgencySalesTabs";
import { SettingsTab } from "./extras";
import { DriverTab, FleetTab, SuppliersTab, TripsTab } from "./AgencyOpsTabs";

export interface Agency extends Named { country: string; status: string; myRole: string; statusReason?: string | null; operatingMode: string }

/** What each agency role is offered. The server enforces the same rules; this only keeps screens a person cannot use out of their way. */
export const TABS_BY_ROLE: Record<string, string[]> = {
  OWNER: ["overview", "partners", "packages", "requests", "crm", "trips", "suppliers", "fleet", "settings"],
  ADMIN: ["overview", "partners", "packages", "requests", "crm", "trips", "suppliers", "fleet", "settings"],
  SALES: ["overview", "packages", "requests", "crm", "trips"],
  COORDINATOR: ["overview", "requests", "crm", "trips", "suppliers", "fleet"],
  OPERATIONS: ["overview", "partners", "packages", "trips", "suppliers", "fleet"],
  TRAVEL: ["overview", "packages", "trips", "suppliers", "fleet"],
  DISPATCH: ["overview", "trips", "suppliers", "fleet"],
  FINANCE: ["overview", "partners", "packages", "trips"],
  SUPPORT: ["overview", "requests", "crm", "trips"],
  DRIVER: ["driver"],
};

function Workspace({ agency }: { agency: Agency }) {
  const { t } = useTranslation();
  const tabs = TABS_BY_ROLE[agency.myRole] ?? ["overview"];
  const [tab, setTab] = useState(tabs[0]);
  const current = tabs.includes(tab) ? tab : tabs[0];
  const base = `${MT}/agencies/${agency.id}`;
  const views: Record<string, ReactNode> = {
    overview: <OverviewTab base={base} agency={agency} />, partners: <PartnersTab base={base} market={agency.country} />, packages: <PackagesTab base={base} agencyId={agency.id} market={agency.country} />,
    requests: <RequestsTab base={base} market={agency.country} />, crm: <CrmTab base={base} />, trips: <TripsTab base={base} currency={currencyOf(agency.country)} />, suppliers: <SuppliersTab base={base} />, fleet: <FleetTab base={base} />, driver: <DriverTab base={base} />,
    settings: <SettingsTab base={base} />,
  };
  return (
    <div className="space-y-4">
      <Tabs current={current} onChange={setTab} tabs={tabs.map((k) => [k, t(`mt.tab.${k}`)])} />
      {views[current]}
    </div>
  );
}

function Body() {
  const { t } = useTranslation();
  const ar = useArabic();
  const status = useStatus();
  const mine = useGet<Agency[]>(`${MT}/agencies`);
  const [picked, setPicked] = useState("");
  const agency = mine.data?.find((a) => a.id === picked) ?? mine.data?.[0];
  return (
    <div className="mx-auto max-w-5xl space-y-5" data-testid="mt-agency">
      <PageHeader title={t("mt.agency.title")} hint={t("mt.agency.hint")} icon={<Briefcase />}
        badge={agency ? <span className="rounded-full bg-muted px-3 py-1 text-xs">{status(agency.status)}</span> : undefined}
        actions={(mine.data?.length ?? 0) > 1 ? (
          <select className="h-11 rounded-xl border border-input bg-card px-3 text-sm" aria-label={t("mt.agency.title")} value={agency?.id} onChange={(e) => setPicked(e.target.value)}>
            {mine.data!.map((a) => <option key={a.id} value={a.id}>{nameOf(a, ar)}</option>)}
          </select>
        ) : undefined} />
      {agency ? <Workspace key={agency.id} agency={agency} /> : mine.data ? (
        <Section title={t("mt.agency.register")} id="mt-register">
          <p className="text-sm text-muted-foreground">{t("mt.agency.registerHint")}</p>
          <ActionForm path={`${MT}/agencies`} submit={t("mt.agency.register")} fields={profileFields(t)} />
        </Section>
      ) : null}
    </div>
  );
}

export default function AgencyPortalPage() {
  return <FeatureGate flag="kiorly.surgical_travel"><Body /></FeatureGate>;
}
