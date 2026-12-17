import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { rawApi } from "@/api/client";
import { ErrorState } from "@/components/states";

type Domain = {
  domain: string;
  workspace: string;
  sourcePath: string;
  sensitivity: string;
  columns: string[];
  exportRequiresApproval: boolean;
  clinicalForbidden: boolean;
  descriptionEn: string;
  descriptionAr: string;
  canExport: boolean;
};

type Catalogue = { enabled: boolean; warehouse: false; domains: Domain[] };
type RunResult = {
  domain: string;
  rows: Array<Record<string, unknown>>;
  drillDown: string;
  markets: string[];
  notes: string[];
  authRevalidated: boolean;
};
type ExportRow = {
  id: string;
  domain: string;
  status: string;
  sensitivity: string;
  rows: number;
  expiresAt: string | null;
  downloadToken?: string;
};

/** ENT-03 / ENT-04 Unified Reporting Center + Secure Export (flag OFF by default). */
export default function ControlCenterReportingPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [domain, setDomain] = useState("executive");
  const [market, setMarket] = useState("");
  const [groupBy, setGroupBy] = useState("none");
  const [runKey, setRunKey] = useState(0);

  const catalogue = useQuery({
    queryKey: ["cc-reporting-catalogue"],
    queryFn: () => rawApi<Catalogue>("GET", "/admin/internal/control-center/reporting/catalogue"),
    retry: false,
  });

  const domains = useMemo(() => catalogue.data?.domains ?? [], [catalogue.data?.domains]);
  const selected = useMemo(() => domains.find((d) => d.domain === domain), [domains, domain]);

  const run = useQuery({
    queryKey: ["cc-reporting-run", domain, market, groupBy, runKey],
    enabled: !!catalogue.data && runKey > 0,
    queryFn: () => {
      const q = new URLSearchParams({ domain, groupBy });
      if (market.trim()) q.set("market", market.trim().toUpperCase());
      return rawApi<RunResult>("GET", `/admin/internal/control-center/reporting/run?${q}`);
    },
    retry: false,
  });

  const exportsQ = useQuery({
    queryKey: ["cc-reporting-exports"],
    queryFn: () => rawApi<ExportRow[]>("GET", "/admin/internal/control-center/reporting/exports"),
    retry: false,
    enabled: !!catalogue.data,
  });

  const exportMut = useMutation({
    mutationFn: () =>
      rawApi<ExportRow & { downloadToken?: string }>("POST", "/admin/internal/control-center/reporting/exports", {
        domain,
        market: market.trim() || undefined,
        groupBy,
        columns: selected?.columns?.slice(0, 8),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cc-reporting-exports"] });
    },
  });

  const desc = selected
    ? i18n.language?.startsWith("ar")
      ? selected.descriptionAr
      : selected.descriptionEn
    : "";

  if (catalogue.isError) {
    const err = catalogue.error as { code?: string; message?: string };
    return (
      <div data-testid="control-center-reporting">
        <PageHeader title={t("controlCenter.reporting.title")} hint={t("controlCenter.reporting.hint")} />
        <p className="mb-3 text-sm text-muted-foreground">
          {err?.code === "FEATURE_DISABLED" ? t("controlCenter.reporting.disabled") : t("controlCenter.reporting.loadFailed")}
        </p>
        <ErrorState error={catalogue.error} onRetry={() => void catalogue.refetch()} />
      </div>
    );
  }

  return (
    <div data-testid="control-center-reporting">
      <PageHeader title={t("controlCenter.reporting.title")} hint={t("controlCenter.reporting.hint")} />
      <p className="mb-4 text-sm text-muted-foreground">{t("controlCenter.reporting.noWarehouse")}</p>

      <div className="mb-6 flex flex-wrap items-end gap-3">
        <label className="flex min-w-[12rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.reporting.domain")}
          <select
            data-testid="reporting-domain"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
          >
            {domains.map((d) => (
              <option key={d.domain} value={d.domain}>
                {d.domain} · {d.workspace}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.reporting.market")}
          <input
            data-testid="reporting-market"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={market}
            onChange={(e) => setMarket(e.target.value)}
            placeholder="EG"
            autoComplete="off"
          />
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.reporting.groupBy")}
          <select
            data-testid="reporting-groupby"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value)}
          >
            {["none", "market", "product", "vertical", "day", "week", "month"].map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <Button type="button" data-testid="reporting-run" onClick={() => setRunKey((n) => n + 1)}>
          {t("controlCenter.reporting.run")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          data-testid="reporting-export"
          disabled={!selected?.canExport || exportMut.isPending}
          onClick={() => exportMut.mutate()}
        >
          {t("controlCenter.reporting.requestExport")}
        </Button>
      </div>

      {selected && (
        <div className="mb-6 rounded-lg border p-4 text-sm" data-testid="reporting-domain-meta">
          <p>{desc}</p>
          <p className="mt-2 text-muted-foreground">
            {t("controlCenter.reporting.sensitivity")}: {selected.sensitivity} · {t("controlCenter.reporting.source")}:{" "}
            <code className="text-xs">{selected.sourcePath}</code>
          </p>
          {selected.exportRequiresApproval && (
            <p className="mt-1 text-amber-700 dark:text-amber-400">{t("controlCenter.reporting.needsApproval")}</p>
          )}
        </div>
      )}

      {run.isFetching && <p className="text-sm text-muted-foreground">{t("controlCenter.reporting.running")}</p>}
      {run.isError && (
        <div className="mb-4">
          <p className="mb-2 text-sm text-muted-foreground">{t("controlCenter.reporting.runFailed")}</p>
          <ErrorState error={run.error} onRetry={() => setRunKey((n) => n + 1)} />
        </div>
      )}
      {run.data && (
        <div className="mb-8 overflow-x-auto" data-testid="reporting-results">
          <p className="mb-2 text-xs text-muted-foreground">
            {t("controlCenter.reporting.authOk")} · {run.data.rows.length} {t("controlCenter.reporting.rows")}
          </p>
          <table className="w-full min-w-[40rem] border-collapse text-sm">
            <thead>
              <tr className="border-b text-start text-muted-foreground">
                {(selected?.columns ?? Object.keys(run.data.rows[0] ?? {})).slice(0, 8).map((c) => (
                  <th key={c} className="px-2 py-2 font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {run.data.rows.slice(0, 50).map((row, i) => (
                <tr key={i} className="border-b border-border/60">
                  {(selected?.columns ?? Object.keys(row)).slice(0, 8).map((c) => (
                    <td key={c} className="px-2 py-2">
                      {row[c] == null ? "—" : String(row[c])}
                    </td>
                  ))}
                </tr>
              ))}
              {!run.data.rows.length && (
                <tr>
                  <td className="px-2 py-4 text-muted-foreground" colSpan={8}>
                    {t("controlCenter.reporting.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="mb-2 text-base font-medium">{t("controlCenter.reporting.exportsTitle")}</h2>
      <div className="overflow-x-auto" data-testid="reporting-exports">
        <table className="w-full min-w-[36rem] border-collapse text-sm">
          <thead>
            <tr className="border-b text-start text-muted-foreground">
              <th className="px-2 py-2">{t("controlCenter.reporting.exportId")}</th>
              <th className="px-2 py-2">{t("controlCenter.reporting.domain")}</th>
              <th className="px-2 py-2">{t("controlCenter.reporting.status")}</th>
              <th className="px-2 py-2">{t("controlCenter.reporting.rows")}</th>
              <th className="px-2 py-2">{t("controlCenter.reporting.expires")}</th>
            </tr>
          </thead>
          <tbody>
            {(exportsQ.data ?? []).map((ex) => (
              <tr key={ex.id} className="border-b border-border/60">
                <td className="px-2 py-2 font-mono text-xs">{ex.id}</td>
                <td className="px-2 py-2">{ex.domain}</td>
                <td className="px-2 py-2">{ex.status}</td>
                <td className="px-2 py-2">{ex.rows}</td>
                <td className="px-2 py-2 text-xs">{ex.expiresAt ?? "—"}</td>
              </tr>
            ))}
            {!exportsQ.data?.length && (
              <tr>
                <td className="px-2 py-4 text-muted-foreground" colSpan={5}>
                  {t("controlCenter.reporting.noExports")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {exportMut.isError && (
        <p className="mt-2 text-sm text-destructive">{(exportMut.error as { message?: string })?.message}</p>
      )}
    </div>
  );
}
