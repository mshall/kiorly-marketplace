import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/PageHeader";
import { Card, Figures, num } from "@/components/dash/Dash";
import { rawApi, rawText } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { canAccessWorkspace, defaultWorkspace, type ControlWorkspace } from "@/lib/workspaces";
import { OPS_EDITION } from "@/lib/edition";

type Metric = {
  key: string;
  product: "marketplace" | "business" | "shared";
  state: "ok" | "unavailable" | "forbidden" | "estimated";
  provenance: "measured" | "estimated" | "unavailable";
  value: number | null;
  unit?: "count" | "percent" | "minor";
  currency?: string;
  isRevenue?: false;
  revenueKind?: string;
  note?: string;
  limitation?: string;
};

type MetricDefinition = {
  key: string;
  category: "financial" | "customer" | "operational";
  product: string;
  formula: string;
  sourceOfTruth: string;
  currency: string;
  period: string;
  timeZone: string;
  freshness: string;
  scope: string;
  limitations: string;
  evidence: "BUILT" | "UNAVAILABLE";
  unit?: string;
  revenueKind?: string;
  requiresIntelligenceFlag?: boolean;
};

type Trend = {
  key: string;
  product: string;
  current: number | null;
  previous: number | null;
  delta: number | null;
  deltaPct: number | null;
  direction: "up" | "down" | "flat" | "unavailable";
  unit?: string;
  currency?: string;
};

type ExecResponse = {
  generatedAt: string;
  filters: { period: string; product: string; market: string };
  window: { from: string; to: string; timeZone: string };
  currencyDefault: string;
  doubleCountGuard: { moneyCrossProductForbidden: boolean; ok: boolean };
  billingProjection?: { enabled: boolean; enableWith?: string; defaultSafe?: boolean };
  intelligence?: {
    enabled: boolean;
    enableWith?: string;
    defaultSafe?: boolean;
    summary?: { builtCount: number; unavailableCount: number; flag: string; flagDefault: string };
  };
  definitions?: MetricDefinition[];
  comparisons?: { period: string; timeZone: string; current: { from: string; to: string }; previous: { from: string; to: string } } | null;
  trends?: Trend[];
  drilldowns?: Array<{ key: string; href: string; labelEn: string; labelAr: string; product: string }>;
  metrics: Metric[];
  byProduct: { marketplace: Metric[]; business: Metric[]; shared: Metric[] };
};

const PERIODS = ["7d", "30d", "90d", "mtd"] as const;

