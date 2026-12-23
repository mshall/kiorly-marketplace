import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";
import { ApiError } from "@/api/errors";
import { useSiteRequestAction, useSiteRequests, type SiteRequest, type StaffAction } from "@/api/siteRequests";
import { useMyOrganizations } from "@/api/websiteDomains";
import { FormField, PageHeader, StatusChip } from "@/components/kit";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { ProNav, useNamed } from "@/features/professional/shared";
import { selectCls } from "@/features/my-website/shared";
import { formatDateTime } from "@/lib/format";

const tone = (s: string) => (s === "CONFIRMED" ? "success" : s === "DECLINED" || s === "CANCELLED" || s === "EXPIRED" ? "neutral" : "warning");
/** Ending a request asks twice. */
const ENDS: readonly StaffAction[] = ["DECLINE", "CANCEL"];

function Row({ r }: { r: SiteRequest }) {
  const { t, i18n } = useTranslation();
  const act = useSiteRequestAction();
  const [confirming, setConfirming] = useState<StaffAction | null>(null);
  // one key per staff decision: a retry after a lost answer reuses it, so nothing happens twice
  const keys = useRef(new Map<StaffAction, string>());
  const run = (action: StaffAction) => {
    const idempotencyKey = keys.current.get(action) ?? crypto.randomUUID();
    keys.current.set(action, idempotencyKey);
    setConfirming(null);
    act.mutate({ row: r, action, idempotencyKey }, { onSuccess: () => keys.current.delete(action) });
  };
  const when = (v: string) => formatDateTime(v, i18n.language);
  const error = act.error instanceof ApiError ? t(`swl.err.${act.error.code}`, { defaultValue: t("swl.err.default") }) : act.error ? t("swl.err.default") : null;
  return (
    <li className="kx-card space-y-2 p-4" data-testid={`sr-row-${r.requestId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip tone={tone(r.request)} data-testid="sr-state">{t(`swl.state.${r.request}`, { defaultValue: r.request })}</StatusChip>
        <span className="font-medium">{t(`swl.product.${r.product}`)}</span>
        <span className="text-sm text-muted-foreground">{t(`swl.kind.${r.kind}`, { defaultValue: r.kind })}</span>
        {r.payment !== "NOT_REQUIRED" && <span className="text-sm text-muted-foreground">{t(`swl.payment.${r.payment}`, { defaultValue: r.payment })}</span>}
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">{t("swl.requestId")}</dt><dd><code dir="ltr" className="select-all break-all text-xs">{r.requestId}</code></dd></div>
        <div><dt className="text-muted-foreground">{t("swl.correlationId")}</dt><dd><code dir="ltr" className="select-all break-all text-xs">{r.correlationId}</code></dd></div>
        <div><dt className="text-muted-foreground">{t("swl.received")}</dt><dd>{when(r.createdAt)}</dd></div>
        {r.startsAt && <div><dt className="text-muted-foreground">{t("swl.startsAt")}</dt><dd>{when(r.startsAt)}</dd></div>}
        {r.holdExpiresAt && <div><dt className="text-muted-foreground">{t("swl.holdUntil")}</dt><dd data-testid="sr-hold">{when(r.holdExpiresAt)}</dd></div>}
      </dl>
      {r.note && <p className="text-sm text-muted-foreground">{t(`swl.note.${r.note}`, { defaultValue: "" })}</p>}
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{t(`swl.ask.${confirming}`)}</span>
          <Button size="sm" variant="destructive" onClick={() => run(confirming)} data-testid="sr-yes">{t(`swl.action.${confirming}`)}</Button>
          <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>{t("swl.back")}</Button>
        </div>
      ) : r.actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {r.actions.map((a) => <Button key={a} size="sm" variant={a === "CONFIRM" ? "default" : "outline"} disabled={act.isPending} onClick={() => (ENDS.includes(a) ? setConfirming(a) : run(a))} data-testid={`sr-${a}`}>{t(`swl.action.${a}`)}</Button>)}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </li>
  );
}

function List({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation();
  const [product, setProduct] = useState("");
  const q = useSiteRequests(organizationId, product);
  // 404: the provider service that answers here has not been released with this page yet
  if (q.error instanceof ApiError && (q.error.isFeatureDisabled || q.error.status === 404)) return <EmptyState title={t("swl.title")} hint={t("swl.disabled")} />;
  if (q.error instanceof ApiError && q.error.status === 403) return <EmptyState title={t("swl.title")} hint={t("swl.noAccess")} />;
  const notHere = q.data?.products.filter((p) => p.support === "NOT_AVAILABLE").map((p) => t(`swl.product.${p.product}`)) ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <FormField label={t("swl.filter")}>
          <select className={selectCls} value={product} onChange={(e) => setProduct(e.target.value)} data-testid="sr-product">
            <option value="">{t("swl.all")}</option>
            {(q.data?.products ?? []).filter((p) => p.support !== "NOT_AVAILABLE").map((p) => <option key={p.product} value={p.product}>{t(`swl.product.${p.product}`)}</option>)}
          </select>
        </FormField>
        <Button size="sm" variant="outline" onClick={() => void q.refetch()} disabled={q.isFetching}>{t("swl.refresh")}</Button>
      </div>
      {notHere.length > 0 && <p className="text-sm text-muted-foreground">{t("swl.notAvailable", { products: notHere.join(", ") })}</p>}
      {!!q.data?.unavailable.length && <p role="alert" className="text-sm text-destructive">{t("swl.unavailable", { products: q.data.unavailable.map((p) => t(`swl.product.${p}`)).join(", ") })}</p>}
      {q.isLoading ? <CardSkeleton rows={3} /> : q.error || !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data.items.length ? <EmptyState title={t("swl.title")} hint={t("swl.empty")} /> : (
        <ul className="space-y-3">{q.data.items.map((r) => <Row key={`${r.siteId}:${r.requestId}`} r={r} />)}</ul>
      )}
    </div>
  );
}

/** Business -> Website requests: what patients sent from the provider website. The server decides who sees what and which action is allowed. */
export default function SiteRequestsPage() {
  const { t } = useTranslation(); const named = useNamed();
  const orgs = useMyOrganizations(); const [chosen, setChosen] = useState("");
  const list = orgs.data?.organizations; const orgId = chosen || list?.[0]?.id || "";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t("swl.title")} hint={t("swl.hint")} icon={<Inbox />} />
      <ProNav />
      {orgs.isLoading ? <CardSkeleton rows={2} /> : orgs.error ? <ErrorState error={orgs.error} onRetry={() => void orgs.refetch()} /> : !list?.length ? <EmptyState title={t("swl.title")} hint={t("swl.noAccess")} /> : (
        <>
          {list.length > 1 && <FormField label={t("sd.org.label")}><select className={selectCls} value={orgId} onChange={(e) => setChosen(e.target.value)} data-testid="sr-org">{list.map((o) => <option key={o.id} value={o.id}>{named(o.nameEn, o.nameAr)}</option>)}</select></FormField>}
          {orgId && <List key={orgId} organizationId={orgId} />}
        </>
      )}
    </div>
  );
}
