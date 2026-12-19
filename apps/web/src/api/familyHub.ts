// V7-D Family Health Hub (kiorly.family_hub). The API is the authority: this file only calls it. Never a sub or a phone in a URL; a person is an opaque key (`self`, `dep:<id>`, `grant:<id>`, `pay:<id>`).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D>; PUT<D>(p: string, o?: { body?: unknown }): R<D>; DELETE<D>(p: string): R<D> };

export type FamilyPermission = "VIEW" | "BOOK" | "PAY" | "RESHARE";
export type FamilyRelation = "SELF" | "GUARDIAN" | "CO_GUARDIAN" | "PAYER" | "DELEGATE";
export type ItemKind = "APPOINTMENT" | "DOCUMENT" | "PAYMENT" | "REMINDER" | "INSURANCE_EXPIRY";
export interface FamilyPerson { key: string; relation: FamilyRelation; permissions: FamilyPermission[]; limits: string[]; verified: boolean; expiresAt: string | null; stamp: string; label: { name: string; nameAr: string | null } }
export interface FamilyItem { id: string; kind: ItemKind; person: string; at: string; endsAt: string | null; status: string; title: string | null; facilityRef: string | null; amountMinor: number | null; currency: string | null }
export interface FamilyConflict { a: string; b: string; samePerson: boolean; overlapMinutes: number }
export interface FamilyRequest { id: string; type: "DELEGATION" | "CO_GUARDIAN" | "PAYER"; expiresAt: string | null; scopes?: string[]; permissions?: string[] }
export interface FamilyOverview {
  people: FamilyPerson[]; items: FamilyItem[]; conflicts: FamilyConflict[]; delegationRequests: FamilyRequest[]; activeSubject: string | null; generatedAt: string;
  totals: { upcomingAppointments: number; documents: number; paymentsOutstanding: number; reminders: number; insuranceExpiring: number };
}
export interface Preflight { allowed: true; subject: { key: string; relation: FamilyRelation; label: { name: string; nameAr: string | null } }; stamp: string }
export interface RecheckResult { id: string; allowed: boolean; code: string; clearCaches: boolean }

const ME = "/api/v1/me/family-hub";
export const FH_KEY = "family-hub";
export const familyHubApi = {
  overview: (person?: string) => unwrap(raw.GET<FamilyOverview>(`${ME}/overview${person ? `?person=${encodeURIComponent(person)}` : ""}`)),
  preflight: (b: { person?: string; permission: FamilyPermission; stamp?: string }) => unwrap(raw.POST<Preflight>(`${ME}/preflight`, { body: b })),
  recheck: (actions: { id: string; person: string; permission: string; stamp?: string }[]) => unwrap(raw.POST<{ results: RecheckResult[]; stampNow: Record<string, string> }>(`${ME}/recheck`, { body: { actions } })),
  respond: (id: string, accept: boolean) => unwrap(raw.POST<{ id: string; status: string }>(`${ME}/requests/${encodeURIComponent(id)}/respond`, { body: { accept } })),
};

export const useFamilyOverview = (person: string | undefined, enabled = true) => useQuery({ queryKey: [FH_KEY, "overview", person ?? "all"], enabled, retry: 0, queryFn: () => familyHubApi.overview(person) });
export function useRespond() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { id: string; accept: boolean }) => familyHubApi.respond(b.id, b.accept), onSuccess: () => qc.invalidateQueries({ queryKey: [FH_KEY] }) });
}
