import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { LoadingState } from "@/components/states";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";
import { CmsPageBuilderPanel } from "@/pages/cms/CmsPageBuilderPanel";
import { CmsDamPanel } from "@/pages/cms/CmsDamPanel";

type Catalogue = {
  enabled?: boolean;
  pipeline?: string[];
  contentTypes?: Array<{ type: string; templateFields: string[] }>;
  allowedSurfaces?: string[];
  pageBuilder?: { blocks?: string[] };
  media?: { allowedMime?: string[]; maxBytes?: number };
  code?: string;
  key?: string;
  message?: string;
};

type OpsSummary = {
  documents?: number;
  stagingLive?: number;
  byStatus?: Record<string, number>;
  bySurface?: Record<string, number>;
  surfaces?: string[];
  note?: string;
  code?: string;
  key?: string;
  message?: string;
};

type ContentMode = "governance" | "marketplace" | "business";

function modeFromParams(surface?: string): ContentMode {
  if (surface === "marketplace") return "marketplace";
  if (surface === "business") return "business";
  return "governance";
}

function surfaceFilter(mode: ContentMode): string | undefined {
  if (mode === "marketplace") return "marketplace";
  if (mode === "business") return "business";
  return "shared";
}

function countOrUnavailable(value: number | undefined, unavailable: string): string {
  return typeof value === "number" ? String(value) : unavailable;
}

