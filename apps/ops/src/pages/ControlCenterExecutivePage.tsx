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
  note?: string;
  limitation?: string;
};

type ExecResponse = {
  generatedAt: string;
  filters: { period: string; product: string; market: string };
  window: { from: string; to: string; timeZone: string };
  currencyDefault: string;
  doubleCountGuard: { moneyCrossProductForbidden: boolean; ok: boolean };
  billingProjection?: { enabled: boolean; enableWith?: string; defaultSafe?: boolean };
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

/**
 * Control Center executive dashboard — authoritative aggregates from GET …/control-center/executive.
 * Never fabricates zeros: unavailable / forbidden / estimated stay labelled.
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
            tone: m.state === "ok" ? "ok" : "warn",
            testid: `exec-${id}-${m.key}`,
          }))}
        />
        <ul className="mt-3 space-y-1 text-xs text-muted-foreground" data-testid={`exec-${id}-notes`}>
          {items.filter((m) => m.note || m.limitation || m.isRevenue === false).slice(0, 6).map((m) => (
            <li key={`${m.key}-note`}>
              <span className="font-medium">{labelOf(m.key)}:</span>{" "}
              {m.isRevenue === false ? t("controlCenter.exec.notRevenue") + " " : ""}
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
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {section("marketplace", q.data.byProduct.marketplace)}
            {section("business", q.data.byProduct.business)}
            {section("shared", q.data.byProduct.shared)}
          </div>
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
