import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plane } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { useMarket } from "@/components/MarketSelector";
import { Button } from "@/components/ui/button";
import { MT, useGet, useSend, type Named, type Procedure } from "@/api/medicalTravel";
import { PatientDocuments } from "./extras";
import { PatientCoordination } from "./partner";
import { Link } from "react-router-dom";
import { ActionButton, ErrorLine, Rows, Section, Tabs, money, nameOf, useArabic, useStatus, when } from "./shared";

interface Pkg {
  id: string; procedureId: string; titleEn: string; titleAr: string; currency: string; totalMinor: number; priceValidTo: string; cancellationTerms: string; refundTerms: string;
  agency: Named & { languages: string[]; medianResponseHours: number | null }; options: Array<{ practitioner: Named; facility: Named }>; included: string[]; excluded: string[];
}
interface Inquiry {
  id: string; status: string; agency: Named; procedureId: string;
  quotations: Array<{ id: string; status: string; totalMinor: number; currency: string; validUntil: string; cancellationTerms: string }>;
}
interface Trip { id: string; reference: string; status: string; responsibleAgency: { nameEn: string; nameAr: string; supportContact: string }; itinerary: Array<{ id: string; kind: string; title: string; status: string; startsAt: string; location: string; atRisk: boolean }> }

function Compare({ rows }: { rows: Pkg[] }) {
  const { t } = useTranslation();
  const ar = useArabic();
  const line = (label: string, cell: (p: Pkg) => string) => (
    <tr key={label} className="border-t"><th scope="row" className="p-2 text-start font-medium">{label}</th>{rows.map((p) => <td key={p.id} className="p-2 align-top"><bdi>{cell(p)}</bdi></td>)}</tr>
  );
  return (
    <div className="overflow-x-auto" data-testid="mt-compare">
      <table className="w-full text-sm">
        <thead><tr><th />{rows.map((p) => <th key={p.id} className="p-2 text-start"><bdi>{nameOf(p.agency, ar)}</bdi></th>)}</tr></thead>
        <tbody>
          {line(t("mt.market.total"), (p) => money(p.totalMinor, p.currency, ar))}
          {line(t("mt.market.validTo"), (p) => when(p.priceValidTo, ar))}
          {line(t("mt.market.surgeons"), (p) => p.options.map((o) => `${nameOf(o.practitioner, ar)} — ${nameOf(o.facility, ar)}`).join("؛ "))}
          {line(t("mt.market.included"), (p) => p.included.map((k) => t(`mt.kind.${k}`, { defaultValue: k })).join("، "))}
          {line(t("mt.market.excluded"), (p) => p.excluded.map((k) => t(`mt.kind.${k}`, { defaultValue: k })).join("، ") || "—")}
          {line(t("mt.market.cancellation"), (p) => p.cancellationTerms)}
          {line(t("mt.market.languages"), (p) => p.agency.languages.join(", "))}
          {line(t("mt.market.response"), (p) => (p.agency.medianResponseHours == null ? t("mt.market.notMeasured") : t("mt.market.hours", { count: p.agency.medianResponseHours })))}
        </tbody>
      </table>
    </div>
  );
}