/** P1 CMS unification surface + ENT-02 publishing + CMS-01..03 workspace-scoped hubs (no second CMS). */
export default function ControlCenterContentPage() {
  const { t } = useTranslation();
  const { surface: surfaceParam } = useParams<{ surface?: string }>();
  const mode = modeFromParams(surfaceParam);
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const links = [
    { to: "/seo", id: "seo", label: t("controlCenter.content.seo"), hint: t("controlCenter.content.seoHint") },
    { to: "/kiorly-plans", id: "kiorly-plans", label: t("controlCenter.content.plans"), hint: t("controlCenter.content.plansHint") },
    { to: "/growth/landing-pages", id: "landing-pages", label: t("controlCenter.content.landing"), hint: t("controlCenter.content.landingHint") },
    { to: "/growth/seo", id: "growth-seo", label: t("controlCenter.content.growthSeo"), hint: t("controlCenter.content.growthSeoHint") },
  ].filter((l) => canOpen(roles, l.to));

  const cms = useQuery({
    queryKey: ["cc-cms-catalogue", mode],
    queryFn: async () => {
      try {
        return await rawApi<Catalogue>("GET", "/admin/internal/control-center/cms/catalogue");
      } catch (e) {
        const err = e as { code?: string; message?: string; details?: { key?: string }; featureKey?: string; isFeatureDisabled?: boolean };
        return {
          code: err.code,
          key: err.featureKey ?? err.details?.key,
          message: err.message,
        } as Catalogue;
      }
    },
    retry: false,
  });

  const summary = useQuery({
    queryKey: ["cc-cms-ops-summary", mode],
    enabled: Boolean(cms.data) && cms.data?.code !== "FEATURE_DISABLED",
    queryFn: async () => {
      try {
        const q = surfaceFilter(mode);
        const path = q
          ? `/admin/internal/control-center/cms/ops-summary?surface=${encodeURIComponent(q)}`
          : "/admin/internal/control-center/cms/ops-summary";
        return await rawApi<OpsSummary>("GET", path);
      } catch (e) {
        const err = e as { code?: string; message?: string; details?: { key?: string }; featureKey?: string };
        return { code: err.code, key: err.featureKey ?? err.details?.key, message: err.message } as OpsSummary;
      }
    },
    retry: false,
  });

  const disabled = cms.data?.code === "FEATURE_DISABLED";
  const catalogueError = Boolean(cms.data?.code && cms.data.code !== "FEATURE_DISABLED");
  const summaryError = Boolean(summary.data?.code);
  const pipeline = cms.data?.pipeline ?? [];
  const byStatus = summary.data?.byStatus ?? {};
  const statusEntries = Object.entries(byStatus).sort(([a], [b]) => a.localeCompare(b));
  const unavailable = t("controlCenter.content.opsUnavailable");

  const titleKey =
    mode === "marketplace"
      ? "controlCenter.content.titleMarketplace"
      : mode === "business"
        ? "controlCenter.content.titleBusiness"
        : "controlCenter.content.titleGovernance";
  const hintKey =
    mode === "marketplace"
      ? "controlCenter.content.hintMarketplace"
      : mode === "business"
        ? "controlCenter.content.hintBusiness"
        : "controlCenter.content.hintGovernance";

  return (
    <div className="space-y-4" data-testid="cc-content-page" data-cms-mode={mode}>
      <PageHeader title={t(titleKey)} hint={t(hintKey)} />
      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="cc-content-links-empty">
          {t("controlCenter.content.linksEmpty")}
        </p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {links.map((l) => (
            <li key={l.to}>
              <Link to={l.to} className="block rounded-xl border p-4 hover:bg-accent" data-testid={`cc-content-link-${l.id}`}>
                <p className="font-semibold">{l.label}</p>
                <p className="text-sm text-muted-foreground">{l.hint}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <section className="rounded-xl border p-4 space-y-3" data-testid="cc-cms-publish-panel">
        <div>
          <h2 className="font-semibold">{t("controlCenter.content.publishTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("controlCenter.content.publishHint")}</p>
        </div>
        {cms.isLoading ? <LoadingState label={t("controlCenter.content.loadingCatalogue")} /> : null}
        {catalogueError ? (
          <p className="text-sm text-destructive" role="alert" data-testid="cc-cms-publish-error">
            {t("controlCenter.content.loadFailed")}
            {cms.data?.code ? ` (${cms.data.code})` : ""}
          </p>
        ) : null}
        {disabled ? (
          <p className="text-sm text-muted-foreground" data-testid="cc-cms-publish-flag-off">
            {t("controlCenter.content.publishOff", { key: cms.data?.key ?? "CONTROL_CENTER_CMS_PUBLISH_ENABLED" })}
          </p>
        ) : null}
        {!disabled && !catalogueError && !cms.isLoading && pipeline.length > 0 ? (
          <ol className="flex flex-wrap gap-2 text-xs" data-testid="cc-cms-publish-pipeline">
            {pipeline.map((s) => (
              <li key={s} className="rounded-md border px-2 py-1 font-mono" data-testid={`cc-cms-state-${s}`}>
                {s}
                {byStatus[s] != null ? (
                  <span className="ms-1 text-muted-foreground" data-testid={`cc-cms-count-${s}`}>
                    ({byStatus[s]})
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}
        {!disabled && !catalogueError && !cms.isLoading && cms.data?.contentTypes?.length ? (
          <p className="text-sm" data-testid="cc-cms-publish-types">
            {t("controlCenter.content.publishTypes", { count: cms.data.contentTypes.length })}
          </p>
        ) : null}
      </section>

      {!cms.isLoading && !disabled && !catalogueError ? (
        <section className="rounded-xl border p-4 space-y-3" data-testid="cc-cms-ops-summary">
          <div>
            <h2 className="font-semibold">{t("controlCenter.content.opsTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("controlCenter.content.opsHint")}</p>
          </div>
          {summary.isLoading ? <LoadingState label={t("controlCenter.content.loadingOps")} /> : null}
          {summaryError ? (
            <p className="text-sm text-destructive" role="alert" data-testid="cc-cms-ops-error">
              {t("controlCenter.content.loadFailed")}
              {summary.data?.code ? ` (${summary.data.code})` : ""}
            </p>
          ) : null}
          {!summary.isLoading && !summaryError && summary.data ? (
            <>
              <dl className="grid gap-3 sm:grid-cols-3 text-sm" data-testid="cc-cms-ops-counts">
                <div>
                  <dt className="text-muted-foreground">{t("controlCenter.content.opsDocuments")}</dt>
                  <dd className="text-2xl font-semibold tabular-nums" data-testid="cc-cms-ops-documents">
                    {countOrUnavailable(summary.data.documents, unavailable)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("controlCenter.content.opsStaging")}</dt>
                  <dd className="text-2xl font-semibold tabular-nums" data-testid="cc-cms-ops-staging">
                    {countOrUnavailable(summary.data.stagingLive, unavailable)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("controlCenter.content.opsSurfaces")}</dt>
                  <dd className="font-mono text-sm" data-testid="cc-cms-ops-surfaces">
                    {(summary.data.surfaces ?? []).join(", ") || "—"}
                  </dd>
                </div>
              </dl>
              {statusEntries.length > 0 ? (
                <ul className="flex flex-wrap gap-2 text-xs" data-testid="cc-cms-ops-by-status">
                  {statusEntries.map(([status, count]) => (
                    <li key={status} className="rounded-md border px-2 py-1">
                      <span className="font-mono">{status}</span>: {count}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground" data-testid="cc-cms-ops-empty">
                  {t("controlCenter.content.opsEmpty")}
                </p>
              )}
              {summary.data.note ? (
                <p className="text-xs text-muted-foreground" data-testid="cc-cms-ops-note">
                  {summary.data.note}
                </p>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {!cms.isLoading && !disabled && !catalogueError ? (
        <>
          <CmsPageBuilderPanel mode={mode} />
          <CmsDamPanel mode={mode} />
        </>
      ) : null}
    </div>
  );
}
