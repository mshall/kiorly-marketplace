// PASSPORT V3 g5 s11: Patient App & Marketplace Growth. One read-only view over /api/v1/admin/passport-v3/app-growth/view (aggregates only, small cells already suppressed by the server).
import { useQuery } from "@tanstack/react-query";
import { rawApi } from "./client";

export type AppGrowthView = "COMMERCIAL" | "TEST_SYNTHETIC";
export interface AppMetricDto {
  id: string; label: string; unit: string; value: number | null; status: "MEASURED" | "UNAVAILABLE" | "SUPPRESSED";
  numerator?: number | null; denominator?: number | null; formula: string; ci95?: { low: number; high: number } | null; reason?: string; note?: string;
}
export interface AppGrowthDto {
  view: AppGrowthView; label: string; dictionaryVersion: string; window: { from: string; to: string }; minCell: number; forecastsIncluded: false; market: string;
  attribution: { confidence: "HIGH" | "PARTIAL" | "NONE"; deterministicRoutesOnly: true; attributedFirstOpens: number; unattributedFirstOpens: number; note: string };
  funnel: { key: string; value: number | null; suppressed: boolean }[]; metrics: AppMetricDto[];
  comparator: { treated: number; holdout: number; treatedActivated: number; holdoutActivated: number; state: "AVAILABLE" | "UNAVAILABLE" };
  exclusions: { synthetic: number; staff: number; duplicates: number; cancelledBookings: number; consentDropped: number }; definitions: string[];
}
export const useAppGrowth = (r: { view: AppGrowthView; days: number; market?: string }) => useQuery({
  queryKey: ["passport-v3", "app-growth", r],
  queryFn: () => {
    const to = new Date(); const from = new Date(to.getTime() - r.days * 86_400_000);
    const p = new URLSearchParams({ view: r.view, from: from.toISOString(), to: to.toISOString() }); if (r.market) p.set("market", r.market);
    return rawApi<AppGrowthDto>("GET", `/admin/passport-v3/app-growth/view?${p.toString()}`);
  },
});
