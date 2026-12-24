import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useLinkSiteRequest, usePatientSiteRequests, type PatientSiteRequest } from "@/api/patientSiteRequests";
import { PageHeader, StatusChip } from "@/components/kit";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { keepTicket, takeTicket } from "./ticket";

const tone = (s: string) => (s === "CONFIRMED" ? "success" : s === "DECLINED" || s === "CANCELLED" || s === "EXPIRED" ? "neutral" : "warning");

function Row({ r }: { r: PatientSiteRequest }) {
  const { t, i18n } = useTranslation();
  return (
    <li className="kx-card space-y-2 p-4" data-testid={`psr-row-${r.reference}`}>
      <div className="flex flex-wrap items-center gap-2">
        {r.available && r.request
          ? <StatusChip tone={tone(r.request)} data-testid="psr-state">{t(`psr.state.${r.request}`, { defaultValue: r.request })}</StatusChip>
          : <StatusChip tone="neutral" data-testid="psr-state">{t("psr.unavailable")}</StatusChip>}
        <span className="font-medium">{t(`psr.product.${r.product}`)}</span>
        {r.site && <bdi className="text-sm text-muted-foreground">{r.site}</bdi>}
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">{t("psr.reference")}</dt><dd><code dir="ltr" className="select-all break-all text-xs">{r.reference}</code></dd></div>
        <div><dt className="text-muted-foreground">{t("psr.sent")}</dt><dd>{formatDateTime(r.createdAt, i18n.language)}</dd></div>
        {r.startsAt && <div><dt className="text-muted-foreground">{t("psr.startsAt")}</dt><dd>{formatDateTime(r.startsAt, i18n.language)}</dd></div>}
      </dl>
      {r.payment === "PENDING" && <p className="text-sm text-muted-foreground">{t("psr.paymentPending")}</p>}
    </li>
  );
}

/** A patient's requests sent from provider websites. The server decides what belongs to this account. */
export default function MySiteRequestsPage() {
  const { t } = useTranslation();
  const q = usePatientSiteRequests();
  const link = useLinkSiteRequest();
  const started = useRef(false);
  const { mutate } = link;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const ticket = takeTicket();
    // an unverified phone does not use up the ticket on the server, so it is kept for another try
    if (ticket) mutate(ticket, { onError: (e) => { if (e instanceof ApiError && e.code === "PHONE_VERIFICATION_REQUIRED") keepTicket(ticket); } });
  }, [mutate]);

  const off = q.error instanceof ApiError && (q.error.isFeatureDisabled || q.error.status === 404);
  const linkError = link.error instanceof ApiError ? t(`psr.err.${link.error.code}`, { defaultValue: t("psr.err.default") }) : link.error ? t("psr.err.default") : null;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t("psr.title")} hint={t("psr.hint")} icon={<Inbox />} />
      {link.isSuccess && <p role="status" className="text-sm" data-testid="psr-linked">{t("psr.linked")}</p>}
      {linkError && <p role="alert" className="text-sm text-destructive" data-testid="psr-link-error">{linkError}</p>}
      {off ? <EmptyState title={t("psr.title")} hint={t("psr.disabled")} />
        : q.isLoading ? <CardSkeleton rows={3} />
        : q.error || !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        : !q.data.items.length ? <EmptyState title={t("psr.title")} hint={t("psr.empty")} />
        : (
          <>
            <Button size="sm" variant="outline" onClick={() => void q.refetch()} disabled={q.isFetching}>{t("psr.refresh")}</Button>
            <ul className="space-y-3">{q.data.items.map((r) => <Row key={`${r.product}:${r.reference}`} r={r} />)}</ul>
          </>
        )}
    </div>
  );
}
