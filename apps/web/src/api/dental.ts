// "My dental care" on the patient web (3 Dec 2026), the same journey as the app (apps/mobile src/modules/dental/api.ts). Routes: kiorex-platform
// apps/api/src/dental-care (GET/POST /me/dental/links, DELETE /me/dental/links/:id, GET /me/dental, POST /me/dental/links/:id/appointment-request).
// Behind the launch-locked flag `dental.patient_app` (403 FEATURE_DISABLED renders "unavailable"). The clinic is the source of truth and books the
// visit; Kiorly reads the plan live and stores nothing beyond the link.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D>; DELETE<D>(p: string): R<D> };
const BASE = "/api/v1";

export const DENTAL_FLAG = "dental.patient_app";
export interface DentalItem { id: string; procedureCode: string; tooth?: number; surfaces?: string[]; status: string; sessionsPlanned: number; sessionsDone: number; priceMinor: number | null }
export interface DentalPlan { id: string; version: number; state: string; phases: { phase: number; items: DentalItem[] }[]; totalMinor: number | null; currency: string }
export interface DentalClinicHome { id: string; linkId: string; clinic: { id: string; name: string }; plans: DentalPlan[]; appointments: { id: string; start: string; end: string; state: string; reason: string }[]; recalls: { id: string; kind: string; dueOn: string }[]; unavailable?: boolean }

export const planProgress = (p: Pick<DentalPlan, "phases">) => { const items = p.phases.flatMap((x) => x.items); return { done: items.filter((i) => i.status === "DONE").length, total: items.length }; };
/** The plan to put first: one waiting for the patient (presented) or in progress, then accepted, then completed. */
export const planRank = (state: string) => ({ PRESENTED: 0, IN_PROGRESS: 1, ACCEPTED: 2, COMPLETED: 3 } as Record<string, number>)[state] ?? 4;
export const sortPlans = (plans: DentalPlan[]) => [...plans].sort((a, b) => planRank(a.state) - planRank(b.state) || b.version - a.version);
export const nextVisit = (h: Pick<DentalClinicHome, "appointments">, now = Date.now()) => h.appointments.filter((a) => (a.state === "BOOKED" || a.state === "CONFIRMED") && Date.parse(a.start) > now).sort((a, b) => a.start.localeCompare(b.start))[0] ?? null;
/** Codes come from the clinic: upper-cased, spaces and other punctuation dropped. Dashes stay, as the API accepts them (^[A-Za-z0-9-]{4,20}$). */
export const cleanCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9-]/g, "");
export const linkFormValid = (orgRef: string, code: string) => /^[A-Za-z0-9_.:~-]{1,80}$/.test(orgRef.trim()) && cleanCode(code).length >= 4 && cleanCode(code).length <= 20;
/** The total is shown only when the clinic priced every item; otherwise it is hidden, never shown as zero. */
export const showTotal = (p: Pick<DentalPlan, "totalMinor">) => p.totalMinor !== null;
export const linkErrorKey = (code: string | undefined) => (code === "LINK_CODE_INVALID" ? "LINK_CODE_INVALID" : code === "DENTAL_UNAVAILABLE" || code === "FEATURE_DISABLED" ? "UNAVAILABLE" : "GENERIC");

export const dentalKeys = { home: ["dental", "home"] as const };
export const useDentalHome = () => useQuery({ queryKey: dentalKeys.home, retry: 0, queryFn: () => unwrap(raw.GET<{ items: DentalClinicHome[] }>(`${BASE}/me/dental`)) });
export function useLinkDental() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { orgRef: string; code: string }) => unwrap(raw.POST<{ id: string; clinicName: string }>(`${BASE}/me/dental/links`, { body: { orgRef: b.orgRef.trim(), code: cleanCode(b.code) } })), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["dental"] }); } });
}
export const useRequestDentalVisit = () => useMutation({ mutationFn: (linkId: string) => unwrap(raw.POST<{ duplicate: boolean }>(`${BASE}/me/dental/links/${encodeURIComponent(linkId)}/appointment-request`, { body: {} })) });
export function useUnlinkDental() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (linkId: string) => unwrap(raw.DELETE<{ revoked: boolean }>(`${BASE}/me/dental/links/${encodeURIComponent(linkId)}`)), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["dental"] }); } });
}