function formatMetric(m: Metric, unavailableLabel: string, estimatedSuffix: string): string {
  if (m.state === "unavailable" || m.state === "forbidden" || m.value == null) return unavailableLabel;
  if (m.unit === "percent") return `${m.value}%`;
  if (m.unit === "minor") {
    const major = (m.value / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const cur = m.currency ?? "EGP";
    return m.provenance === "estimated" ? `${cur} ${major} ${estimatedSuffix}` : `${cur} ${major}`;
  }
  return num(m.value);
}

function formatTrendDelta(t: Trend, unavailableLabel: string): string {
  if (t.direction === "unavailable" || t.delta == null) return unavailableLabel;
  const sign = t.delta > 0 ? "+" : "";
  if (t.unit === "percent") return `${sign}${t.delta} pp`;
  if (t.unit === "minor") {
    const major = (t.delta / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${sign}${t.currency ?? "EGP"} ${major}`;
  }
  return `${sign}${t.delta}`;
}

/**
 * Control Center executive dashboard — authoritative aggregates from GET …/control-center/executive.
 * Never fabricates zeros: unavailable / forbidden / estimated stay labelled.
 * FIN-02: definitions catalog, optional intelligence pack (trends/comparisons) behind env kill-switch.
 */
export default function ControlCenterExecutivePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const ws: ControlWorkspace = defaultWorkspace(roles, OPS_EDITION);
  const showMx = canAccessWorkspace(roles, "marketplace");
  const showBiz = canAccessWorkspace(roles, "business");

  const productOptions = useMemo(() => {
    const opts: Array<"all" | "marketplace" | "business"> = [];
    if (showMx && showBiz) opts.push("all");
    if (showMx) opts.push("marketplace");
    if (showBiz) opts.push("business");
    if (!opts.length) opts.push("all");
    return opts;
  }, [showMx, showBiz]);

  const [period, setPeriod] = useState<(typeof PERIODS)[number]>("30d");
  const [product, setProduct] = useState<"all" | "marketplace" | "business">(productOptions[0] ?? "all");
  const [market, setMarket] = useState("EG");
  const [showDefinitions, setShowDefinitions] = useState(false);

  const marketsQ = useQuery({
    queryKey: ["cc-exec-markets"],
    queryFn: () => rawApi<{ allowedMarkets?: string[]; defaultMarket?: string }>("GET", "/admin/internal/control-center/markets"),
    retry: false,
    staleTime: 60_000,
  });
  const allowedMarkets = marketsQ.data?.allowedMarkets ?? ["EG"];

  const q = useQuery({
    queryKey: ["cc-executive", period, product, market],
    queryFn: () =>
      rawApi<ExecResponse>(
        "GET",
        `/admin/internal/control-center/executive?period=${encodeURIComponent(period)}&product=${encodeURIComponent(product)}&market=${encodeURIComponent(market)}`,
      ),
    retry: false,
    staleTime: 30_000,
  });

  const labelOf = (key: string) => {
    const i18nKey = `controlCenter.exec.kpi.${key}`;
    const translated = t(i18nKey);
    return translated === i18nKey ? key : translated;
  };

  const section = (id: "marketplace" | "business" | "shared", items: Metric[] | undefined) => {
    if (!items?.length) return null;
    if (id === "marketplace" && product === "business") return null;
    if (id === "business" && product === "marketplace") return null;
    return (
      <Card key={id} id={`exec-${id}`} title={t(`controlCenter.workspace.${id === "shared" ? "global" : id}`)} className="lg:col-span-1">
        <Figures
          items={items.map((m) => ({
            label: labelOf(m.key),
            value: formatMetric(
              m,
              t(`controlCenter.exec.state.${m.state === "estimated" ? "estimated" : m.state === "forbidden" ? "forbidden" : "unavailable"}`),
              t("controlCenter.exec.estimatedSuffix"),
            ),
            tone: m.state === "ok" || m.state === "estimated" ? "ok" : "warn",
            testid: `exec-${id}-${m.key}`,
          }))}
        />
        <ul className="mt-3 space-y-1 text-xs text-muted-foreground" data-testid={`exec-${id}-notes`}>
          {items.filter((m) => m.note || m.limitation || m.isRevenue === false).slice(0, 8).map((m) => (
            <li key={`${m.key}-note`}>
              <span className="font-medium">{labelOf(m.key)}:</span>{" "}
              {m.isRevenue === false ? t("controlCenter.exec.notRevenue") + " " : ""}
              {m.revenueKind ? `[${m.revenueKind}] ` : ""}
              {m.note ?? ""}
              {m.limitation ? ` — ${m.limitation}` : ""}
            </li>
          ))}
        </ul>
      </Card>
    );
  };

  const langAr = (typeof document !== "undefined" ? document.documentElement.lang : "").startsWith("ar");

  const exportCsv = async () => {
    const path = `/admin/internal/control-center/executive/export.csv?period=${encodeURIComponent(period)}&product=${encodeURIComponent(product)}&market=${encodeURIComponent(market)}`;
    const text = await rawText(path);
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `executive-${product}-${market}-${period}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
  };

  return (
    <div data-testid="control-center-executive" data-workspace={ws}>
      <PageHeader title={t("controlCenter.exec.title")} hint={t("controlCenter.exec.hint")} />
      <p className="mb-4 text-xs text-muted-foreground" data-testid="exec-disclaimer">{t("controlCenter.exec.disclaimer")}</p>

      <div className="mb-4 flex flex-wrap items-end gap-3" data-testid="exec-filters">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("controlCenter.exec.period")}</span>
          <select
            className="min-h-11 rounded-lg border bg-background px-3"
            value={period}
            onChange={(e) => setPeriod(e.target.value as (typeof PERIODS)[number])}
            data-testid="exec-period"
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>{t(`controlCenter.exec.periods.${p}`)}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("controlCenter.exec.product")}</span>
          <select
            className="min-h-11 rounded-lg border bg-background px-3"
            value={product}
            onChange={(e) => setProduct(e.target.value as "all" | "marketplace" | "business")}
            data-testid="exec-product"
          >
            {productOptions.map((p) => (
              <option key={p} value={p}>{t(`controlCenter.exec.products.${p}`)}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t("controlCenter.exec.market")}</span>
          <select
            className="min-h-11 rounded-lg border bg-background px-3"
            value={market}
            onChange={(e) => setMarket(e.target.value)}
            data-testid="exec-market"
          >
            {allowedMarkets.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-lg border bg-background px-3 text-sm"
          onClick={() => void exportCsv()}
          data-testid="exec-export-csv"
        >
          {t("controlCenter.exec.exportCsv")}
        </button>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-lg border bg-background px-3 text-sm"
          onClick={() => setShowDefinitions((v) => !v)}
          data-testid="exec-toggle-definitions"
        >
          {showDefinitions ? t("controlCenter.exec.hideDefinitions") : t("controlCenter.exec.showDefinitions")}
        </button>
      </div>

      {q.isLoading && <p className="text-sm text-muted-foreground" role="status">{t("states.loading")}</p>}
      {q.error && (
        <p className="text-sm text-destructive" role="alert" data-testid="exec-error">
          {t("controlCenter.exec.loadFailed")}
        </p>
      )}

      {q.data && (
        <>
          <p className="mb-3 text-xs text-muted-foreground" data-testid="exec-window">
            {t("controlCenter.exec.window", {
              from: q.data.window.from.slice(0, 10),
              to: q.data.window.to.slice(0, 10),
              tz: q.data.window.timeZone,
            })}
            {!q.data.doubleCountGuard.ok ? ` · ${t("controlCenter.exec.doubleCountWarn")}` : ""}
          </p>
          {q.data.billingProjection && (
            <p className="mb-3 text-xs text-muted-foreground" data-testid="exec-billing-projection">
              {q.data.billingProjection.enabled
                ? t("controlCenter.exec.billingProjectionOn")
                : t("controlCenter.exec.billingProjectionOff")}
            </p>
          )}
          {q.data.intelligence && (
            <p className="mb-3 text-xs text-muted-foreground" data-testid="exec-intelligence">
              {q.data.intelligence.enabled
                ? t("controlCenter.exec.intelligenceOn", {
                    built: q.data.intelligence.summary?.builtCount ?? "—",
                    unavailable: q.data.intelligence.summary?.unavailableCount ?? "—",
                  })
                : t("controlCenter.exec.intelligenceOff")}
            </p>
          )}

          {q.data.intelligence?.enabled && !!q.data.trends?.length && (
            <Card id="exec-trends" title={t("controlCenter.exec.trendsTitle")} className="mb-4">
              {q.data.comparisons && (
                <p className="mb-2 text-xs text-muted-foreground" data-testid="exec-comparisons">
                  {t("controlCenter.exec.comparisons", {
                    curFrom: q.data.comparisons.current.from.slice(0, 10),
                    curTo: q.data.comparisons.current.to.slice(0, 10),
                    prevFrom: q.data.comparisons.previous.from.slice(0, 10),
                    prevTo: q.data.comparisons.previous.to.slice(0, 10),
                    tz: q.data.comparisons.timeZone,
                  })}
                </p>
              )}
              <Figures
                items={q.data.trends.map((tr) => ({
                  label: `${labelOf(tr.key)} (${t(`controlCenter.exec.trend.${tr.direction}`)})`,
                  value: formatTrendDelta(tr, t("controlCenter.exec.state.unavailable")),
                  tone: tr.direction === "down" ? "warn" : "ok",
                  testid: `exec-trend-${tr.key}`,
                }))}
              />
            </Card>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {section("marketplace", q.data.byProduct.marketplace)}
            {section("business", q.data.byProduct.business)}
            {section("shared", q.data.byProduct.shared)}
          </div>

          {showDefinitions && !!q.data.definitions?.length && (
            <div className="mt-4 overflow-x-auto" data-testid="exec-definitions">
              <h2 className="mb-2 text-sm font-medium">{t("controlCenter.exec.definitionsTitle")}</h2>
              <table className="w-full min-w-[64rem] border-collapse text-start text-xs">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">{t("controlCenter.exec.def.key")}</th>
                    <th className="p-2">{t("controlCenter.exec.def.evidence")}</th>
                    <th className="p-2">{t("controlCenter.exec.def.formula")}</th>
                    <th className="p-2">{t("controlCenter.exec.def.sot")}</th>
                    <th className="p-2">{t("controlCenter.exec.def.currency")}</th>
                    <th className="p-2">{t("controlCenter.exec.def.period")}</th>
                    <th className="p-2">{t("controlCenter.exec.def.limitations")}</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.definitions.map((d) => (
                    <tr key={d.key} className="border-b align-top" data-testid={`exec-def-${d.key}`}>
                      <td className="p-2 font-medium">{labelOf(d.key)}</td>
                      <td className="p-2">{d.evidence}</td>
                      <td className="p-2">{d.formula}</td>
                      <td className="p-2">{d.sourceOfTruth}</td>
                      <td className="p-2">{d.currency}</td>
                      <td className="p-2">{d.period} · {d.timeZone} · {d.freshness}</td>
                      <td className="p-2">{d.limitations}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!!q.data.drilldowns?.length && (
            <ul className="mt-4 flex flex-wrap gap-3 text-sm" data-testid="exec-drilldowns">
              {q.data.drilldowns.map((d) => (
                <li key={d.key}>
                  <a className="underline underline-offset-2" href={d.href}>
                    {langAr ? d.labelAr : d.labelEn}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {!q.data.metrics.length && (
            <p className="text-sm text-muted-foreground" data-testid="exec-empty">{t("controlCenter.exec.noScopes")}</p>
          )}
        </>
      )}
    </div>
  );
}
