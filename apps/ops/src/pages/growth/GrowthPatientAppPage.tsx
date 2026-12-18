import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppGrowth, type AppGrowthView, type AppMetricDto } from "@/api/appGrowth";
import { ApiError } from "@/api/errors";
import { StatusChip } from "@/components/kit";
import { CardSkeleton, ErrorState } from "@/components/states";
import { DaysSelect, GrowthPage, MarketSelect, Section, selectCls, useGrowthMarket } from "@/components/growth/GrowthPage";
import { fmtN, fmtPct } from "@/lib/growthFormat";

const VIEWS: AppGrowthView[] = ["COMMERCIAL", "TEST_SYNTHETIC"];
const TONE = { HIGH: "success", PARTIAL: "warning", NONE: "neutral" } as const;

function Value({ m, k }: { m: AppMetricDto; k: number }) {
  const { t } = useTranslation();
  if (m.status === "SUPPRESSED") return <span data-testid={`pag-${m.id}`} title={m.reason}>{t("growth.patientApp.metrics.suppressed", { k })}</span>;
  if (m.status === "UNAVAILABLE" || m.value === null) return <span data-testid={`pag-${m.id}`} title={m.reason}>{t("growth.patientApp.metrics.unavailable")}</span>;
  if (m.unit === "RATE") return <span data-testid={`pag-${m.id}`}>{fmtPct(m.value * 100, 1)}</span>;
  return <span data-testid={`pag-${m.id}`}>{fmtN(m.value)}</span>;
}

/** PASSPORT V3 g5 s11: the Control Center view "Patient App & Marketplace Growth". Aggregates only; the server suppresses small cells and states exclusions and attribution confidence. */
export default function PatientAppGrowthPage() {
  const { t } = useTranslation(); const g = useGrowthMarket();
  const [view, setView] = useState<AppGrowthView>("COMMERCIAL"); const [days, setDays] = useState(30);
  const q = useAppGrowth({ view, days, market: g.show ? g.market : undefined });
  const off = q.error instanceof ApiError && q.error.status === 403;
  const label = (id: string, fallback: string) => t(`growth.patientApp.metric.${id}`, { defaultValue: fallback });
  return (
    <GrowthPage section="patient-app" toolbar={<>
      <MarketSelect g={g} /><DaysSelect value={days} onChange={setDays} />
      <label className="flex items-center gap-2 text-sm"><span className="text-muted-foreground">{t("growth.patientApp.view.label")}</span>
        <select className={selectCls} value={view} onChange={(e) => setView(e.target.value as AppGrowthView)} data-testid="pag-view">{VIEWS.map((v) => <option key={v} value={v}>{t(`growth.patientApp.view.${v}`)}</option>)}</select></label>
    </>}>
      {q.isLoading ? <CardSkeleton rows={3} /> : off ? <p role="status" className="text-sm text-muted-foreground" data-testid="pag-disabled">{t("growth.patientApp.disabled")}</p>
        : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data && (() => {
          const d = q.data; const k = d.minCell;
          return (
            <div className="space-y-4">
              {d.view === "TEST_SYNTHETIC" && <StatusChip tone="warning" data-testid="pag-test-label">{t("growth.patientApp.view.TEST_SYNTHETIC")}</StatusChip>}
              <Section title={t("growth.patientApp.attribution.title")} id="pag-attr" hint={t("growth.patientApp.attribution.note")}>
                <p className="flex flex-wrap items-center gap-3 text-sm"><StatusChip tone={TONE[d.attribution.confidence]} data-testid="pag-confidence">{t(`growth.patientApp.attribution.${d.attribution.confidence}`)}</StatusChip>
                  <span>{t("growth.patientApp.attribution.attributed")}: <b>{fmtN(d.attribution.attributedFirstOpens)}</b></span><span>{t("growth.patientApp.attribution.unattributed")}: <b>{fmtN(d.attribution.unattributedFirstOpens)}</b></span></p>
              </Section>
              <Section title={t("growth.patientApp.funnel.title")} id="pag-funnel">
                <table className="w-full text-sm" data-testid="pag-funnel"><caption className="sr-only">{t("growth.patientApp.funnel.title")}</caption>
                  <thead><tr><th scope="col" className="py-1 text-start">{t("growth.patientApp.funnel.step")}</th><th scope="col" className="py-1 text-end">{t("growth.patientApp.funnel.value")}</th></tr></thead>
                  <tbody>{d.funnel.map((f) => <tr key={f.key} className="border-t"><th scope="row" className="py-1 text-start font-normal">{t(`growth.patientApp.step.${f.key}`, { defaultValue: f.key })}</th>
                    <td className="py-1 text-end" data-testid={`pag-step-${f.key}`}>{f.suppressed || f.value === null ? t("growth.patientApp.metrics.suppressed", { k }) : fmtN(f.value)}</td></tr>)}</tbody></table>
              </Section>
              <Section title={t("growth.patientApp.metrics.title")} id="pag-metrics">
                <table className="w-full text-sm" data-testid="pag-metrics"><caption className="sr-only">{t("growth.patientApp.metrics.title")}</caption>
                  <thead><tr><th scope="col" className="py-1 text-start">{t("growth.patientApp.metrics.metric")}</th><th scope="col" className="py-1 text-end">{t("growth.patientApp.metrics.value")}</th><th scope="col" className="py-1 text-start ps-4">{t("growth.patientApp.metrics.basis")}</th></tr></thead>
                  <tbody>{d.metrics.map((m) => <tr key={m.id} className="border-t align-top"><th scope="row" className="py-1 text-start font-normal">{label(m.id, m.label)}</th>
                    <td className="py-1 text-end"><Value m={m} k={k} />{m.ci95 && <div className="text-xs text-muted-foreground">{t("growth.patientApp.metrics.ci", { low: fmtPct(m.ci95.low * 100, 0), high: fmtPct(m.ci95.high * 100, 0) })}</div>}</td>
                    <td className="py-1 ps-4 text-xs text-muted-foreground"><span dir="ltr" className="inline-block">{m.formula}</span>{m.reason && <div>{m.reason}</div>}{m.note && <div>{m.note}</div>}</td></tr>)}</tbody></table>
              </Section>
              <div className="grid gap-4 md:grid-cols-2">
                <Section title={t("growth.patientApp.exclusions.title")} id="pag-excl">
                  <dl className="grid grid-cols-2 gap-1 text-sm" data-testid="pag-exclusions">
                    {([["synthetic", d.exclusions.synthetic], ["staff", d.exclusions.staff], ["duplicates", d.exclusions.duplicates], ["cancelled", d.exclusions.cancelledBookings], ["consent", d.exclusions.consentDropped]] as const).map(([key, n]) => <div key={key} className="contents"><dt>{t(`growth.patientApp.exclusions.${key}`)}</dt><dd className="text-end">{fmtN(n)}</dd></div>)}
                  </dl>
                </Section>
                <Section title={t("growth.patientApp.comparator.title")} id="pag-cmp">
                  <p className="text-sm" data-testid="pag-comparator">{t(`growth.patientApp.comparator.${d.comparator.state}`)}</p>
                  <p className="text-xs text-muted-foreground">{t("growth.patientApp.comparator.state", { t: fmtN(d.comparator.treated), h: fmtN(d.comparator.holdout) })}</p>
                </Section>
              </div>
              <p className="text-xs text-muted-foreground" data-testid="pag-footer">{t("growth.patientApp.footer.forecast")}</p>
            </div>);
        })()}
    </GrowthPage>
  );
}
