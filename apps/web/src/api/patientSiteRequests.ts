import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
type Verb = <D>(p: string, o?: { body?: unknown }) => R<D>;
const raw = api as unknown as { GET: Verb; POST: Verb };
const BASE = "/api/v1/public/provider-sites/portal";

export interface PatientSiteRequest {
  product: "clinic" | "lab"; reference: string; site: string | null; createdAt: string; available: boolean;
  request?: string; payment?: string; startsAt?: string; updatedAt?: string;
}
const KEY = ["patient-site-requests"];

export const usePatientSiteRequests = () =>
  useQuery({ queryKey: KEY, retry: false, queryFn: () => unwrap(raw.GET<{ items: PatientSiteRequest[] }>(`${BASE}/requests`)) });

/** The ticket travels in the body only, never in an API URL. */
export function useLinkSiteRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ticket: string) => unwrap(raw.POST<{ linked: true }>(`${BASE}/links`, { body: { ticket } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: KEY }); },
  });
}
