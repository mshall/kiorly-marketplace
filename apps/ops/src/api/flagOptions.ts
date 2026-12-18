import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";
import { flagKeys } from "./hooks";
import type { TicketLite } from "@/lib/flagForm";
import { uniqueIds, type ActorName } from "@/lib/actorNames";

// Endpoints added for the flag selects and approval tickets; typed by hand until schema.d.ts is regenerated for the whole API.
export interface OrgOption { id: string; name: string; nameAr: string; market: string; status: string; isSynthetic: boolean; products: { product: string; localId: string }[] }
export const useOrgOptions = (q: string, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: ["flag-options", "orgs", q], enabled, retry: 0, initialPageParam: "" as string,
    queryFn: ({ pageParam }) => rawApi<{ items: OrgOption[]; nextCursor: string | null }>("GET", `/admin/organisations/options?limit=25${q ? `&q=${encodeURIComponent(q)}` : ""}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const useReleaseCohorts = (enabled: boolean) =>
  useQuery({ queryKey: ["flag-options", "cohorts"], enabled, retry: 0, staleTime: 60_000, queryFn: () => rawApi<{ orgRef: string; releaseCohort: string | null }[]>("GET", "/admin/organisations/release-cohorts") });

export interface Ticket extends TicketLite { requestedBy: string; approverSub: string; justificationNote: string; market: string | null; externalRef: string | null; revokedAt: string | null; revokedBy: string | null; revokeReason: string | null; createdAt: string }
export interface TicketFilters { flag?: string; status?: string; approver?: string; from?: string; to?: string; kind?: string }
const qs = (f: TicketFilters) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(f)) if (v) p.set(k, v); const s = p.toString(); return s ? `?${s}` : ""; };
export const ticketKeys = { all: ["approvals"] as const, list: (f: TicketFilters) => ["approvals", "list", f] as const };
export const useTickets = (f: TicketFilters, enabled = true) => useQuery({ queryKey: ticketKeys.list(f), enabled, retry: 0, queryFn: () => rawApi<Ticket[]>("GET", `/admin/approvals${qs(f)}`) });
export const useTicketAudit = (id: string | null) => useQuery({ queryKey: ["approvals", "audit", id], enabled: !!id, retry: 0, queryFn: () => rawApi<{ id: string; event: string; actor: string; detail: string; createdAt: string }[]>("GET", `/admin/approvals/${id}/audit`) });

export interface CreateTicketBody { kind: string; subjectKey: string; scope: string; scopeId?: string; market?: string; approvedOn: string; justificationCategory: string; justificationNote?: string; expiresAt?: string; externalRef?: string }
export const useCreateTicket = () => { const qc = useQueryClient(); return useMutation({ mutationFn: (b: CreateTicketBody) => rawApi<Ticket>("POST", "/admin/approvals", b), onSuccess: () => qc.invalidateQueries({ queryKey: ticketKeys.all }) }); };
export const useRevokeTicket = () => { const qc = useQueryClient(); return useMutation({ mutationFn: (v: { id: string; reason: string }) => rawApi<Ticket>("POST", `/admin/approvals/${v.id}/revoke`, { reason: v.reason }), onSuccess: () => qc.invalidateQueries({ queryKey: ticketKeys.all }) }); };
/** Gate evidence through an approval ticket (documentUrl is not needed). The server takes approver and date from the ticket. */
export const useRecordGateWithTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { key: string; gateId: string; approvalTicketId: string; approver: string; approvedOn: string }) =>
      rawApi<{ version: number }>("PUT", `/admin/flags/${encodeURIComponent(v.key)}/gate`, { gateId: v.gateId, approver: v.approver, approvedOn: v.approvedOn, approvalTicketId: v.approvalTicketId }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: flagKeys.all }); void qc.invalidateQueries({ queryKey: ["ops"] }); },
  });
};
export async function downloadApprovalsCsv(token: string | null, f: TicketFilters) {
  const r = await fetch(`/api/v1/admin/approvals${qs({ ...f, format: "csv" } as TicketFilters)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!r.ok) throw new Error(String(r.status));
  const url = URL.createObjectURL(await r.blob()); const a = document.createElement("a");
  a.href = url; a.download = "approvals.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Display names for audit actors (read-only directory lookup). Failure is not fatal: the screens fall back to the stored id. */
export const useActorNames = (ids: ReadonlyArray<string | null | undefined>) => {
  const list = uniqueIds(ids).slice(0, 100);
  const q = useQuery({ queryKey: ["actors", list.join(",")], enabled: list.length > 0, retry: 0, staleTime: 300_000, queryFn: () => rawApi<ActorName[]>("GET", `/admin/actors/resolve?ids=${encodeURIComponent(list.join(","))}`) });
  return new Map((q.data ?? []).map((a) => [a.id, a] as const));
};
