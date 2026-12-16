import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { ApiError } from "@/api/errors";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { ProviderRevenueBlock } from "@/components/ProviderRevenueBlock";
import { cn } from "@/lib/utils";
import { PROV_API, displayOrgName, healthTone, type ProvProfile } from "@/lib/provider360";

/**
 * PROV Provider 360° profile shell — tabs gated by API allowedTabs (permission).
 * No clinical content; activity separates lastLogin vs lastMeaningfulUsage.
 */
export default function ControlCenterProvider360Page() {
  const { orgRef = "" } = useParams();
  const { t, i18n } = useTranslation();
  const langAr = i18n.language.startsWith("ar");
  const [tab, setTab] = useState("overview");

  const profile = useQuery({
    queryKey: ["cc-prov-profile", orgRef],
    queryFn: () => rawApi<ProvProfile>("GET", `${PROV_API}/${encodeURIComponent(orgRef)}`),
    enabled: !!orgRef,
    retry: false,
  });

  const allowed = useMemo(() => profile.data?.allowedTabs ?? [], [profile.data?.allowedTabs]);
  const activeTab = useMemo(
    () => (allowed.includes(tab) ? tab : allowed[0] ?? "overview"),
    [allowed, tab],
  );

  if (profile.isLoading) return <LoadingState />;
  if (profile.isError) {
    const err = profile.error;
    if (err instanceof ApiError && err.code === "FEATURE_DISABLED") {
      return <EmptyState title={t("controlCenter.prov.disabled")} hint={t("controlCenter.prov.disabledHint")} />;
    }
    return <ErrorState error={err instanceof Error ? err : t("controlCenter.prov.loadFailed")} onRetry={() => void profile.refetch()} />;
  }

  const data = profile.data!;
  const org = data.overview?.organisation;
  const title = org
    ? displayOrgName({ name: org.name, nameAr: org.nameAr, orgRef: org.orgRef }, langAr)
    : orgRef;

  return (
    <div className="space-y-4">
      <div className="text-sm">
        <Link className="underline-offset-2 hover:underline text-muted-foreground" to="/control-center/providers">
          ← {t("controlCenter.prov.title")}
        </Link>
      </div>
      <PageHeader title={title} hint={t("controlCenter.prov.profileSubtitle")} />

      <div className="flex flex-wrap gap-3 text-sm">
        <span className={cn("font-medium", healthTone(data.overview?.health.overall ?? "UNKNOWN"))}>
          {data.overview?.health.overall ?? "UNKNOWN"}
          {data.overview?.health.score != null ? ` · ${data.overview.health.score}` : " · —"}
        </span>
        <span className="text-muted-foreground">{org?.market}{org?.product ? ` · ${org.product}` : ""}</span>
        <span className="text-muted-foreground">{data.clinical === "DENIED" ? t("controlCenter.prov.noClinical") : ""}</span>
      </div>

      <div className="flex flex-wrap gap-1 border-b pb-1">
        {allowed.map((key) => (
          <button
            key={key}
            type="button"
            className={cn(
              "px-3 py-1.5 text-sm rounded-t",
              activeTab === key ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/50",
            )}
            onClick={() => setTab(key)}
          >
            {t(`controlCenter.prov.tab.${key}`, { defaultValue: key })}
          </button>
        ))}
      </div>

      {activeTab === "overview" && data.overview && (
        <section className="space-y-3 text-sm">
          <h2 className="font-medium">{t("controlCenter.prov.tab.overview")}</h2>
          <dl className="grid gap-2 sm:grid-cols-2">
            {(["acquisition", "onboarding", "commercialReadiness", "subscription", "activity", "marketplace", "compliance"] as const).map((k) => {
              const v = data.overview!.statuses[k] ?? (k === "commercialReadiness" ? data.overview!.statuses.commercial : undefined);
              if (v == null) return null;
              return (
                <div key={k} className="flex justify-between gap-2 border-b border-dashed py-1">
                  <dt className="text-muted-foreground">{t(`controlCenter.prov.dim.${k}`, { defaultValue: k })}</dt>
                  <dd className="font-medium">{v}</dd>
                </div>
              );
            })}
          </dl>
          <p className="text-xs text-muted-foreground">{data.overview.health.source}</p>
        </section>
      )}

      {activeTab === "activity" && data.activity && (
        <section className="space-y-3 text-sm">
          <h2 className="font-medium">{t("controlCenter.prov.tab.activity")}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="border rounded p-3 space-y-1">
              <div className="text-muted-foreground">{t("controlCenter.prov.lastLogin")}</div>
              <div className="font-medium">{data.activity.lastLogin.status}</div>
              <div className="text-xs">{data.activity.lastLogin.at ?? "—"}</div>
              <div className="text-xs text-muted-foreground">{data.activity.lastLogin.sourceDetail}</div>
            </div>
            <div className="border rounded p-3 space-y-1">
              <div className="text-muted-foreground">{t("controlCenter.prov.lastMeaningful")}</div>
              <div className="font-medium">{data.activity.lastMeaningfulUsage.status}</div>
              <div className="text-xs">{data.activity.lastMeaningfulUsage.at ?? "—"}</div>
              <div className="text-xs text-muted-foreground">
                {data.activity.lastMeaningfulUsage.eventKinds.join(", ") || data.activity.lastMeaningfulUsage.sourceDetail}
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("controlCenter.prov.activityNote")}</p>
        </section>
      )}

      {activeTab !== "overview" && activeTab !== "activity" && (
        <section className="space-y-2 text-sm">
          <h2 className="font-medium">{t(`controlCenter.prov.tab.${activeTab}`, { defaultValue: activeTab })}</h2>
          {(data as Record<string, unknown>)[activeTab] == null ? (
            <EmptyState title={t("controlCenter.prov.tabDenied")} hint={t("controlCenter.prov.tabDeniedHint")} />
          ) : (
            <pre className="text-xs bg-muted/30 rounded p-3 overflow-x-auto max-h-[28rem]">
              {JSON.stringify((data as Record<string, unknown>)[activeTab], null, 2)}
            </pre>
          )}
          {activeTab === "commercial" && data.revenue && <ProviderRevenueBlock revenue={data.revenue} />}
        </section>
      )}
    </div>
  );
}