function Body() {
  const { t } = useTranslation();
  const ar = useArabic();
  const status = useStatus();
  const market = useMarket() || "EG";
  const send = useSend();
  const [tab, setTab] = useState("packages");
  const [procedureId, setProcedure] = useState("");
  const [country, setCountry] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const procedures = useGet<Procedure[]>(`/api/v1/surgical-care/procedures?market=${market}`);
  const packages = useGet<Pkg[]>(`${MT}/packages?market=${market}${procedureId ? `&procedureId=${procedureId}` : ""}`);
  const inquiries = useGet<Inquiry[]>(tab === "requests" ? `${MT}/inquiries` : null);
  const trips = useGet<Trip[]>(tab === "trips" ? `${MT}/trips` : null);
  const selected = (packages.data ?? []).filter((p) => chosen.includes(p.id));
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-5)));
  const ask = (p: Pkg) => send.mutate({ path: `${MT}/inquiries`, body: { agencyIds: [p.agency.id], procedureId: p.procedureId, packageId: p.id, market, sourceCountry: country.toUpperCase(), language: ar ? "ar" : "en" } }, { onSuccess: () => setTab("requests") });

  return (
    <div className="mx-auto max-w-4xl space-y-5" data-testid="mt-market">
      <PageHeader title={t("mt.market.title")} hint={t("mt.market.hint")} icon={<Plane />} />
      <Tabs current={tab} onChange={setTab} tabs={[["packages", t("mt.market.packages")], ["requests", t("mt.market.requests")], ["trips", t("mt.market.trips")]]} />
      {tab === "packages" && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <select className="h-11 rounded-xl border border-input bg-card px-3 text-sm" aria-label={t("mt.procedure")} value={procedureId} onChange={(e) => setProcedure(e.target.value)}>
              <option value="">{t("mt.market.allProcedures")}</option>
              {(procedures.data ?? []).map((p) => <option key={p.procedureId} value={p.procedureId}>{nameOf(p, ar)}</option>)}
            </select>
            <input className="h-11 rounded-xl border border-input bg-card px-3 text-sm" aria-label={t("mt.market.country")} placeholder={t("mt.market.country")} maxLength={2} value={country} onChange={(e) => setCountry(e.target.value)} data-testid="mt-country" />
          </div>
          <ErrorLine error={send.error} />
          <Section title={t("mt.market.packages")}>
            <Rows query={packages} empty={t("mt.market.none")} render={(p) => (
              <div className="flex flex-wrap items-start justify-between gap-3" data-testid="mt-package">
                <label className="flex gap-3">
                  <input type="checkbox" className="mt-1 h-4 w-4" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)} aria-label={t("mt.market.compare")} />
                  <span>
                    <bdi className="block font-medium">{ar ? p.titleAr : p.titleEn}</bdi>
                    <bdi className="block text-muted-foreground">{nameOf(p.agency, ar)}</bdi>
                    <span className="block">{money(p.totalMinor, p.currency, ar)}</span>
                  </span>
                </label>
                <Button size="sm" disabled={country.trim().length !== 2 || send.isPending} onClick={() => ask(p)}>{t("mt.market.ask")}</Button>
              </div>
            )} />
          </Section>
          {selected.length > 1 && <Section title={t("mt.market.compare")}><Compare rows={selected} /></Section>}
          <p className="text-xs text-muted-foreground">{t("mt.market.disclosure")}</p>
        </>
      )}
      {tab === "requests" && (
        <Section title={t("mt.market.requests")}>
          <Rows query={inquiries} empty={t("mt.empty")} render={(r) => (
            <div className="space-y-2">
              <p><bdi className="font-medium">{nameOf(r.agency, ar)}</bdi> · {status(r.status)}</p>
              {r.quotations.map((q) => (
                <div key={q.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
                  <span>{money(q.totalMinor, q.currency, ar)} · {status(q.status)} · {when(q.validUntil, ar)}</span>
                  {q.status === "ISSUED" && <ActionButton variant="default" testId={`mt-accept-${q.id}`} path={`${MT}/quotations/${q.id}/accept`}>{t("mt.market.accept")}</ActionButton>}
                  {q.status === "ISSUED" && <ActionButton testId={`mt-reject-${q.id}`} path={`${MT}/quotations/${q.id}/reject`}>{t("mt.reject")}</ActionButton>}
                </div>
              ))}
              {r.status !== "CANCELLED" && <PatientDocuments inquiryId={r.id} />}
              {(r.status === "OPEN" || r.status === "QUOTED") && <ActionButton path={`${MT}/inquiries/${r.id}/cancel`}>{t("mt.market.cancel")}</ActionButton>}
            </div>
          )} />
          <p className="text-xs text-muted-foreground">{t("mt.market.acceptNote")}</p>
        </Section>
      )}
      {tab === "trips" && (
        <>
        <PatientCoordination />
        <Section title={t("mt.market.trips")}>
          <Rows query={trips} empty={t("mt.empty")} render={(r) => (
            <div className="space-y-2">
              <p><bdi className="font-medium">{r.reference}</bdi> · {t("mt.market.responsible")}: <bdi>{nameOf(r.responsibleAgency, ar)}</bdi> (<bdi dir="ltr">{r.responsibleAgency.supportContact}</bdi>)</p>
              <ol className="space-y-1">
                {r.itinerary.map((i) => <li key={i.id}>{when(i.startsAt, ar)} · <bdi>{i.title}</bdi> · {status(i.status)}{i.atRisk ? ` · ${t("mt.atRisk")}` : ""}</li>)}
              </ol>
              {(r.status === "COMPLETED" || r.status === "CLOSED") && <Button asChild size="sm" variant="outline"><Link to={`/rate/travel/${r.id}`}>{t("mt.reviews.rate")}</Link></Button>}
            </div>
          )} />
        </Section>
        </>
      )}
    </div>
  );
}

export default function PackagesPage() {
  return <FeatureGate flag="kiorly.surgical_travel"><Body /></FeatureGate>;
}
