/* eslint-disable @typescript-eslint/no-explicit-any -- free-form JSON bodies; the typed schema is regenerated from the OpenAPI export */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, authedBlob, unwrap } from "@/api/client";

/** Untyped on purpose: the generated schema is regenerated from the OpenAPI export, and these responses are free-form objects. */
type Any = Record<string, any>;
const c = api as unknown as { GET: (p: string, o?: Any) => Promise<any>; POST: (p: string, o?: Any) => Promise<any>; PATCH: (p: string, o?: Any) => Promise<any>; PUT: (p: string, o?: Any) => Promise<any>; DELETE: (p: string, o?: Any) => Promise<any> };
const B = "/api/v1/me/organizer";
const enc = encodeURIComponent;
export const organizerKey = ["organizer"] as const;

export type Label = { origin: string; verification: string; uploadedBy: string };
export type OItem = { id: string; subjectRef: string; category: string; title: string; docDate: string | null; label: Label; version: number; contactId: string | null; contactName: string | null; visitRef: string | null; tags: string[]; hasFile: boolean; fileName: string | null; mimeType: string | null; sizeBytes: number | null; hasNote: boolean; status: string; quarantineReason: string | null; deletable: boolean; createdAt: string };
export type Contact = { id: string; name: string; kind: string; specialty: string | null; phone: string | null; address: string | null; note: string | null; connection: string; providerRef: string | null; archived: boolean; isPrivate: boolean };
export type Appt = { id: string; title: string; startsAt: string; endsAt: string | null; place: string | null; note: string | null; status: string; contactId: string | null; subjectRef: string; kind: string; isConfirmedReservation: false };
export type Subject = { ref: string; label: string };

export const useOverview = () => useQuery({ queryKey: [...organizerKey, "overview"], retry: 0, queryFn: () => unwrap<Any>(c.GET(`${B}/overview`)) });
export const useItems = (f: { subject?: string; category?: string; contactId?: string; q?: string; archived?: boolean }, enabled = true) =>
  useQuery({ queryKey: [...organizerKey, "items", f], enabled, retry: 0, queryFn: () => unwrap<{ items: OItem[]; subjects: Subject[]; categories: string[] }>(c.GET(`${B}/items`, { params: { query: { ...f, archived: f.archived ? "true" : undefined } } })) });
export const useContacts = () => useQuery({ queryKey: [...organizerKey, "doctors"], retry: 0, queryFn: () => unwrap<{ contacts: Contact[]; duplicates: string[][] }>(c.GET(`${B}/doctors`)) });
export const useAppts = () => useQuery({ queryKey: [...organizerKey, "appts"], retry: 0, queryFn: () => unwrap<{ appointments: Appt[] }>(c.GET(`${B}/appointments`)) });

export function useOrganizerMutation<V, R = Any>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: organizerKey }) });
}
export const op = {
  createItem: (b: Any) => unwrap<OItem>(c.POST(`${B}/items`, { body: b })),
  updateItem: (v: { id: string; body: Any }) => unwrap<OItem>(c.PATCH(`${B}/items/${enc(v.id)}`, { body: v.body })),
  archive: (v: { id: string; archived: boolean }) => unwrap<OItem>(c.POST(`${B}/items/${enc(v.id)}/${v.archived ? "archive" : "restore"}`)),
  remove: (id: string) => unwrap<Any>(c.DELETE(`${B}/items/${enc(id)}`)),
  wrong: (id: string) => unwrap<OItem>(c.POST(`${B}/items/${enc(id)}/wrong-person`, { body: { reason: "WRONG_PERSON" } })),
  resolve: (v: { id: string; body: Any }) => unwrap<OItem>(c.POST(`${B}/items/${enc(v.id)}/wrong-person/resolve`, { body: v.body })),
  createContact: (b: Any) => unwrap<Contact>(c.POST(`${B}/doctors`, { body: b })),
  updateContact: (v: { id: string; body: Any }) => unwrap<Contact>(c.PATCH(`${B}/doctors/${enc(v.id)}`, { body: v.body })),
  deleteContact: (id: string) => unwrap<Any>(c.DELETE(`${B}/doctors/${enc(id)}`)),
  requestConnection: (v: { id: string; providerRef: string }) => unwrap<Contact>(c.POST(`${B}/doctors/${enc(v.id)}/connection-request`, { body: { providerRef: v.providerRef } })),
  reverse: (id: string) => unwrap<Contact>(c.POST(`${B}/doctors/${enc(id)}/connection-reverse`)),
  merge: (v: { id: string; intoId: string }) => unwrap<Contact>(c.POST(`${B}/doctors/${enc(v.id)}/merge`, { body: { intoId: v.intoId } })),
  unmerge: (id: string) => unwrap<Contact>(c.POST(`${B}/doctors/${enc(id)}/unmerge`)),
  createAppt: (b: Any) => unwrap<Appt>(c.POST(`${B}/appointments`, { body: b })),
  updateAppt: (v: { id: string; body: Any }) => unwrap<Appt>(c.PATCH(`${B}/appointments/${enc(v.id)}`, { body: v.body })),
  exportAll: () => unwrap<Any>(c.GET(`${B}/export`)),
  /** Protected preview: bytes come through an authenticated request and live only as an in-memory object URL. */
  contentBlob: (id: string) => authedBlob(`${B}/items/${enc(id)}/content`),
};

const CHUNK = 1024 * 1024;
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const newRequestId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const toB64 = async (blob: Blob): Promise<string> => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };

export type UploadPlan = { file: File; clientRequestId: string; meta: Any };
/** Chunked, resumable upload. Calling it again with the same plan asks the server which chunks it holds and sends only the rest. */
export async function uploadResumable(plan: UploadPlan, onProgress: (done: number, total: number) => void): Promise<OItem> {
  const { file, clientRequestId, meta } = plan;
  const sha256 = hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  const total = Math.max(1, Math.ceil(file.size / CHUNK));
  const up = await unwrap<Any>(c.POST(`${B}/uploads`, { body: { ...meta, clientRequestId, fileName: file.name, mimeType: file.type, totalBytes: file.size, chunkCount: total, sha256 } }));
  const have = new Set<number>(up.received ?? []);
  onProgress(have.size, total);
  for (let i = 0; i < total; i++) {
    if (have.has(i)) continue;
    const contentBase64 = await toB64(file.slice(i * CHUNK, (i + 1) * CHUNK));
    await unwrap<Any>(c.PUT(`${B}/uploads/${enc(up.id)}/chunks/${i}`, { body: { contentBase64 } }));
    have.add(i); onProgress(have.size, total);
  }
  return unwrap<OItem>(c.POST(`${B}/uploads/${enc(up.id)}/complete`, { body: { docDate: meta.docDate, contactId: meta.contactId, tags: meta.tags } }));
}
