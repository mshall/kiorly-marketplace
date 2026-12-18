import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { ApiError } from "@/api/errors";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  displayOrgName,
  healthTone,
  listQueryPath,
  type ProvListResponse,
} from "@/lib/provider360";

/**
 * PROV Provider Registry — Business workspace operational table.
 * Filters/search/pagination are server-side only (API query params).
 */
export default function ControlCenterProviderRegistryPage() {
  const { t, i18n } = useTranslation();
  const langAr = i18n.language.startsWith("ar");
  const [q, setQ] = useState("");
  const [market, setMarket] = useState("");
  const [activity, setActivity] = useState("");
  const [acquisition, setAcquisition] = useState("");
  const [marketplace, setMarketplace] = useState("");
  const [commercialReadiness, setCommercialReadiness] = useState("");
  const [subscription, setSubscription] = useState("");
  const [page, setPage] = useState(1);

  const path = useMemo(
    () =>
      listQueryPath({
        q: q || undefined,
        market: market || undefined,
        activity: activity || undefined,
        acquisition: acquisition || undefined,
        marketplace: marketplace || undefined,
        commercialReadiness: commercialReadiness || undefined,
        subscription: subscription || undefined,
        page,
        pageSize: 25,
      }),
    [q, market, activity, acquisition, marketplace, commercialReadiness, subscription, page],
  );

  const list = useQuery({
    queryKey: ["cc-prov-registry", path],
    queryFn: () => rawApi<ProvListResponse>("GET", path),
    retry: false,
    staleTime: 20_000,
  });

  if (list.isLoading) return <LoadingState />;
  if (list.isError) {
    const err = list.error;
    const disabled =
      err instanceof ApiError && err.code === "FEATURE_DISABLED";
    if (disabled) {
      return (
        <div className="space-y-4">
          <PageHeader title={t("controlCenter.prov.title")} hint={t("controlCenter.prov.disabledHint")} />
          <EmptyState title={t("controlCenter.prov.disabled")} hint={t("controlCenter.prov.disabledHint")} />
        </div>
      );
    }
    return <ErrorState error={err instanceof Error ? err : t("controlCenter.prov.loadFailed")} onRetry={() => void list.refetch()} />;
  }

  const data = list.data!;
  const rows = data.organisations;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("controlCenter.prov.title")}
        hint={t("controlCenter.prov.subtitle")}
      />

      <div className="flex flex-wrap gap-2 items-end">
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.search")}</span>
          <input
            className="block border rounded px-2 py-1 text-sm min-w-[12rem]"
            value={q}
            onChange={(e) => { setPage(1); setQ(e.target.value); }}
          />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.market")}</span>
          <select className="block border rounded px-2 py-1 text-sm" value={market} onChange={(e) => { setPage(1); setMarket(e.target.value); }}>
            <option value="">{t("controlCenter.prov.any")}</option>
            <option value="EG">EG</option>
            <option value="SA">SA</option>
            <option value="AE">AE</option>
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.dim.activity")}</span>
          <select className="block border rounded px-2 py-1 text-sm" value={activity} onChange={(e) => { setPage(1); setActivity(e.target.value); }}>
            <option value="">{t("controlCenter.prov.any")}</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="STALE">STALE</option>
            <option value="INACTIVE">INACTIVE</option>
            <option value="ACTIVITY_UNKNOWN">ACTIVITY_UNKNOWN</option>
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.dim.acquisition")}</span>
          <select className="block border rounded px-2 py-1 text-sm" value={acquisition} onChange={(e) => { setPage(1); setAcquisition(e.target.value); }}>
            <option value="">{t("controlCenter.prov.any")}</option>
            <option value="LEAD">LEAD</option>
            <option value="IN_PIPELINE">IN_PIPELINE</option>
            <option value="WON">WON</option>
            <option value="LOST">LOST</option>
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.dim.marketplace")}</span>
          <select className="block border rounded px-2 py-1 text-sm" value={marketplace} onChange={(e) => { setPage(1); setMarketplace(e.target.value); }}>
            <option value="">{t("controlCenter.prov.any")}</option>
            <option value="LIVE">LIVE</option>
            <option value="PAUSED">PAUSED</option>
            <option value="OFF_MARKET">OFF_MARKET</option>
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.dim.commercialReadiness")}</span>
          <select className="block border rounded px-2 py-1 text-sm" value={commercialReadiness} onChange={(e) => { setPage(1); setCommercialReadiness(e.target.value); }}>
            <option value="">{t("controlCenter.prov.any")}</option>
            <option value="READY">READY</option>
            <option value="NOT_READY">NOT_READY</option>
            <option value="UNKNOWN">UNKNOWN</option>
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">{t("controlCenter.prov.dim.subscription")}</span>
          <select className="block border rounded px-2 py-1 text-sm" value={subscription} onChange={(e) => { setPage(1); setSubscription(e.target.value); }}>
            <option value="">{t("controlCenter.prov.any")}</option>
            <option value="UNKNOWN">UNKNOWN</option>
            <option value="NEVER_SUBSCRIBED">NEVER_SUBSCRIBED</option>
            <option value="PREVIOUSLY_SUBSCRIBED">PREVIOUSLY_SUBSCRIBED</option>
            <option value="ACTIVE_TRIAL">ACTIVE_TRIAL</option>
            <option value="ACTIVE_PAID">ACTIVE_PAID</option>
            <option value="FREE">FREE</option>
            <option value="PAST_DUE">PAST_DUE</option>
            <option value="CANCELLED">CANCELLED</option>
          </select>
        </label>
      </div>

      <p className="text-xs text-muted-foreground">
        {t("controlCenter.prov.serverFilterNote")} · {data.pagination.total} {t("controlCenter.prov.results")}
      </p>

      {!rows.length ? (
        <EmptyState title={t("controlCenter.prov.empty")} hint={t("controlCenter.prov.emptyHint")} />
      ) : (
        <div className="overflow-x-auto border rounded">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-start">
              <tr>
                <th className="p-2">{t("controlCenter.prov.col.org")}</th>
                <th className="p-2">{t("controlCenter.prov.col.health")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.acquisition")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.onboarding")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.commercialReadiness")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.subscription")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.activity")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.marketplace")}</th>
                <th className="p-2">{t("controlCenter.prov.dim.compliance")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.orgRef} className="border-t hover:bg-muted/20">
                  <td className="p-2">
                    <Link className="font-medium underline-offset-2 hover:underline" to={`/control-center/providers/${encodeURIComponent(r.orgRef)}`}>
                      {displayOrgName(r, langAr)}
                    </Link>
                    <div className="text-xs text-muted-foreground">{r.orgRef} · {r.market}{r.product ? ` · ${r.product}` : ""}</div>
                  </td>
                  <td className={cn("p-2 font-medium", healthTone(r.health))}>
                    {r.health}
                    <div className="text-xs text-muted-foreground font-normal">
                      {r.healthScore == null ? "—" : r.healthScore}
                    </div>
                  </td>
                  <td className="p-2">{r.statuses.acquisition}</td>
                  <td className="p-2">{r.statuses.onboarding}</td>
                  <td className="p-2">{r.statuses.commercialReadiness ?? r.statuses.commercial}</td>
                  <td className="p-2">{r.subscriptionStatus ?? r.statuses.subscription}</td>
                  <td className="p-2">{r.statuses.activity}</td>
                  <td className="p-2">{r.statuses.marketplace}</td>
                  <td className="p-2">{r.statuses.compliance}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
          {t("controlCenter.prov.prev")}
        </Button>
        <span className="text-sm text-muted-foreground">
          {data.pagination.page} / {data.pagination.totalPages}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={page >= data.pagination.totalPages}
          onClick={() => setPage((p) => p + 1)}
        >
          {t("controlCenter.prov.next")}
        </Button>
      </div>
    </div>
  );
}
