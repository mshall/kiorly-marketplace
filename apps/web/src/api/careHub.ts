// V4.2 My care and the Customer Resolution Center (kiorly.patient_care_hub, kiorly.resolution_center). The API is the authority; these are thin hooks.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D>; DELETE<D>(p: string): R<D> };
const get = <D>(p: string) => unwrap(raw.GET<D>(p));
const post = <D>(p: string, body: unknown) => unwrap(raw.POST<D>(p, { body }));

export interface CareLoop { id: string; kind: string; owner: string; dueAt: string; overdue: boolean; status: string; caseId: string | null }
export interface CalItem { kind: string; at: string; title: string | null; status: string | null; link: string }
export interface Reminder { id: string; name: string; times: string[]; startsOn: string; endsOn: string | null }
export interface Expenses { totals: Record<string, { paidMinor: number; refundedMinor: number; netMinor: number; pendingRefundMinor: number }>; items: unknown[] }
export interface Guide { intent: string; route: string | null; emergency: boolean; emergencyNumber?: string }
export interface Case { id: string; category: string; status: string; severity: string; summary: string; resolveDueAt: string; overdue: boolean; outcome: string | null; emergency?: boolean }
export interface CaseDetail extends Case { events: { type: string; note: string | null; at: string }[] }

const ME = "/api/v1/me";
export const useLoops = (on: boolean) => useQuery({ queryKey: ["care", "loops"], enabled: on, retry: 0, queryFn: () => get<CareLoop[]>(`${ME}/care/loops`) });
export const useCareCalendar = (on: boolean) => useQuery({ queryKey: ["care", "calendar"], enabled: on, retry: 0, queryFn: () => get<{ items: CalItem[] }>(`${ME}/care/calendar`) });
export const useExpenses = (on: boolean) => useQuery({ queryKey: ["care", "expenses"], enabled: on, retry: 0, queryFn: () => get<Expenses>(`${ME}/care/expenses`) });
export const useReminders = (on: boolean) => useQuery({ queryKey: ["care", "reminders"], enabled: on, retry: 0, queryFn: () => get<Reminder[]>(`${ME}/care/medicine-reminders`) });
export const useGuide = () => useMutation({ mutationFn: (text: string) => post<Guide>(`${ME}/care/navigator`, { text }) });
export function useReminderActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["care"] });
  return {
    add: useMutation({ mutationFn: (b: { name: string; times: string[]; startsOn: string; endsOn?: string }) => post(`${ME}/care/medicine-reminders`, b), onSuccess: done }),
    stop: useMutation({ mutationFn: (id: string) => unwrap(raw.DELETE(`${ME}/care/medicine-reminders/${encodeURIComponent(id)}`)), onSuccess: done }),
  };
}

const CASES = `${ME}/resolution/cases`;
export const useCases = (on: boolean) => useQuery({ queryKey: ["cases"], enabled: on, retry: 0, queryFn: () => get<Case[]>(CASES) });
export const useCase = (id: string) => useQuery({ queryKey: ["cases", id], retry: 0, queryFn: () => get<CaseDetail>(`${CASES}/${encodeURIComponent(id)}`) });
export function useCaseActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["cases"] });
  return {
    open: useMutation({ mutationFn: (b: { category: string; summary: string; requestKey: string }) => post<Case>(CASES, b), onSuccess: done }),
    comment: useMutation({ mutationFn: (b: { id: string; note: string }) => post(`${CASES}/${encodeURIComponent(b.id)}/comment`, { note: b.note }), onSuccess: done }),
    verify: useMutation({ mutationFn: (b: { id: string; confirmed: boolean }) => post(`${CASES}/${encodeURIComponent(b.id)}/verify`, { confirmed: b.confirmed }), onSuccess: done }),
  };
}
