import { useTranslation } from "react-i18next";
import { StatusChip, type Tone } from "@/components/kit";
import { fmtMinor } from "@/api/ccUnitEconomics";

/** Provider 360 revenue block (CONTROL_CENTER_PROVIDER_REVENUE_ENABLED, OFF by default; BUSINESS_FINANCE read). Shape: control-center-provider-revenue.ts. */
export type ProviderRevenue = {
  status: "VERIFIED" | "STALE" | "PARTIAL" | "UNAVAILABLE";
  statusReasons: string[];
  source: { door: string | null; freshness: string; asOf: string | null; fetchedAt: string | null; ageSeconds: number | null; staleAfterSeconds: number };
  totalsByCurrency: Array<{ currency: string; paidMrrMinor: number; paidArrMinor: number; atRiskMrrMinor: number; atRiskArrMinor: number; paidSubscriptions: number; atRiskSubscriptions: number }> | null;
  subscriptions: Array<{ subscriptionId: string | null; product: string; subscriptionStatus: string; currency: string | null; billingInterval: string; mrrClass: "PAID" | "AT_RISK" | "EXCLUDED"; contractedRecurringMinor: number | null; renewalAt: string | null; renewalState: string }>;
  opportunities: Array<{ ruleId: "TRIAL_CONVERSION" | "PRODUCT_REPORTED_EXPANSION" | "AT_RISK_RECOVERY"; subscriptionId: string | null; product: string; potentialMonthlyMinor: number; currency: string }>;
};

const TONE: Record<ProviderRevenue["status"], Tone> = { VERIFIED: "success", STALE: "warning", PARTIAL: "warning", UNAVAILABLE: "danger" };
const money = (n: number | null | undefined): string => (n == null ? "" : fmtMinor(String(Math.trunc(n))));

export function ProviderRevenueBlock({ revenue: r }: { revenue: ProviderRevenue }) {
  const { t } = useTranslation();
  const reason = (code: string) => t(`controlCenter.prov.revenue.reasons.${code}`, { defaultValue: code });
  return (
    <section className="space-y-3 rounded border p-3 text-sm" data-testid="prov-revenue">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{t("controlCenter.prov.revenue.title")}</h3>
        <StatusChip tone={TONE[r.status]} data-testid="prov-revenue-status">{t(`controlCenter.prov.revenue.statuses.${r.status}`)}</StatusChip>
        {r.source.asOf && <span className="text-xs text-muted-foreground">{r.source.asOf}</span>}
      </div>
      {r.statusReasons.length > 0 && <ul className="list-disc ps-5 text-xs text-muted-foreground" data-testid="prov-revenue-reasons">{r.statusReasons.map((c) => <li key={c}>{reason(c)}</li>)}</ul>}
      {r.totalsByCurrency == null ? (
        <p className="text-muted-foreground" data-testid="prov-revenue-unavailable">{t("controlCenter.prov.revenue.labels.unavailableNotZero")}</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2" data-testid="prov-revenue-totals">
          {r.totalsByCurrency.map((c) => (
            <li key={c.currency} className="rounded border p-2" data-testid={`prov-revenue-${c.currency}`}>
              <div className="font-medium">{c.currency}</div>
              <div>{t("controlCenter.prov.revenue.mrrClass.PAID")}: <span className="kx-label-num">{money(c.paidMrrMinor)}</span></div>
              <div className="text-xs text-muted-foreground">{t("controlCenter.prov.revenue.arr")}: <span className="kx-label-num">{money(c.paidArrMinor)}</span></div>
              <div className="text-xs">{t("controlCenter.prov.revenue.mrrClass.AT_RISK")}: <span className="kx-label-num">{money(c.atRiskMrrMinor)}</span></div>
            </li>
          ))}
        </ul>
      )}
      {r.subscriptions.length > 0 && (
        <ul className="space-y-1" data-testid="prov-revenue-subs">
          {r.subscriptions.map((s, i) => (
            <li key={s.subscriptionId ?? i} className="flex flex-wrap gap-2 border-b border-dashed py-1">
              <span className="font-medium">{s.product}</span><span>{s.subscriptionStatus}</span>
              <span className="kx-label-num">{s.contractedRecurringMinor == null ? t("controlCenter.prov.revenue.unavailable") : `${money(s.contractedRecurringMinor)} ${s.currency ?? ""}`}</span>
              <span className="text-xs text-muted-foreground">{t(`controlCenter.prov.revenue.mrrClass.${s.mrrClass}`)}</span>
            </li>
          ))}
        </ul>
      )}
      {r.opportunities.length > 0 && (
        <div data-testid="prov-revenue-opps">
          <p className="text-xs text-muted-foreground">{t("controlCenter.prov.revenue.labels.notContracted")}</p>
          <ul className="space-y-1">
            {r.opportunities.map((o, i) => (
              <li key={`${o.ruleId}-${o.subscriptionId ?? i}`} className="flex flex-wrap gap-2">
                <StatusChip tone="neutral">{t("controlCenter.prov.revenue.labels.potential")}</StatusChip>
                <span>{t(`controlCenter.prov.revenue.rules.${o.ruleId}`)}</span>
                <span className="kx-label-num">{money(o.potentialMonthlyMinor)} {o.currency}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground" data-testid="prov-revenue-founder">{t("controlCenter.prov.revenue.labels.needsFounder")}</p>
      <p className="text-xs text-muted-foreground">{t("controlCenter.prov.revenue.labels.noCrossCurrency")}</p>
    </section>
  );
}
