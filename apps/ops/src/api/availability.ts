import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Availability policy console (Depth Master 04): the API decides who may read and who may change; this only carries the requests. */
export type Mode = "INTERNAL_TEST" | "INVESTOR_DEMO" | "PUBLIC_PRELAUNCH" | "LIVE";
export interface Version { id: string; version: number; mode: Mode; paused: boolean; status: "DRAFT" | "APPROVED" | "REJECTED"; effectiveFrom: string | null; note: string; rollbackOf: string | null; emergency: boolean; createdBy: string; approvedBy: string | null; createdAt: string }
export interface Decision { state: string; bookingOpen: boolean; showProviderCount: boolean; publicNotice: string | null; cta: string; label: string | null; indexable: boolean; reasons: string[] }
export interface Readiness { market: string; decision: Decision; inForce: Version | null; upcoming: Version | null; history: Version[]; asOf: string }
export interface Waiting { service: string; district: string | null; kind: string; waiting: number }
export interface NoticeResult { dryRun: boolean; wouldSend?: number; sent?: number; failed?: number; messageClass: string; wording: "PROPOSED" }

const K = "availability";
const base = (m: string) => `/admin/availability/${encodeURIComponent(m)}`;
export const useReadiness = (m: string) => useQuery({ queryKey: [K, m, "readiness"], retry: 0, queryFn: () => rawApi<Readiness>("GET", base(m)) });
export const useWaiting = (m: string) => useQuery({ queryKey: [K, m, "interest"], retry: 0, queryFn: () => rawApi<Waiting[]>("GET", `${base(m)}/interest`) });
export const usePolicyAction = (m: string) => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: { path: string; body: unknown }) => rawApi<unknown>("POST", `${base(m)}/${v.path}`, v.body), onSettled: () => void qc.invalidateQueries({ queryKey: [K, m] }) });
};
export const useLaunchNotice = (m: string) => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (body: { service?: string; dryRun: boolean; messageClass: "TRANSACTIONAL" | "MARKETING" }) => rawApi<NoticeResult>("POST", `${base(m)}/launch-notices`, body), onSettled: () => void qc.invalidateQueries({ queryKey: [K, m, "interest"] }) });
};
