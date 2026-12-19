// V7-B Personal Health Organizer + My Doctors (native). Not in the generated spec yet: the shared client is used with untyped paths. A retried upload carries the same clientRequestId, so a repeated or
// resumed submit never creates a second item. Nothing here sends titles, names or search text anywhere but to the signed-in account's own organizer.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, send } from "@/api/client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string, o?: unknown): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D>; PATCH<D>(p: string, o: { body: unknown }): R<D>; DELETE<D>(p: string): R<D> };
const B = "/api/v1/me/organizer";
const enc = encodeURIComponent;
const KEY = ["organizer"] as const;

export interface OItem { id: string; category: string; title: string; docDate: string | null; label: { origin: string; verification: string; uploadedBy: string }; version: number; contactName: string | null; status: string; quarantineReason: string | null; deletable: boolean; hasFile: boolean }
export interface Contact { id: string; name: string; specialty: string | null; phone: string | null; connection: string }
export interface Appt { id: string; title: string; startsAt: string; status: string; place: string | null }

export const useOrganizerOverview = () => useQuery({ queryKey: [...KEY, "overview"], retry: false, queryFn: () => send(raw.GET<{ isEmpty: boolean }>(`${B}/overview`)) });
export const useOrganizerItems = (q: string, enabled = true) => useQuery({ queryKey: [...KEY, "items", q], enabled, retry: false, queryFn: () => send(raw.GET<{ items: OItem[] }>(`${B}/items`, { params: { query: q ? { q } : {} } })) });
export const useOrganizerDoctors = (enabled = true) => useQuery({ queryKey: [...KEY, "doctors"], enabled, retry: false, queryFn: () => send(raw.GET<{ contacts: Contact[] }>(`${B}/doctors`)) });
export const useOrganizerAppts = (enabled = true) => useQuery({ queryKey: [...KEY, "appts"], enabled, retry: false, queryFn: () => send(raw.GET<{ appointments: Appt[] }>(`${B}/appointments`)) });

function useOp<V, D>(fn: (v: V) => Promise<D>) { const qc = useQueryClient(); return useMutation({ mutationFn: fn, onSuccess: () => { void qc.invalidateQueries({ queryKey: KEY }); } }); }
export const useAddOrganizerItem = () => useOp((b: Record<string, unknown>) => send(raw.POST<OItem>(`${B}/items`, { body: b })));
export const useArchiveOrganizerItem = () => useOp((v: { id: string; archived: boolean }) => send(raw.POST<OItem>(`${B}/items/${enc(v.id)}/${v.archived ? "archive" : "restore"}`)));
export const useDeleteOrganizerItem = () => useOp((id: string) => send(raw.DELETE<{ ok: boolean }>(`${B}/items/${enc(id)}`)));
export const useAddDoctor = () => useOp((b: Record<string, unknown>) => send(raw.POST<Contact>(`${B}/doctors`, { body: b })));
export const useReverseConnection = () => useOp((id: string) => send(raw.POST<Contact>(`${B}/doctors/${enc(id)}/connection-reverse`)));
export const useAddAppt = () => useOp((b: Record<string, unknown>) => send(raw.POST<Appt>(`${B}/appointments`, { body: b })));
export const useUpdateAppt = () => useOp((v: { id: string; status: string }) => send(raw.PATCH<Appt>(`${B}/appointments/${enc(v.id)}`, { body: { status: v.status } })));
export const newRequestId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
