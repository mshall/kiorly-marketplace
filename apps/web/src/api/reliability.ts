// Patient reliability record (kiorly.patient_reliability): the patient's own, private view. Facts only; the patient can dispute any negative entry.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D>; PUT<D>(p: string, o?: { body?: unknown }): R<D> };

export type FactKind = "ATTENDED" | "NO_SHOW" | "LATE_CANCEL" | "PAYMENT_SETTLED" | "PAYMENT_OVERDUE";
export type Bi = { en: string; ar: string };
export interface RelEntry { id: string; kind: FactKind; providerType: string; providerName: string | null; occurredAt: string; expiresAt: string; status: "ACTIVE" | "DISPUTED" | "EXCUSED" | "REMOVED"; urgent: boolean; excuseCode: string | null; disputable: boolean; dispute: { id: string; status: "OPEN" | "UPHELD" | "REJECTED"; reasonCode: string; resolutionReason: string | null; createdAt: string; resolvedAt: string | null } | null }
export interface RelSanction { id: string; kind: "WARNING" | "SUSPENSION"; status: "ACTIVE" | "APPEALED" | "LIFTED" | "UPHELD"; reason: string; createdAt: string; endsAt: string | null; appealable: boolean; appealDecision: string | null; appealReason: string | null }
export interface MyReliability {
  summary: { indicator: "RELIABLE" | "NEW" | "NOTE"; label: Bi; bookingsConsidered: number; attended: number; noShows: number; lateCancellations: number; overduePayments: number; settledPayments: number };
  window: { bookings: number; months: number };
  depositMayApply: boolean;
  badge: { available: boolean; earned: boolean; granted: boolean; consent: boolean; visible: boolean; minAttended: number };
  badgeLabel: Bi;
  entries: RelEntry[];
  sanctions: RelSanction[];
  purpose: string;
}
export const DISPUTE_REASONS = ["DID_ATTEND", "PROVIDER_CANCELLED", "WRONG_PERSON", "EMERGENCY", "PAID_ALREADY", "OTHER"] as const;
export const bi = (lang: string, v: Bi) => (lang.startsWith("ar") ? v.ar : v.en);

const KEY = ["me", "reliability"];
export const useMyReliability = () => useQuery({ queryKey: KEY, retry: 0, queryFn: () => unwrap(raw.GET<MyReliability>("/api/v1/me/reliability")) });
export function useDispute() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { id: string; reasonCode: string; note?: string }) => unwrap(raw.POST<{ id: string; status: string }>(`/api/v1/me/reliability/entries/${encodeURIComponent(b.id)}/dispute`, { body: { reasonCode: b.reasonCode, ...(b.note ? { note: b.note } : {}) } })), onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
}
export function useBadgeConsent() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (visible: boolean) => unwrap(raw.PUT<{ visible: boolean }>("/api/v1/me/reliability/badge", { body: { visible } })), onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
}
export function useAppeal() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { id: string; note: string }) => unwrap(raw.POST<{ id: string; status: string }>(`/api/v1/me/account-sanctions/${encodeURIComponent(b.id)}/appeal`, { body: { note: b.note } })), onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
}
