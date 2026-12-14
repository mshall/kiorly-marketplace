import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { ApiError } from "@/api/errors";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Figures, num } from "@/components/dash/Dash";
import { cn } from "@/lib/utils";

const CS_ADOPTION = "/admin/internal/control-center/customer-success/adoption";

type MilestoneDef = {
  vertical: string;
  firstSuccessfulWorkflow: string;
  milestones: Array<{ key: string; labelEn: string; labelAr: string; source: string; ruleEn: string; ruleAr: string }>;
};

type AdoptionOrg = {
  orgRef: string;
  vertical: string | null;
  name: string | null;
  nameAr: string | null;
  activeOrg: boolean;
  activeWorkforce: number;
  milestonesReached: number;
  milestonesTotal: number;
  activationComplete: boolean;
  firstSuccessfulWorkflow: { key: string | null; reached: boolean; at: string | null };
  featureUtilization: { kind: string; inWindow: number; windowDays: number };
  milestones: Array<{ key: string; reached: boolean; applicable: boolean; labelEn?: string; labelAr?: string }>;
};

type AdoptionResponse = {
  enabled: boolean;
  generatedAt: string;
  privacy: string;
  catalogue: MilestoneDef[];
  summary: {
    organisations: number;
    activeOrgs: number;
    activationComplete: number;
    firstWorkflowReached: number;
    byVertical: Record<string, { orgs: number; activeOrgs: number; activationComplete: number; firstWorkflowReached: number; utilized: number }>;
  };
  organisations: AdoptionOrg[];
  truncated: boolean;
};

const VERTICALS = ["ALL", "CLINIC", "NURSE", "PHARMACY", "LAB", "RADIOLOGY", "DENTAL"] as const;

/**
 * OPS-02 Product Adoption Analytics — Business workspace surface.
 * Reads GET …/customer-success/adoption (flags OFF by default). Deterministic, no AI, no clinical payloads.
 */
export default function ControlCenterProductAdoptionPage() {
  const { t, i18n } = useTranslation();
  const langAr = i18n.language.startsWith("ar");
  const [vertical, setVertical] = useState<string>("ALL");

  const q = useQuery({
    queryKey: ["cc-product-adoption", vertical],
    queryFn: () => {
      const params = new URLSearchParams();
      if (vertical !== "ALL") params.set("vertical", vertical);
      const qs = params.toString();
      return rawApi<AdoptionResponse>("GET", `${CS_ADOPTION}${qs ? `?${qs}` : ""}`);
    },
    retry: false,
  });

  const catalogue = useMemo(() => q.data?.catalogue ?? [], [q.data?.catalogue]);

  if (q.isLoading) return <LoadingState label={t("controlCenter.productAdoption.loading")} />;
  if (q.error instanceof ApiError && q.error.status === 403) {
    const key = String((q.error.details as { key?: string } | undefined)?.key ?? "CONTROL_CENTER_PRODUCT_ADOPTION_ENABLED");
    const body = q.error.code === "FEATURE_DISABLED"
      ? t("controlCenter.productAdoption.disabled", { key })
      : t("controlCenter.productAdoption.forbidden");
    return (
      <div data-testid="cc-product-adoption-disabled" className="space-y-4 p-4">
        <PageHeader title={t("controlCenter.productAdoption.title")} />
        <ErrorState title={t("controlCenter.productAdoption.title")} message={body} />
        <p className="text-xs text-muted-foreground">{t("controlCenter.productAdoption.envHint")}</p>
      </div>
    );
  }
  if (q.error || !q.data) {
    return <ErrorState title={t("controlCenter.productAdoption.title")} message={q.error instanceof Error ? q.error.message : "—"} />;
  }

  const d = q.data;
  const s = d.summary;

  return (
    <div className="space-y-6 p-4" data-testid="cc-product-adoption">
      <PageHeader title={t("controlCenter.productAdoption.title")} description={t("controlCenter.productAdoption.hint")} />
      <p className="text-xs text-muted-foreground">{t("controlCenter.productAdoption.envHint")}</p>

      <Figures
        items={[
          { label: t("controlCenter.productAdoption.activeOrgs"), value: num(s.activeOrgs) },
          { label: t("controlCenter.productAdoption.firstWorkflow"), value: num(s.firstWorkflowReached) },
          { label: t("controlCenter.productAdoption.milestones"), value: num(s.activationComplete) },
          { label: t("controlCenter.productAdoption.vertical"), value: num(s.organisations) },
        ]}
      />

      <div className="flex flex-wrap gap-2" data-testid="cc-product-adoption-filters">
        {VERTICALS.map((v) => (
          <button
            key={v}
            type="button"
            className={cn("min-h-11 rounded-lg border px-3 text-sm", vertical === v && "bg-accent font-semibold")}
            onClick={() => setVertical(v)}
            data-testid={`cc-pa-filter-${v}`}
          >
            {v === "ALL" ? t("controlCenter.productAdoption.vertical") : v}
          </button>
        ))}
      </div>

      <section className="space-y-3" data-testid="cc-product-adoption-catalogue">
        <h2 className="text-sm font-semibold">{t("controlCenter.productAdoption.catalogue")}</h2>
        <ul className="space-y-3">
          {catalogue.map((c) => (
            <li key={c.vertical} className="rounded-xl border p-3" data-testid={`cc-pa-cat-${c.vertical}`}>
              <p className="font-medium">{c.vertical}</p>
              <p className="text-xs text-muted-foreground">{t("controlCenter.productAdoption.firstWorkflow")}: {c.firstSuccessfulWorkflow}</p>
              <ul className="mt-2 divide-y rounded-lg border">
                {c.milestones.map((m) => (
                  <li key={m.key} className="px-3 py-2 text-sm">
                    <span className="font-medium">{langAr ? m.labelAr : m.labelEn}</span>
                    <p className="text-xs text-muted-foreground">{langAr ? m.ruleAr : m.ruleEn}</p>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2" data-testid="cc-product-adoption-orgs">
        <h2 className="text-sm font-semibold">{t("controlCenter.productAdoption.activeOrgs")}</h2>
        {!d.organisations.length ? (
          <EmptyState title={t("controlCenter.productAdoption.empty")} />
        ) : (
          <ul className="divide-y rounded-xl border">
            {d.organisations.map((o) => {
              const name = langAr && o.nameAr ? o.nameAr : o.name || o.nameAr || o.orgRef;
              return (
                <li key={o.orgRef} className="space-y-2 px-3 py-3 text-sm" data-testid={`cc-pa-org-${o.orgRef}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{name}</span>
                    <span className="text-xs text-muted-foreground">{o.vertical ?? "—"} · {o.orgRef}</span>
                    <span className="ms-auto text-xs">{o.milestonesReached}/{o.milestonesTotal}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t("controlCenter.productAdoption.workforce")}: {num(o.activeWorkforce)} ·{" "}
                    {t("controlCenter.productAdoption.utilization")}: {num(o.featureUtilization.inWindow)} ·{" "}
                    {t("controlCenter.productAdoption.firstWorkflow")}:{" "}
                    {o.firstSuccessfulWorkflow.reached ? t("controlCenter.productAdoption.reached") : t("controlCenter.productAdoption.open")}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        {d.truncated ? <p className="text-xs text-muted-foreground">…</p> : null}
      </section>
    </div>
  );
}
