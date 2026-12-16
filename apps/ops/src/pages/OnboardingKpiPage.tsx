import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Activity, Clock3, Gauge, LineChart } from "lucide-react";
import { CardSkeleton, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatCard, StatusChip } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { SEGMENTS, useFunnel, useLiveGauges, type Dist, type Kpis, type Segment } from "@/api/onboardingKpis";
import { cn } from "@/lib/utils";

const WINDOWS = ["30", "90", "365"] as const;
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const pctText = (v: number | null) => (v === null ? "—" : `${v}%`);

/** A horizontal bar with its number: readable without colour, labelled for screen readers. */
function Bar({ label, value, max, tone = "brand", hint }: { label: string; value: number | null; max: number; tone?: "brand" | "warn" | "muted"; hint?: string }) {
  const w = value === null || max <= 0 ? 0 : Math.max(2, Math.round((value / max) * 100));
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3 text-sm"><span className="font-medium">{label}</span><span className="kx-label-num tabular-nums text-muted-foreground" dir="ltr">{value ?? "—"}{hint ? ` · ${hint}` : ""}</span></div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`${label}: ${value ?? "—"}`}>
        <div className={cn("h-full rounded-full", tone === "brand" && "bg-primary", tone === "warn" && "bg-amber-500", tone === "muted" && "bg-muted-foreground/40")} style={{ width: `${w}%` }} />
      </div>
    </div>
  );
}

function TimeCard({ label, d }: { label: string; d: Dist }) {
  const { t } = useTranslation();
  return <StatCard label={label} icon={<Clock3 />} value={d.medianHours === null ? "—" : t("obk.hours", { v: d.medianHours })} hint={d.suppressed ? t("obk.time.few", { n: d.n }) : d.p90Hours !== null ? t("obk.time.p90", { v: d.p90Hours }) : undefined} />;
}

function Live() {
  const { t } = useTranslation();
  const q = useLiveGauges();
  if (!q.data) return null;
  const g = q.data;
  return (
    <section aria-labelledby="obk-live-h" className="space-y-3" data-testid="obk-live">
      <h2 id="obk-live-h" className="flex items-center gap-2 text-base font-semibold"><Activity className="h-4 w-4" aria-hidden="true" />{t("obk.live")}</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label={t("obk.liveQueue")} value={g.manualReviewQueue} />
        <StatCard label={t("obk.liveOldest")} value={t("obk.hours", { v: Math.round(g.manualReviewOldestAgeSeconds / 360) / 10 })} tone={g.manualReviewOldestAgeSeconds > 48 * 3600 ? "warn" : undefined} />
        <StatCard label={t("obk.liveStalled")} value={g.stalled} tone={g.stalled > 0 ? "warn" : undefined} />
        <StatCard label={t("obk.liveActivations")} value={g.activations24h} tone="ok" />
        <StatCard label={t("obk.liveFailures")} value={g.verificationFailures24h} />
        <StatCard label={t("obk.liveProvisioning")} value={g.provisioningFailures24h} tone={g.provisioningFailures24h > 0 ? "danger" : undefined} />
        <StatCard label={t("obk.liveFixture")} value={g.fixtureApplicationsOpen} />
      </div>
    </section>
  );
}

function SegmentTable({ seg, rows }: { seg: Segment; rows: Array<{ key: string; n: number | null; suppressed: boolean; kpis: Kpis | null }> }) {
  const { t } = useTranslation();
  return (
    <div className="kx-card overflow-x-auto" tabIndex={0} role="region" aria-label={`${t("obk.segments")}: ${t(`obk.seg.${seg}`)}`}>
      <table className="w-full text-sm" data-testid="obk-segments">
        <caption className="sr-only">{t("obk.segments")}: {t(`obk.seg.${seg}`)}</caption>
        <thead><tr className="border-b text-start text-xs text-muted-foreground">
          {(["segment", "n", "completion", "activation", "stp", "tta"] as const).map((c) => <th key={c} scope="col" className="px-3 py-2 text-start font-medium">{t(`obk.col.${c}`)}</th>)}
        </tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.key} className="border-b last:border-0">
            <th scope="row" className="px-3 py-2 text-start font-medium"><bdi>{r.key}</bdi></th>
            {r.suppressed || !r.kpis ? <td colSpan={5} className="px-3 py-2 text-muted-foreground">{t("obk.hidden")}</td> : (<>
              <td className="kx-label-num px-3 py-2">{r.n}</td>
              <td className="kx-label-num px-3 py-2">{pctText(r.kpis.completionRatePct)}</td>
              <td className="kx-label-num px-3 py-2">{r.kpis.activated}</td>
              <td className="kx-label-num px-3 py-2">{pctText(r.kpis.straightThroughRatePct)}</td>
              <td className="kx-label-num px-3 py-2">{r.kpis.timeToActivate.medianHours === null ? "—" : t("obk.hours", { v: r.kpis.timeToActivate.medianHours })}</td>
            </>)}
          </tr>))}</tbody>
      </table>
    </div>
  );
}

