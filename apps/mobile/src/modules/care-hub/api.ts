// My care follow-up and the Customer Resolution Center (kiorly.patient_care_hub, kiorly.resolution_center): the SAME server APIs as the web.
// The routes are not in the generated client yet, so they go through the typed client with a path cast (as passport.ts does).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, send } from "@/api/client";

export interface CareLoop { id: string; kind: string; owner: string; dueAt: string; overdue: boolean; status: string; caseId: string | null }
export interface CalItem { kind: string; at: string; title: string | null; status: string | null; link: string }
export interface Reminder { id: string; name: string; times: string[]; startsOn: string; endsOn: string | null }
export interface Expenses { totals: Record<string, { paidMinor: number; refundedMinor: number; netMinor: number; pendingRefundMinor: number }> }
export interface Guide { intent: string; route: string | null; emergency: boolean; emergencyNumber?: string }
export interface Case { id: string; category: string; status: string; severity: string; summary: string; resolveDueAt: string; overdue: boolean; outcome: string | null; emergency?: boolean }
export interface CaseDetail extends Case { events: { type: string; note: string | null; at: string }[] }

type Loose = { GET(p: string): Promise<never>; POST(p: string, o?: unknown): Promise<never>; DELETE(p: string): Promise<never> };
const raw = api as unknown as Loose;
const ME = "/api/v1/me";
const get = <T,>(p: string) => send(raw.GET(`${ME}${p}`) as never) as Promise<T>;
const post = <T,>(p: string, body: unknown) => send(raw.POST(`${ME}${p}`, { body }) as never) as Promise<T>;
const del = <T,>(p: string) => send(raw.DELETE(`${ME}${p}`) as never) as Promise<T>;

export const useLoops = () => useQuery({ queryKey: ["care-hub", "loops"], retry: 0, queryFn: () => get<CareLoop[]>("/care/loops") });
export const useCareCalendar = () => useQuery({ queryKey: ["care-hub", "calendar"], retry: 0, queryFn: () => get<{ items: CalItem[] }>("/care/calendar") });
export const useExpenses = () => useQuery({ queryKey: ["care-hub", "expenses"], retry: 0, queryFn: () => get<Expenses>("/care/expenses") });
export const useReminders = () => useQuery({ queryKey: ["care-hub", "reminders"], retry: 0, queryFn: () => get<Reminder[]>("/care/medicine-reminders") });
export const useGuide = () => useMutation({ mutationFn: (text: string) => post<Guide>("/care/navigator", { text }) });
export function useReminderActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["care-hub"] });
  return {
    add: useMutation({ mutationFn: (b: { name: string; times: string[]; startsOn: string; endsOn?: string }) => post<Reminder>("/care/medicine-reminders", b), onSuccess: done }),
    stop: useMutation({ mutationFn: (id: string) => del<{ ok: boolean }>(`/care/medicine-reminders/${encodeURIComponent(id)}`), onSuccess: done }),
  };
}

export const useCases = () => useQuery({ queryKey: ["care-hub", "cases"], retry: 0, queryFn: () => get<Case[]>("/resolution/cases") });
export const useCase = (id: string) => useQuery({ queryKey: ["care-hub", "cases", id], enabled: !!id, retry: 0, queryFn: () => get<CaseDetail>(`/resolution/cases/${encodeURIComponent(id)}`) });
export function useCaseActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["care-hub", "cases"] });
  return {
    open: useMutation({ mutationFn: (b: { category: string; summary: string; requestKey: string }) => post<Case>("/resolution/cases", b), onSuccess: done }),
    comment: useMutation({ mutationFn: (b: { id: string; note: string }) => post(`/resolution/cases/${encodeURIComponent(b.id)}/comment`, { note: b.note }), onSuccess: done }),
    verify: useMutation({ mutationFn: (b: { id: string; confirmed: boolean }) => post(`/resolution/cases/${encodeURIComponent(b.id)}/verify`, { confirmed: b.confirmed }), onSuccess: done }),
  };
}
