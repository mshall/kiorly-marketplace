import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/states";
import { StatusChip } from "@/components/kit";
import { cn } from "@/lib/utils";
import {
  COM_API,
  COM_PANEL_IDS,
  type ComCatalogue,
  type ComOverview,
  type ComPanelId,
  type DentalStatus,
} from "@/lib/commercialManagement";

/**
 * Workstream C — Business Commercial Management Center (COM-01..15).
 * Reuses site-plans / plan-price-proposals / offers / commercial-simulate — no competing catalogue.
 */
export default function ControlCenterCommercialManagementPage() {
  const { t, i18n } = useTranslation();
  const ar = i18n.language?.startsWith("ar");
  const qc = useQueryClient();
  const [panel, setPanel] = useState<ComPanelId>("overview");
  const [draftAmount, setDraftAmount] = useState("");

  const catalogue = useQuery({
    queryKey: ["cc-com-catalogue"],
    queryFn: () => rawApi<ComCatalogue>("GET", `${COM_API}/catalogue`),
    retry: false,
  });

  const overview = useQuery({
    queryKey: ["cc-com-overview"],
    queryFn: () => rawApi<ComOverview>("GET", `${COM_API}/overview`),
    retry: false,
    enabled: !!catalogue.data,
  });

  const dental = useQuery({
    queryKey: ["cc-com-dental"],
    queryFn: () => rawApi<DentalStatus>("GET", `${COM_API}/dental?market=EG`),
    retry: false,
    enabled: panel === "dentalPlanPrice" || panel === "overview" || panel === "pricing",
  });

  const history = useQuery({
    queryKey: ["cc-com-history"],
    queryFn: () => rawApi<Array<Record<string, unknown>>>("GET", `${COM_API}/change-history`),
    retry: false,
    enabled: panel === "changeHistory" || panel === "scheduledChanges" || panel === "approvals",
  });

  const panels = useMemo(() => catalogue.data?.panels ?? [], [catalogue.data?.panels]);
  const selected = panels.find((p) => p.id === panel) ?? panels[0];
  const title = selected ? (ar ? selected.titleAr : selected.titleEn) : t("controlCenter.comMgmt.title");

  const proposeDentalDraft = useMutation({
    mutationFn: () =>
      rawApi("POST", `${COM_API}/proposals`, {
        product: "DENTAL",
        planRef: "PRO",
        marketCode: "EG",
        interval: "MONTHLY",
        unit: "PER_TENANT",
        currency: "EGP",
        // Amount left for founder — UI does not invent Egypt prices; this button only opens when they typed one.
        amount: draftAmount.trim(),
        note: "COM-15 Dental PlanPrice draft via Commercial Management",
      }),
    onSuccess: () => {
      toast.success(t("controlCenter.comMgmt.draftCreated"));
      void qc.invalidateQueries({ queryKey: ["cc-com-overview"] });
      void qc.invalidateQueries({ queryKey: ["cc-com-history"] });
    },
    onError: (e: { code?: string; message?: string }) => {
      toast.error(e?.code === "FORBIDDEN_WORKSPACE" ? t("controlCenter.comMgmt.marketplaceDenied") : e?.message ?? t("controlCenter.comMgmt.draftFailed"));
    },
  });

  if (catalogue.isError) {
    const err = catalogue.error as { code?: string };
    return (
      <div data-testid="control-center-commercial-management">
        <PageHeader title={t("controlCenter.comMgmt.title")} hint={t("controlCenter.comMgmt.hint")} />
        <p className="mb-3 text-sm text-muted-foreground">
          {err?.code === "FEATURE_DISABLED" ? t("controlCenter.comMgmt.disabled") : t("controlCenter.comMgmt.loadFailed")}
        </p>
        <ErrorState error={catalogue.error} onRetry={() => void catalogue.refetch()} />
      </div>
    );
  }

  if (catalogue.isLoading || !catalogue.data) {
    return (
      <div data-testid="control-center-commercial-management">
        <PageHeader title={t("controlCenter.comMgmt.title")} hint={t("controlCenter.comMgmt.hint")} />
        <LoadingState />
      </div>
    );
  }

  const dentalRow = dental.data ?? overview.data?.packages.dental;
  const caps = catalogue.data.capabilities;

  return (
    <div data-testid="control-center-commercial-management">
      <PageHeader title={t("controlCenter.comMgmt.title")} hint={t("controlCenter.comMgmt.hint")} />
      <p className="mb-4 text-sm text-muted-foreground" data-testid="com-no-competing">
        {t("controlCenter.comMgmt.noCompeting")}
      </p>

      <div className="mb-6 flex flex-wrap gap-2" role="tablist" aria-label={t("controlCenter.comMgmt.panels")}>
        {(panels.length ? panels : COM_PANEL_IDS.map((id) => ({ id, comId: id, titleEn: id, titleAr: id, binds: [] }))).map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={panel === p.id}
            data-testid={`com-panel-${p.id}`}
            className={cn(
              "min-h-11 rounded-lg border px-3 text-sm transition-colors",
              panel === p.id ? "bg-accent text-accent-foreground ring-1 ring-pulse/40" : "bg-background hover:bg-accent/60",
            )}
            onClick={() => setPanel(p.id as ComPanelId)}
          >
            <span className="me-2 font-mono text-[10px] text-muted-foreground">{p.comId}</span>
            {ar ? p.titleAr : p.titleEn}
          </button>
        ))}
      </div>

      <section className="mb-8" data-testid={`com-section-${panel}`} aria-labelledby="com-panel-title">
        <h2 id="com-panel-title" className="mb-2 text-lg font-semibold">
          {title}
        </h2>
        {selected?.binds?.length ? (
          <p className="mb-4 text-xs text-muted-foreground" data-testid="com-binds">
            {t("controlCenter.comMgmt.reuses")}: {selected.binds.join(" · ")}
          </p>
        ) : null}

        {panel === "overview" ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="com-overview-cards">
            <Stat label={t("controlCenter.comMgmt.pendingProposals")} value={overview.data?.proposals.pending ?? "—"} />
            <Stat label={t("controlCenter.comMgmt.scheduled")} value={overview.data?.proposals.scheduled ?? "—"} />
            <Stat label={t("controlCenter.comMgmt.offersPending")} value={overview.data?.offers.pending ?? "—"} />
            <div className="rounded-xl border p-4 sm:col-span-2 lg:col-span-3" data-testid="com-public-sync">
              <p className="text-sm">{overview.data?.publicSync.note ?? t("controlCenter.comMgmt.publicSync")}</p>
              <p className="mt-1 font-mono text-xs text-muted-foreground" dir="ltr">
                {overview.data?.publicSync.publicPlansPath}
              </p>
            </div>
            {dentalRow ? <DentalCard dental={dentalRow} ar={ar} /> : null}
          </div>
        ) : null}

        {panel === "dentalPlanPrice" || panel === "pricing" ? (
          <div className="space-y-4" data-testid="com-dental-panel">
            {dentalRow ? <DentalCard dental={dentalRow} ar={ar} /> : dental.isLoading ? <LoadingState /> : null}
            <p className="text-sm text-muted-foreground">{t("controlCenter.comMgmt.dentalResidual")}</p>
            {caps.canPropose && !caps.marketplaceMutationDenied ? (
              <div className="flex flex-wrap items-end gap-3 rounded-xl border p-4">
                <label className="flex min-w-[10rem] flex-col gap-1 text-xs text-muted-foreground">
                  {t("controlCenter.comMgmt.founderAmount")}
                  <input
                    data-testid="com-dental-amount"
                    className="min-h-11 rounded-lg border bg-background px-3 font-mono text-sm"
                    dir="ltr"
                    inputMode="decimal"
                    placeholder="—"
                    value={draftAmount}
                    onChange={(e) => setDraftAmount(e.target.value)}
                  />
                </label>
                <Button
                  data-testid="com-dental-propose"
                  disabled={!/^\d{1,12}(\.\d{1,2})?$/.test(draftAmount.trim()) || proposeDentalDraft.isPending}
                  onClick={() => proposeDentalDraft.mutate()}
                >
                  {t("controlCenter.comMgmt.proposeDental")}
                </Button>
              </div>
            ) : caps.marketplaceMutationDenied ? (
              <p role="alert" className="text-sm text-destructive" data-testid="com-marketplace-denied">
                {t("controlCenter.comMgmt.marketplaceDenied")}
              </p>
            ) : null}
          </div>
        ) : null}

        {panel === "simulator" ? (
          <p className="text-sm">
            <Link className="underline" to="/control-center/commercial" data-testid="com-link-simulator">
              {t("controlCenter.comMgmt.openSimulator")}
            </Link>
          </p>
        ) : null}

        {panel === "approvals" ? (
          <p className="text-sm">
            <Link className="underline" to="/control-center/approvals" data-testid="com-link-approvals">
              {t("controlCenter.comMgmt.openApprovals")}
            </Link>
          </p>
        ) : null}

        {panel === "products" || panel === "entitlements" || panel === "billingCycles" || panel === "discounts" || panel === "enterpriseContracts" ? (
          <p className="text-sm">
            <Link className="underline" to="/kiorly-plans" data-testid="com-link-plans">
              {t("controlCenter.comMgmt.openPlans")}
            </Link>
          </p>
        ) : null}

        {panel === "subscriptions" || panel === "trials" ? (
          <p className="text-sm">
            <Link className="underline" to="/control-center/renewals" data-testid="com-link-renewals">
              {t("controlCenter.comMgmt.openRenewals")}
            </Link>
          </p>
        ) : null}

        {panel === "analytics" ? (
          <p className="text-sm">
            <Link className="underline" to="/executive" data-testid="com-link-executive">
              {t("controlCenter.comMgmt.openExecutive")}
            </Link>
          </p>
        ) : null}

        {panel === "changeHistory" || panel === "scheduledChanges" || panel === "approvals" ? (
          <div className="mt-4 overflow-x-auto" data-testid="com-history">
            {history.isLoading ? <LoadingState /> : history.isError ? <ErrorState error={history.error} onRetry={() => void history.refetch()} /> : (
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-muted/60">
                  <tr>
                    {["id", "product", "plan", "market", "amount", "status", "from"].map((k) => (
                      <th key={k} className="px-2 py-1.5 text-start">{t(`controlCenter.comMgmt.col.${k}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(history.data ?? []).slice(0, 50).map((r) => (
                    <tr key={String(r.id)} className="border-t" data-testid={`com-hist-${String(r.id)}`}>
                      <td className="px-2 py-1.5 font-mono text-xs" dir="ltr">{String(r.id)}</td>
                      <td className="px-2 py-1.5">{String(r.product)}</td>
                      <td className="px-2 py-1.5">{String(r.planKey)}</td>
                      <td className="px-2 py-1.5 font-mono" dir="ltr">{String(r.marketCode)}</td>
                      <td className="px-2 py-1.5 font-mono" dir="ltr">{String(r.amount)} {String(r.currency)}</td>
                      <td className="px-2 py-1.5">{String(r.status)}</td>
                      <td className="px-2 py-1.5 text-xs" dir="ltr">{String(r.effectiveFrom ?? "")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!history.isLoading && (history.data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">{t("controlCenter.comMgmt.historyEmpty")}</p>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-2xl" dir="ltr">{value}</p>
    </div>
  );
}

function DentalCard({ dental, ar }: { dental: DentalStatus; ar: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border p-4 sm:col-span-2 lg:col-span-3" data-testid="com-dental-status">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{t("controlCenter.comMgmt.dentalPlanPrice")}</h3>
        <StatusChip tone={dental.priceStatus === "NO_ACTIVE_PRICE" ? "warning" : "success"} data-testid="com-dental-chip">
          {dental.priceStatus}
        </StatusChip>
        <span className="font-mono text-xs text-muted-foreground" dir="ltr">{dental.reasonCode}</span>
      </div>
      <p className="text-sm" data-testid="com-dental-message">{ar ? dental.messageAr : dental.messageEn}</p>
    </div>
  );
}
