import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Patient reliability record (kiorly.patient_reliability): disputes, conduct cases, appeals, rules and wording. Every decision needs a reason and is audited by the API. */
export type Bi = { en: string; ar: string };
export type WordingKey = "RELIABLE" | "NEW" | "NOTE_NO_SHOWS" | "NOTE_LATE_CANCELS" | "NOTE_OVERDUE" | "VALUED";
export interface RelConfig { windowBookings: number; windowMonths: number; newPatientMinBookings: number; lateCancelHours: Record<string, number>; depositNoShowThreshold: number; depositAmountMinor: number; badgeMinAttended: number; shareAcrossProviders: boolean; wording: Record<WordingKey, Bi>; version: number; updatedAt: string | null; updatedBy: string | null }
export interface RelDispute { id: string; sub: string; reasonCode: string; note: string | null; status: string; createdAt: string; resolutionReason: string | null; fact: { id: string; kind: string; providerType: string; providerKey: string; occurredAt: string; sourceType: string; sourceRef: string } | null }
export interface RelConduct { id: string; sub: string; providerKey: string; bookingRef: string; category: string; note: string | null; status: string; outcome: string | null; reason: string | null; createdAt: string }
export interface RelSanction { id: string; sub: string; kind: string; reason: string; status: string; endsAt: string | null; appealNote: string | null; appealedAt: string | null; createdAt: string }
export interface RelPreview { indicator: "RELIABLE" | "NEW" | "NOTE"; label: Bi; valuedPatient: Bi | null; depositAdvised: boolean; facts: { bookingsConsidered: number; noShows: number; lateCancellations: number; overduePayments: number } }
export interface RelAudit { id: string; actor: string; action: string; resource: string; resourceId: string | null; metadata: Record<string, unknown> | null; createdAt: string }

const KEY = ["reliability"] as const;
const q = encodeURIComponent;
const useInv = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries({ queryKey: KEY }); };
export const useRelConfig = () => useQuery({ queryKey: [...KEY, "config"], queryFn: () => rawApi<RelConfig>("GET", "/admin/reliability/config") });
export const useSaveRelConfig = () => { const inv = useInv(); return useMutation({ mutationFn: (b: Partial<RelConfig> & { reason: string }) => rawApi<RelConfig>("PUT", "/admin/reliability/config", b), onSuccess: inv }); };
export const useRelDisputes = (status: string) => useQuery({ queryKey: [...KEY, "disputes", status], queryFn: () => rawApi<RelDispute[]>("GET", `/admin/reliability/disputes?status=${q(status)}`) });
export const useResolveDispute = () => { const inv = useInv(); return useMutation({ mutationFn: (v: { id: string; decision: "UPHOLD" | "REJECT"; reason: string }) => rawApi("POST", `/admin/reliability/disputes/${q(v.id)}/resolve`, { decision: v.decision, reason: v.reason }), onSuccess: inv }); };
export const useRelConduct = (status: string) => useQuery({ queryKey: [...KEY, "conduct", status], queryFn: () => rawApi<RelConduct[]>("GET", `/admin/reliability/conduct?status=${q(status)}`) });
export const useDecideConduct = () => { const inv = useInv(); return useMutation({ mutationFn: (v: { id: string; action: "WARN" | "SUSPEND" | "DISMISS"; reason: string; days?: number }) => rawApi("POST", `/admin/reliability/conduct/${q(v.id)}/decide`, { action: v.action, reason: v.reason, ...(v.days ? { days: v.days } : {}) }), onSuccess: inv }); };
export const useRelSanctions = (status: string) => useQuery({ queryKey: [...KEY, "sanctions", status], queryFn: () => rawApi<RelSanction[]>("GET", `/admin/reliability/sanctions?status=${q(status)}`) });
export const useDecideAppeal = () => { const inv = useInv(); return useMutation({ mutationFn: (v: { id: string; decision: "LIFT" | "UPHOLD"; reason: string }) => rawApi("POST", `/admin/reliability/sanctions/${q(v.id)}/appeal-decision`, { decision: v.decision, reason: v.reason }), onSuccess: inv }); };
export const useRelPreview = (sub: string) => useQuery({ queryKey: [...KEY, "preview", sub], enabled: !!sub, retry: 0, queryFn: () => rawApi<RelPreview>("GET", `/admin/reliability/patients/${q(sub)}/preview`) });
export const useRelAudit = () => useQuery({ queryKey: [...KEY, "audit"], queryFn: () => rawApi<RelAudit[]>("GET", "/admin/reliability/audit?take=100") });

/** Same rendering as the API: `{n}`, `{total}` and `{n:one|many}`. */
export const fill = (t: string, v: Record<string, number>) => t.replace(/\{(\w+)(?::([^|}]*)\|([^}]*))?\}/g, (_: string, k: string, one?: string, many?: string) => (one !== undefined ? (v[k] === 1 ? one : many!) : String(v[k] ?? "")));