/** `/onboarding-kpis`: OB-19 onboarding funnel (aggregates only, small cells hidden) with live gauges. */
export default function OnboardingKpiPage() {
  const { t } = useTranslation();
  const [days, setDays] = useState<(typeof WINDOWS)[number]>("90");
  const [from, setFrom] = useState(() => daysAgo(90));
  const [seg, setSeg] = useState<Segment>("vertical");
  const [filter, setFilter] = useState<{ seg: Segment; value: string } | null>(null);
  const q = useFunnel({ from, ...(filter ? { [filter.seg]: filter.value } : {}) });
  const off = q.error instanceof ApiError && q.error.code === "FEATURE_DISABLED";
  const k = q.data?.totals;
  const max = k ? Math.max(k.started, 1) : 1;
  return (
    <div className="space-y-6" data-testid="ops-onboarding-kpis">
      <PageHeader title={t("obk.title")} hint={t("obk.hint", { n: q.data?.minCell ?? 5 })} icon={<LineChart />} />
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t("obk.window")}>
          <span className="text-sm text-muted-foreground">{t("obk.window")}</span>
          {WINDOWS.map((d) => <button key={d} type="button" role="radio" aria-checked={days === d} data-active={days === d} className="kx-chip min-h-10 px-3" onClick={() => { setDays(d); setFrom(daysAgo(Number(d))); }}>{t(`obk.days.${d}`)}</button>)}
        </div>
        {filter && <StatusChip tone="info">{t(`obk.seg.${filter.seg}`)}: <bdi>{filter.value}</bdi> <button type="button" className="ms-1 underline" onClick={() => setFilter(null)}>{t("obk.all")}</button></StatusChip>}
      </div>
      {q.isLoading ? <CardSkeleton rows={4} /> : off ? <UnavailableState featureKey="kiorly.onboarding_kpis" /> : q.error || !k ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (<>
        <section className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
          <div className="kx-card space-y-4 p-5" data-testid="obk-funnel">
            <h2 className="flex items-center gap-2 text-base font-semibold"><Gauge className="h-4 w-4" aria-hidden="true" />{t("obk.funnel")}</h2>
            {k.started === 0 ? <p className="text-sm text-muted-foreground">{t("obk.empty")}</p> : (<>
              <Bar label={t("obk.started")} value={k.started} max={max} />
              <Bar label={t("obk.completed")} value={k.completed} max={max} hint={pctText(k.completionRatePct)} />
              <Bar label={t("obk.activated")} value={k.activated} max={max} />
              <Bar label={t("obk.abandoned")} value={k.abandoned} max={max} tone="warn" hint={pctText(k.abandonmentRatePct)} />
            </>)}
          </div>
          <div className="kx-card space-y-3 p-5" data-testid="obk-dropoff">
            <h2 className="text-base font-semibold">{t("obk.dropOff")}</h2>
            {q.data!.dropOff.length === 0 ? <p className="text-sm text-muted-foreground">—</p> : q.data!.dropOff.map((d) => <Bar key={d.step} label={d.step} value={d.count} max={Math.max(...q.data!.dropOff.map((x) => x.count ?? 0), 1)} tone="muted" hint={d.suppressed ? t("obk.hidden") : undefined} />)}
          </div>
        </section>
        <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={t("obk.funnel")}>
          <TimeCard label={t("obk.time.register")} d={k.timeToRegister} />
          <TimeCard label={t("obk.time.verify")} d={k.timeToVerify} />
          <TimeCard label={t("obk.time.activate")} d={k.timeToActivate} />
          <TimeCard label={t("obk.time.firstValue")} d={k.timeToFirstValue} />
          <StatCard label={t("obk.rate.straightThrough")} value={pctText(k.straightThroughRatePct)} tone="ok" />
          <StatCard label={t("obk.rate.manual")} value={pctText(k.manualInterventionRatePct)} hint={`${t("obk.manualMinutes", { v: k.manualReviewMinutes.total })} · ${t("obk.decisions", { v: k.manualReviewMinutes.humanDecisions })}`} />
          <StatCard label={t("obk.rate.provisioning")} value={pctText(k.provisioning.successRatePct)} hint={`${k.provisioning.succeeded}/${k.provisioning.entered}`} />
          <StatCard label={t("obk.rate.marketplace")} value={pctText(k.marketplaceConversion.ratePct)} hint={`${k.marketplaceConversion.converted}/${k.marketplaceConversion.eligible}`} />
          <StatCard label={t("obk.failures")} value={k.verificationFailures} hint={q.data!.failuresByRequirement.slice(0, 3).map((f) => `${f.requirement} ${f.count}`).join(" · ") || undefined} />
          <StatCard label={t("obk.rate.renewal")} value={pctText(k.renewal.completionRatePct)} hint={`${k.renewal.renewed}/${k.renewal.lapsed}`} />
          <StatCard label={t("obk.staffActivation")} value={t("obk.na")} hint={q.data!.notAvailable.staffActivation} />
        </section>
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t("obk.segment")}>
            <h2 className="me-2 text-base font-semibold">{t("obk.segment")}</h2>
            {SEGMENTS.map((s) => <button key={s} type="button" role="radio" aria-checked={seg === s} data-active={seg === s} className="kx-chip min-h-10 px-3" onClick={() => setSeg(s)} data-testid={`obk-seg-${s}`}>{t(`obk.seg.${s}`)}</button>)}
          </div>
          <SegmentTable seg={seg} rows={q.data!.segments[seg]} />
          <div className="flex flex-wrap gap-2">{q.data!.segments[seg].filter((r) => !r.suppressed).map((r) => <button key={r.key} type="button" className="kx-chip min-h-9 px-3 text-xs" onClick={() => setFilter({ seg, value: r.key })}>{t("obk.filter")}: <bdi>{r.key}</bdi></button>)}</div>
        </section>
      </>)}
      {!off && <Live />}
    </div>
  );
}
