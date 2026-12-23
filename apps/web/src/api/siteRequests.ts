import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";
import type { ProductKey } from "./myWebsite";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
type Verb = <D>(p: string, o?: { body?: unknown; headers?: Record<string, string> }) => R<D>;
const raw = api as unknown as { GET: Verb; POST: Verb };
const BASE = "/api/v1/provider/my-website/requests";

export type StaffAction = "START_REVIEW" | "CONFIRM" | "DECLINE" | "CANCEL";
export interface SiteRequest {
  requestId: string; correlationId: string; siteId: string; branchId: string | null; product: ProductKey; kind: string;
  request: string; payment: string; fulfillment: string;
  startsAt: string | null; holdExpiresAt: string | null; createdAt: string; updatedAt: string;
  actions: StaffAction[]; note: string | null;
}
export interface Worklist {
  items: SiteRequest[];
  products: Array<{ product: ProductKey; support: "ACTIONS" | "VIEW_ONLY" | "NOT_AVAILABLE" }>;
  unavailable: ProductKey[];
}

const enc = encodeURIComponent;
export const useSiteRequests = (organizationId: string, product: string) =>
  useQuery({ queryKey: ["site-requests", organizationId, product], enabled: !!organizationId, retry: false, queryFn: () => unwrap(raw.GET<Worklist>(`${BASE}?organizationId=${enc(organizationId)}${product ? `&product=${enc(product)}` : ""}`)) });

export function useSiteRequestAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { row: SiteRequest; action: StaffAction; idempotencyKey: string }) =>
      unwrap(raw.POST<{ item: SiteRequest; replayed: boolean }>(`${BASE}/${v.row.product.toLowerCase()}/${enc(v.row.siteId)}/${enc(v.row.requestId)}/actions`, { body: { action: v.action }, headers: { "Idempotency-Key": v.idempotencyKey } })),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ["site-requests"] }); },
  });
}
