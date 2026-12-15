import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ClipboardList, ShieldCheck } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useClaimCode, useLabOrders } from "@/api/diagnostics";
import { Button, buttonVariants } from "@/components/ui/button";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/** `/lab/orders`: electronic lab orders from a Kiorly video-visit doctor or an outside doctor (ADR-103). The patient chooses the lab; nothing is booked or charged automatically. */
export default function LabOrdersPage() {
  const { t, i18n } = useTranslation(); const lang = i18n.language;
  const q = useLabOrders(); const claim = useClaimCode();
  const off = q.error instanceof ApiError && q.error.isFeatureDisabled;
  return (
    <div className="container max-w-3xl space-y-6 py-8" data-testid="lab-orders-page">
      <meta name="robots" content="noindex" />
      <PageHeader title={t("dx.orders.title")} hint={t("dx.orders.hint")} icon={<ClipboardList />} />
      {q.isLoading ? <CardSkeleton rows={2} /> : off ? <UnavailableState featureKey="kiorex.lab_orders" awaiting={(q.error as ApiError).isAwaitingApproval} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          {(q.data ?? []).length === 0 ? <EmptyState title={t("dx.orders.none")} icon={<ClipboardList />} /> : (
            <ul className="space-y-4">{q.data!.map((o) => (
              <li key={o.id} className="kx-card space-y-3 p-5" data-testid="lab-order" data-status={o.status}>
                <div className="flex flex-wrap items-center justify-between gap-2"><StatusChip tone={o.status === "ISSUED" ? "success" : o.status === "FULFILLED" ? "info" : "neutral"}>{t(`dx.orders.status.${o.status}`)}</StatusChip><span className="text-xs text-muted-foreground" dir="ltr">{o.labOrderId}</span></div>
                <ul className="text-sm">{o.tests.map((x) => <li key={x.code} className="py-0.5"><bdi>{lang.startsWith("ar") ? x.nameAr ?? x.nameEn : x.nameEn}</bdi>{x.fasting ? ` (${t("dx.orders.fasting")})` : ""}</li>)}</ul>
                <p className="flex items-center gap-2 text-sm text-muted-foreground">{o.prescriber.licenceVerified && <ShieldCheck className="h-4 w-4 text-success" aria-label={t("dx.orders.verifiedDoctor")} />}{t("dx.orders.by", { name: (lang.startsWith("ar") ? o.prescriber.nameAr : o.prescriber.name) ?? o.prescriber.name ?? "" })}{o.validUntil ? ` · ${t("dx.orders.validUntil", { date: formatDate(o.validUntil, lang) })}` : ""}</p>
                <div className="flex flex-wrap gap-2">
                  {o.status === "ISSUED" && <Link to={`/lab/compare?orderId=${o.id}`} className={cn(buttonVariants(), "min-h-11")} data-testid="order-compare">{t("dx.orders.compare")}</Link>}
                  {o.bookingId && <Link to={`/lab/bookings/${o.bookingId}`} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>{t("dx.orders.track")}</Link>}
                  {o.status === "FULFILLED" && o.followUp && <Link to={o.followUp.path} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")} data-testid="order-followup">{t("dx.orders.followUp")}</Link>}
                </div>
              </li>))}</ul>
          )}
          <section className="kx-card space-y-2 p-5" aria-labelledby="claim-h">
            <h2 id="claim-h" className="text-lg">{t("dx.orders.claim")}</h2>
            <Button variant="outline" className="min-h-11" disabled={claim.isPending} onClick={() => claim.mutate()} data-testid="claim-code">{t("dx.orders.claim")}</Button>
            {claim.data && <><p className="text-sm text-muted-foreground">{t("dx.orders.claimHint", { hours: claim.data.expiresInHours })}</p><p className="select-all break-all rounded-lg bg-muted p-3 font-mono text-xs" dir="ltr" data-testid="claim-value">{claim.data.code}</p></>}
          </section>
        </>
      )}
    </div>
  );
}
