import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Download, FileText, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ApiError } from "@/api/errors";
import { downloadPdf, useToken, useWalletReport, type WalletResult } from "@/api/diagnostics";
import { Button } from "@/components/ui/button";
import { CardSkeleton, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { formatDate, formatNumber } from "@/lib/format";

/** The original value, unit, interval and method exactly as the lab released them. A converted copy (if the unit family is known) is shown beneath, never instead. */
export function ResultsTable({ results, lang }: { results: WalletResult[]; lang: string }) {
  const { t } = useTranslation();
  return (
    <div className="overflow-x-auto" data-testid="results-table">
      <table className="w-full min-w-[34rem] text-sm">
        <thead><tr className="border-b text-start text-xs text-muted-foreground">{["analyte", "result", "unit", "interval", "method"].map((k) => <th key={k} scope="col" className="py-2 pe-3 text-start font-medium">{t(`dx.wallet.${k}`)}</th>)}</tr></thead>
        <tbody>{results.map((r, i) => (
          <tr key={i} className="border-b align-top" data-testid="result-row">
            <th scope="row" className="py-2 pe-3 text-start font-medium"><bdi>{r.analyteName}</bdi>{r.flag && r.flag !== "NORMAL" ? <StatusChip tone={r.flag.startsWith("CRITICAL") ? "danger" : "warning"} className="ms-2">{r.flag}</StatusChip> : null}</th>
            <td className="py-2 pe-3 tabular-nums" dir="ltr">{String(r.value)}{r.normalised && r.unit && r.normalised.unit !== r.unit ? <div className="text-xs text-muted-foreground">{t("dx.wallet.converted", { value: formatNumber(r.normalised.value, lang, 4), unit: r.normalised.unit })}</div> : null}</td>
            <td className="py-2 pe-3" dir="ltr">{r.unit ?? ""}</td>
            <td className="py-2 pe-3 tabular-nums" dir="ltr">{r.refText ?? (r.refLow != null || r.refHigh != null ? `${r.refLow ?? ""} - ${r.refHigh ?? ""}` : "")}</td>
            <td className="py-2 pe-3"><bdi>{r.method ?? ""}</bdi></td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

export default function WalletReportPage() {
  const { t, i18n } = useTranslation(); const lang = i18n.language; const { id = "" } = useParams(); const [sp] = useSearchParams();
  const profile = { dependantId: sp.get("dependantId") ?? undefined, ownerSub: sp.get("ownerSub") ?? undefined };
  const q = useWalletReport(id, profile); const token = useToken();
  const off = q.error instanceof ApiError && q.error.isFeatureDisabled; const r = q.data;
  const pdf = () => downloadPdf(token, id, lang, profile).catch((e) => toast.error(e instanceof ApiError && e.code === "RECORD_WITHDRAWN" ? t("dx.wallet.errors.RECORD_WITHDRAWN") : t("dx.wallet.errors.generic")));
  return (
    <div className="container max-w-3xl space-y-6 py-8" data-testid="wallet-report-page">
      <meta name="robots" content="noindex" />
      <Link to="/wallet" className="inline-flex min-h-11 items-center gap-1 text-sm text-primary"><ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />{t("dx.wallet.back")}</Link>
      {q.isLoading ? <CardSkeleton rows={2} /> : off ? <UnavailableState featureKey="kiorly.diagnostic_wallet" awaiting={(q.error as ApiError).isAwaitingApproval} /> : !r ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          <PageHeader title={r.title ?? t("dx.wallet.title")} icon={<FileText />} badge={<StatusChip tone={r.withdrawn ? "danger" : r.verifyStatus === "VERIFIED" ? "success" : "warning"} data-testid="verify-chip">{r.withdrawn ? t("dx.wallet.withdrawn") : r.verifyStatus === "VERIFIED" ? t("dx.wallet.verified") : t("dx.wallet.unverified")}</StatusChip>} />
          {r.withdrawn && <p role="alert" className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/5 p-3 text-sm" data-testid="withdrawn-banner"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("dx.wallet.withdrawnHint", { reason: t(`dx.wallet.reason.${r.withdrawnReason ?? "OTHER"}`) })}</p>}
          {r.kind === "UPLOAD" && <p role="note" className="rounded-xl border border-dashed border-warning/60 bg-warning-soft p-3 text-sm" data-testid="unverified-note">{t("dx.wallet.unverifiedNote")}</p>}
          {r.performingLab && <p className="text-sm text-muted-foreground">{t("dx.wallet.provenance", { lab: r.performingLab.branch ? `${r.performingLab.name} (${r.performingLab.branch})` : r.performingLab.name })} · {r.collectedAt ? formatDate(r.collectedAt, lang) : ""} · {t("dx.wallet.version", { n: r.reportVersion ?? 1 })}</p>}
          {!r.withdrawn && r.results.length > 0 && <section className="kx-card p-5"><ResultsTable results={r.results} lang={lang} /></section>}
          {r.verification.status === "VERIFIED" && <p className="flex items-start gap-2 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("dx.wallet.integrity", { ref: r.verification.verifyRef ?? "-" })}</p>}
          {!r.withdrawn && r.kind === "LAB_STRUCTURED" && <div className="flex flex-wrap gap-2"><Button className="min-h-11" onClick={() => void pdf()} data-testid="pdf-download"><Download aria-hidden="true" />{t("dx.wallet.pdf")}</Button></div>}
        </>
      )}
    </div>
  );
}
