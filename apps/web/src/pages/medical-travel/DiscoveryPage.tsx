import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Stethoscope } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { useMarket } from "@/components/MarketSelector";
import { SC, useGet, type Combination, type Named, type Procedure } from "@/api/medicalTravel";
import { ActionButton, ErrorLine, Rows, Section, Tabs, money, nameOf, useArabic, useStatus } from "./shared";

type Profile = Named & { procedures: Array<Procedure & { combinations: Combination[] }> };

function Combos({ procedureId, rows, market }: { procedureId: string; rows: Combination[]; market: string }) {
  const { t } = useTranslation();
  const ar = useArabic();
  return (
    <ul className="space-y-2">
      {rows.map((c) => (
        <li key={`${c.practitioner.id}-${c.facility.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm" data-testid="mt-combination">
          <div>
            <p className="font-medium"><bdi>{nameOf(c.practitioner, ar)}</bdi></p>
            <p className="text-muted-foreground"><bdi>{nameOf(c.facility, ar)}</bdi></p>
            <p className="text-xs text-muted-foreground">
              {c.indicativePrice ? `${t("mt.discovery.indicative")}: ${money(c.indicativePrice.fromMinor, c.indicativePrice.currency, ar)} – ${money(c.indicativePrice.toMinor, c.indicativePrice.currency, ar)}` : t("mt.discovery.noPrice")}
            </p>
          </div>
          <ActionButton variant="default" testId="mt-book" path={`${SC}/bookings`} body={{ practitionerId: c.practitioner.id, facilityId: c.facility.id, procedureId, market, preferredLanguage: ar ? "ar" : "en" }}>{t("mt.discovery.book")}</ActionButton>
        </li>
      ))}
    </ul>
  );
}

function Body() {
  const { t } = useTranslation();
  const ar = useArabic();
  const status = useStatus();
  const market = useMarket() || "EG";
  const [mode, setMode] = useState("procedure");
  const [picked, setPicked] = useState("");
  const procedures = useGet<Array<Procedure & { id: string }>>(`/api/v1/surgical-care/procedures?market=${market}`);
  const surgeons = useGet<Named[]>(mode === "surgeon" ? `${SC}/surgeons?market=${market}` : null);
  const hospitals = useGet<Named[]>(mode === "hospital" ? `${SC}/hospitals?market=${market}` : null);
  const byProcedure = useGet<{ combinations: Combination[] }>(mode === "procedure" && picked ? `${SC}/procedures/${picked}?market=${market}` : null);
  const profile = useGet<Profile>(mode !== "procedure" && picked ? `${SC}/${mode}s/${picked}?market=${market}` : null);
  const bookings = useGet<Array<{ id: string; caseId: string; status: string; practitioner: Named; facility: Named }>>(`${SC}/bookings`);
  const options = mode === "procedure" ? (procedures.data ?? []).map((p) => [p.procedureId, nameOf(p, ar)]) : ((mode === "surgeon" ? surgeons.data : hospitals.data) ?? []).map((x) => [x.id, nameOf(x, ar)]);

  return (
    <div className="mx-auto max-w-3xl space-y-5" data-testid="mt-discovery">
      <PageHeader title={t("mt.discovery.title")} hint={t("mt.discovery.hint")} icon={<Stethoscope />} />
      <Tabs current={mode} onChange={(m) => { setMode(m); setPicked(""); }} tabs={[["procedure", t("mt.discovery.byProcedure")], ["surgeon", t("mt.discovery.bySurgeon")], ["hospital", t("mt.discovery.byHospital")]]} />
      <select className="h-11 w-full rounded-xl border border-input bg-card px-3 text-sm" aria-label={t("mt.discovery.choose")} value={picked} onChange={(e) => setPicked(e.target.value)} data-testid="mt-pick">
        <option value="">{t("mt.discovery.choose")}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <ErrorLine error={byProcedure.error ?? profile.error} />
      {byProcedure.data && (byProcedure.data.combinations.length ? <Combos procedureId={picked} rows={byProcedure.data.combinations} market={market} /> : <p className="text-sm text-muted-foreground">{t("mt.discovery.none")}</p>)}
      {profile.data && (profile.data.procedures.length ? profile.data.procedures.map((p) => (
        <Section key={p.procedureId} title={nameOf(p, ar)}><Combos procedureId={p.procedureId} rows={p.combinations} market={market} /></Section>
      )) : <p className="text-sm text-muted-foreground">{t("mt.discovery.none")}</p>)}
      <Section title={t("mt.discovery.myBookings")}>
        <Rows query={bookings} empty={t("mt.empty")} render={(b) => (
          <Link to={`/surgical-care/cases/${b.caseId}`} className="block">
            <bdi className="font-medium">{nameOf(b.practitioner, ar)} · {nameOf(b.facility, ar)}</bdi>
            <span className="block text-muted-foreground">{status(b.status)}</span>
          </Link>
        )} />
        <p className="text-xs text-muted-foreground">{t("mt.discovery.notConfirmed")}</p>
      </Section>
    </div>
  );
}

export default function DiscoveryPage() {
  return <FeatureGate flag="kiorly.surgical_care"><Body /></FeatureGate>;
}
