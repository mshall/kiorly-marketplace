// Patient app: "My dental care". Routes (kiorly-platform apps/api/src/dental-care): GET/POST /me/dental/links, DELETE /me/dental/links/:id, GET /me/dental, POST /me/dental/links/:id/appointment-request.
// Behind the launch-locked flag `dental.patient_app` (needs counsel sign-off): a 403 FEATURE_DISABLED renders "unavailable". The clinic is the source of truth; nothing is stored on the phone beyond the query cache.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, send } from "@/api/client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D>; DELETE<D>(p: string): R<D> };
export const DENTAL_FLAG = "dental.patient_app";
const BASE = "/api/v1";

export interface DentalItem { id: string; procedureCode: string; tooth?: number; surfaces?: string[]; status: string; sessionsPlanned: number; sessionsDone: number; priceMinor: number | null }
export interface DentalPlan { id: string; version: number; state: string; phases: { phase: number; items: DentalItem[] }[]; totalMinor: number | null; currency: string }
export interface DentalClinicHome { id: string; linkId: string; clinic: { id: string; name: string }; plans: DentalPlan[]; appointments: { id: string; start: string; end: string; state: string; reason: string }[]; recalls: { id: string; kind: string; dueOn: string }[]; unavailable?: boolean }
export const dentalKeys = { home: ["dental", "home"] as const, links: ["dental", "links"] as const };

/** Shown items only: cancelled plans never reach the app; progress counts finished items against all items. */
export const planProgress = (p: Pick<DentalPlan, "phases">) => { const items = p.phases.flatMap((x) => x.items); return { done: items.filter((i) => i.status === "DONE").length, total: items.length }; };
/** The plan to put first: one the patient should look at (presented) or that is in progress, then accepted, then completed. */
export const planRank = (state: string) => ({ PRESENTED: 0, IN_PROGRESS: 1, ACCEPTED: 2, COMPLETED: 3 } as Record<string, number>)[state] ?? 4;
export const sortPlans = (plans: DentalPlan[]) => [...plans].sort((a, b) => planRank(a.state) - planRank(b.state) || b.version - a.version);
export const nextVisit = (h: Pick<DentalClinicHome, "appointments">, now = Date.now()) => h.appointments.filter((a) => (a.state === "BOOKED" || a.state === "CONFIRMED") && Date.parse(a.start) > now).sort((a, b) => a.start.localeCompare(b.start))[0] ?? null;
/** The one-time code is sent exactly as the clinic gave it (dashes and letter case kept, e.g. `DENTAL-OK`); only surrounding spaces are trimmed. The API accepts up to 20 characters. */
export const cleanCode = (s: string) => s.trim();
export const linkFormValid = (orgRef: string, code: string) => /^[A-Za-z0-9_.:~-]{1,80}$/.test(orgRef.trim()) && cleanCode(code).length >= 4 && cleanCode(code).length <= 20;
/** Prices are shown only when the clinic priced every item; otherwise the total is hidden, never shown as zero. */
export const showTotal = (p: Pick<DentalPlan, "totalMinor">) => p.totalMinor !== null;
export const linkErrorKey = (code: string | undefined) => (code === "LINK_CODE_INVALID" ? "LINK_CODE_INVALID" : code === "DENTAL_UNAVAILABLE" ? "UNAVAILABLE" : code === "FEATURE_DISABLED" ? "UNAVAILABLE" : "GENERIC");

export const useDentalHome = () => useQuery({ queryKey: dentalKeys.home, retry: 0, queryFn: () => send(raw.GET<{ items: DentalClinicHome[] }>(`${BASE}/me/dental`)) });
export function useLinkDental() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { orgRef: string; code: string }) => send(raw.POST<{ id: string; clinicName: string }>(`${BASE}/me/dental/links`, { body: { orgRef: b.orgRef.trim(), code: cleanCode(b.code) } })), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["dental"] }); } });
}
export function useRequestDentalVisit() { return useMutation({ mutationFn: (linkId: string) => send(raw.POST<{ duplicate: boolean }>(`${BASE}/me/dental/links/${encodeURIComponent(linkId)}/appointment-request`, { body: {} })) }); }
export function useUnlinkDental() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (linkId: string) => send(raw.DELETE<{ revoked: boolean }>(`${BASE}/me/dental/links/${encodeURIComponent(linkId)}`)), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["dental"] }); } });
}
