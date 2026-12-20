import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Internal back office (apps/api/src/ops/internal-dashboards.*): role dashboards, HR directory and access reviews, masked support lookup. */
export type Brand = "marketplace" | "kiorly";
export interface Figure { key: string; value: number | string | null; tone?: "ok" | "warn" | "danger"; unit?: "minor" | "percent" | "days" }
export interface Section { id: string; to?: string; state?: "ok" | "not_built"; figures: Figure[]; rows?: Array<{ key: string; primary: string; secondary?: string; end?: string }> }
export interface InternalDashboard { key: string; brand: Brand; generatedAt: string; sections: Section[] }
export interface StaffMember { id: string; brand: Brand; department: string; displayName: string; workEmail: string; roles: string[]; status: "ACTIVE" | "OFFBOARDED"; onboardedAt: string; offboardedAt?: string | null; offboardReason?: string | null }
export interface AccessReview { id: string; brand: Brand; reviewer: string; decision: string; note?: string | null; createdAt: string }

export const useInternalDashboard = (key: string, brand: Brand) =>
  useQuery({ queryKey: ["internal-dash", key, brand], queryFn: () => rawApi<InternalDashboard>("GET", `/admin/internal/dashboards/${encodeURIComponent(key)}?brand=${brand}`) });
export const useStaff = (brand: Brand) => useQuery({ queryKey: ["internal-staff", brand], queryFn: () => rawApi<StaffMember[]>("GET", `/admin/internal/staff?brand=${brand}`) });
export const useReviews = (brand: Brand) => useQuery({ queryKey: ["internal-reviews", brand], queryFn: () => rawApi<AccessReview[]>("GET", `/admin/internal/access-reviews?brand=${brand}`) });

export function useStaffActions(brand: Brand) {
  const qc = useQueryClient(); const done = () => { void qc.invalidateQueries({ queryKey: ["internal-staff", brand] }); void qc.invalidateQueries({ queryKey: ["internal-dash"] }); };
  return {
    onboard: useMutation({ mutationFn: (b: { displayName: string; workEmail: string; roles: string[] }) => rawApi<StaffMember>("POST", "/admin/internal/staff", { brand, ...b }), onSuccess: done }),
    offboard: useMutation({ mutationFn: (b: { id: string; reason: string }) => rawApi<StaffMember>("POST", `/admin/internal/staff/${encodeURIComponent(b.id)}/offboard`, { reason: b.reason }), onSuccess: done }),
    attest: useMutation({ mutationFn: (b: { decision: "CONFIRMED" | "CHANGES_REQUIRED"; note?: string }) => rawApi<AccessReview>("POST", "/admin/internal/access-reviews", { brand, ...b }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["internal-reviews", brand] }); done(); } }),
  };
}
export const lookupRef = (ref: string) => rawApi<Record<string, unknown>>("GET", `/admin/internal/support/lookup?ref=${encodeURIComponent(ref)}`);
