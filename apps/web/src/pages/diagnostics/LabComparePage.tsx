import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { BadgeCheck, Building2, Clock, Home, Scale, ShieldQuestion } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useLabCompare, type CompareLab } from "@/api/diagnostics";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, Row, StatusChip } from "@/components/kit";
import { useFeature } from "@/hooks/useFeature";
import { formatDate, formatMinor } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * `/lab/compare`: the same tests at different labs (ADR-101). Total transparent cost, turnaround, distance and declared hours; accreditation ONLY when a verified,
 * unexpired facility record exists, otherwise the plain words "not verified". The order never depends on commission and the page says so.
 */
function LabCard({ l, lang, t, first }: { l: CompareLab; lang: string; t: TFunction; first?: boolean }) {
  const a = l.accreditation;
  return (
    <article className={cn("kx-card space-y-3 p-5", first && "ring-1 ring-primary/40")} data-testid="compare-lab" data-lab={l.labId} aria-labelledby={`cl-${l.labId}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={`cl-${l.labId}`} className="text-lg"><bdi>{l.name}</bdi></h3>
        {l.rank !== undefined && <StatusChip tone={first ? "success" : "neutral"}>#{l.rank}</StatusChip>}
      </div>
      {l.reasons && <ul className="flex flex-wrap gap-1.5 text-xs" aria-label="why">{l.reasons.map((r) => <li key={r}><StatusChip tone="info" dot={false}>{t(`dx.compare.why.${r}`)}</StatusChip></li>)}</ul>}
      {l.totalMinor !== undefined && (
        <dl className="border-y py-2" data-testid="compare-cost">
          <Row label={t("dx.compare.testsCost")}>{formatMinor(l.testsMinor ?? 0, lang)}</Row>
          {(l.collectionFeeMinor ?? 0) > 0 && <Row label={t("dx.compare.collectionFee")}>{formatMinor(l.collectionFeeMinor ?? 0, lang)}</Row>}
          <Row label={t("dx.compare.total")} strong>{formatMinor(l.totalMinor, lang)}</Row>
        </dl>
      )}
      <ul className="space-y-1.5 text-sm">
        <li className="flex items-center gap-2"><Clock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />{t("dx.compare.tat")}: {l.turnaroundHours != null ? t("dx.compare.hours", { count: l.turnaroundHours }) : t("dx.compare.tatUnknown")}</li>
        <li className="flex items-center gap-2"><Building2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />{l.distanceKm != null ? t("dx.compare.distance", { km: l.distanceKm }) : t("dx.compare.distanceUnknown")}</li>
        <li className="flex items-center gap-2"><Home className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />{l.homeCollection ? t("dx.compare.homeYes") : t("dx.compare.homeNo")}</li>
        <li className="text-muted-foreground" data-testid="compare-hours">{l.hours.openNow === null ? t("dx.compare.hoursUnknown") : `${t("dx.compare.hoursDeclared")}: ${l.hours.openNow ? t("dx.compare.open") : t("dx.compare.closed")}`}</li>
      </ul>
      {a.status === "VERIFIED"
        ? <p className="flex items-start gap-2 text-sm" data-testid="compare-accredited"><BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />{t("dx.compare.accredited", { body: a.body, date: formatDate(a.validUntil, lang) })}</p>
        : <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="compare-not-verified"><ShieldQuestion className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("dx.compare.notVerified")}. {t(`dx.compare.reason.${a.reason}`, { defaultValue: "" })}</span></p>}
      <p className="text-xs text-muted-foreground">{t("dx.compare.rating")}</p>
      {l.missing && <p className="text-sm" data-testid="compare-missing">{t("dx.compare.missing", { codes: l.missing.join(", ") })}</p>}
      {l.rank !== undefined && <Link to={`/lab?labId=${encodeURIComponent(l.labId)}&tests=${encodeURIComponent(l.tests.map((x) => x.code).join(","))}`} className={cn(buttonVariants({ variant: first ? "default" : "outline" }), "min-h-11 w-full")} data-testid="compare-choose">{t("dx.compare.choose")}</Link>}
    </article>
  );
}

export default function LabComparePage() {
  const { t, i18n } = useTranslation(); const lang = i18n.language;
  const feat = useFeature("kiorly.lab_compare");
  const [sp, setSp] = useSearchParams();
  const orderId = sp.get("orderId") ?? undefined;
  const [text, setText] = useState(sp.get("tests") ?? "");
  const [home, setHome] = useState(sp.get("home") === "1");
  const tests = (sp.get("tests") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const cmp = useLabCompare({ tests, orderId, home, enabled: feat.enabled });
  const off = cmp.error instanceof ApiError && cmp.error.isFeatureDisabled;
  const run = (e: React.FormEvent) => { e.preventDefault(); const n = new URLSearchParams(); const list = text.split(/[,\s]+/).filter(Boolean).join(","); if (list) n.set("tests", list); if (home) n.set("home", "1"); setSp(n); };
  const d = cmp.data;
  return (
    <div className="container max-w-4xl space-y-6 py-8" data-testid="compare-page">
      <meta name="robots" content="noindex" />
      <PageHeader title={t("dx.compare.title")} hint={t("dx.compare.hint")} icon={<Scale />} />
      {!feat.enabled || off ? <UnavailableState featureKey="kiorly.lab_compare" awaiting={feat.awaiting} /> : (
        <>
          {orderId ? <p className="kx-card p-4 text-sm" data-testid="compare-from-order">{t("dx.compare.fromOrder")}</p> : (
            <form className="kx-card flex flex-wrap items-end gap-3 p-4" onSubmit={run} role="search">
              <div className="min-w-48 flex-1 space-y-1"><Label htmlFor="cmp-tests">{t("dx.compare.tests")}</Label><Input id="cmp-tests" dir="ltr" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("dx.compare.testsPlaceholder")} data-testid="compare-input" /></div>
              <label className="flex min-h-11 items-center gap-2 text-sm"><Checkbox checked={home} onCheckedChange={(v) => setHome(v === true)} />{t("dx.compare.home")}</label>
              <Button type="submit" className="min-h-11" data-testid="compare-go">{t("dx.compare.go")}</Button>
            </form>
          )}
          <p className="text-xs text-muted-foreground" data-testid="compare-rank-note">{t("dx.compare.rankNote")}</p>
          {cmp.isLoading ? <CardSkeleton rows={2} /> : cmp.error ? <ErrorState error={cmp.error} onRetry={() => void cmp.refetch()} /> : !d ? null : (
            <>
              {d.ranked.length === 0 ? <EmptyState title={t("dx.compare.none")} icon={<Scale />} /> : <div className="grid gap-4 md:grid-cols-2">{d.ranked.map((l, i) => <LabCard key={l.labId} l={l} lang={lang} t={t} first={i === 0} />)}</div>}
              {d.split.reason !== "NOT_NEEDED" && <p role="note" className="rounded-xl border bg-card p-3 text-sm" data-testid="compare-split">{t(`dx.compare.split.${d.split.reason}`)}</p>}
              {d.partial.length > 0 && (<section className="space-y-3" aria-labelledby="cmp-partial"><h2 id="cmp-partial" className="text-lg">{t("dx.compare.partialTitle")}</h2><div className="grid gap-4 md:grid-cols-2">{d.partial.map((l) => <LabCard key={l.labId} l={l} lang={lang} t={t} />)}</div></section>)}
            </>
          )}
        </>
      )}
    </div>
  );
}
