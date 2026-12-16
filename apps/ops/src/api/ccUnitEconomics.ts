import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Unit economics and manual cost lines. Amounts travel as digit strings in minor units; currencies are never summed or converted. */
export const UE_API = "/admin/internal/control-center/unit-economics";
export const COST_CATEGORIES = ["CLOUD_HOSTING", "CLOUD_DATA", "PSP_FEES", "MESSAGING_COMMS", "THIRD_PARTY_SERVICES", "SUPPORT_TOOLING", "SOFTWARE_LICENCES", "OTHER_VARIABLE", "ACQUISITION_PAID", "ACQUISITION_OTHER"] as const;
export const COST_SOURCE_CLASSES = ["ACTUAL_INVOICED", "ACTUAL_ACCRUED", "ALLOCATED", "ESTIMATED", "FORECAST", "UNAVAILABLE"] as const;
export const COST_CURRENCIES = ["EGP", "USD", "EUR", "SAR", "AED", "GBP"] as const;

export interface UeKpi { key?: string; status: "OK" | "UNAVAILABLE"; reason?: string; value?: string }
export interface UeCurrency {
  currency: string; revenueMinor: string | null; costMinor: string | null; acquisitionMinor: string;
  costBySection: { DIRECT: string; VARIABLE_OPEX: string }; basis: "ACTUAL" | "ESTIMATED";
  complete: boolean; incompleteReasons: string[]; contribution: UeKpi; contributionMarginPct: UeKpi;
}
export interface UeContribution {
  period: string; label: string; revenueFeed: "NOT_CONNECTED"; revenueFeedReason: string;
  perCurrency: Record<string, UeCurrency>; combined: { status: "UNAVAILABLE"; reason: string } | null;
  excluded: Array<{ ref: string; reason: string }>;
}
export interface CostLine {
  id: string; category: string; amountMinor: string | null; currency: string; period: string; sourceClass: string; owner: string; vendor: string | null;
  sourceRef: string | null; note: string; status: "PENDING_CHECK" | "APPROVED" | "REJECTED"; makerSub: string; checkerSub: string | null; supersedesId: string | null;
}

/** Digit string in minor units to a grouped major-unit string (2 decimals; every currency this module accepts has exponent 2). */
export function fmtMinor(minor: string | null | undefined): string {
  if (minor == null || !/^-?\d+$/.test(minor)) return "";
  const neg = minor.startsWith("-"); const d = neg ? minor.slice(1) : minor;
  const p = d.padStart(3, "0"); const whole = p.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ","); const frac = p.slice(-2);
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

const key = (period: string) => ["cc-unit-economics", period] as const;

export const useContribution = (period: string) =>
  useQuery({ queryKey: [...key(period), "contribution"], queryFn: () => rawApi<UeContribution>("GET", `${UE_API}/contribution?period=${encodeURIComponent(period)}`), retry: false, refetchOnWindowFocus: false, enabled: !!period });
export const useCostLines = (period: string) =>
  useQuery({ queryKey: [...key(period), "lines"], queryFn: () => rawApi<CostLine[]>("GET", `${UE_API}/cost-lines?period=${encodeURIComponent(period)}`), retry: false, refetchOnWindowFocus: false, enabled: !!period });

export function useCostLineActions(period: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: key(period) });
  const submit = useMutation({ mutationFn: (body: Record<string, unknown>) => rawApi("POST", `${UE_API}/cost-lines`, body), onSuccess: done });
  const decide = useMutation({ mutationFn: (v: { id: string; decision: "APPROVE" | "REJECT"; reason?: string }) => rawApi("POST", `${UE_API}/cost-lines/${encodeURIComponent(v.id)}/decision`, { decision: v.decision, reason: v.reason }), onSuccess: done });
  return { submit, decide };
}
