import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
type Verb = <D>(p: string, o?: { body?: unknown }) => R<D>;
const raw = api as unknown as { GET: Verb; POST: Verb };
const BASE = "/api/v1/provider/website";

export type DomainState = "REQUESTED" | "PENDING_PROOF" | "PENDING_ROUTING" | "TLS_PENDING" | "READY" | "ACTIVE" | "DEGRADED" | "SUSPENDED" | "DETACHED" | "QUARANTINED";
export type Publication = "UNPUBLISHED" | "PUBLISHED" | "SUSPENDED" | "WITHDRAWN";
export interface Binding {
  bindingId: string; host: string; origin: "INCLUDED" | "CUSTOM"; hostKind: "APEX" | "WWW" | "SUBDOMAIN" | string; isPrimary: boolean; state: DomainState; dnsTarget: string | null;
  proofVerifiedAt: string | null; challengeExpiresAt: string | null; lastCheckAt: string | null; nextRetryAt: string | null; retryCount: number; lastError: string | null;
  tls: { state: "NONE" | "PENDING" | "ISSUED" | "FAILED"; notAfter: string | null; lastRenewedAt: string | null; lastProbeAt: string | null; lastProbeOk: boolean | null };
  activatedAt: string | null; detachedAt: string | null; graceUntil: string | null;
}
export interface Site {
  siteId: string; organizationId: string; market: string; branchId: string | null; slug: string; publication: Publication; publicationVersion: number;
  entitlement: { state: "ACTIVE" | "GRACE" | "LAPSED"; customDomain: "NONE" | "ADDON" | "INCLUDED"; maxCustomHosts: number; graceUntil: string | null }; marketplace: string;
}
export interface SiteWhole { site: Site; bindings: Binding[] }
export interface Instructions {
  bindingId: string; host: string; hostKind: string; state: DomainState; registrable: string; suggestedPair: string[];
  challenge: { type: "TXT"; name: string; value: string; expiresAt: string };
  routing: { type: "CNAME" | "ALIAS_OR_ADDRESS"; name: string; target: string | null; addresses: string[]; note: string | null };
  doNotTouch: string[];
}
export interface Verdict { ok: boolean; issues: string[]; expected: string[]; observed: string[] }
export interface AuditRow { event: string; fromState?: string | null; toState?: string | null; host?: string | null; createdAt: string }
export interface MyOrganization { id: string; nameEn: string | null; nameAr: string | null; status: string; roles: string[] }

const key = (...k: unknown[]) => ["website-domains", ...k];
export const useMyOrganizations = () => useQuery({ queryKey: key("orgs"), retry: false, queryFn: () => unwrap(raw.GET<{ organizations: MyOrganization[] }>("/api/v1/professional/organizations/mine")) });
export const useSites = (organizationId: string) => useQuery({ queryKey: key("sites", organizationId), enabled: !!organizationId, retry: false, queryFn: () => unwrap(raw.GET<{ sites: SiteWhole[] }>(`${BASE}/sites?organizationId=${encodeURIComponent(organizationId)}`)) });
export const useAudit = (siteId: string) => useQuery({ queryKey: key("audit", siteId), enabled: !!siteId, retry: false, queryFn: () => unwrap(raw.GET<AuditRow[]>(`${BASE}/sites/${encodeURIComponent(siteId)}/audit?limit=20`)) });
export const useInstructions = (bindingId: string) => useQuery({ queryKey: key("instructions", bindingId), enabled: !!bindingId, retry: false, queryFn: () => unwrap(raw.GET<Instructions>(`${BASE}/domains/${encodeURIComponent(bindingId)}/instructions`)) });
export const fetchAlternates = (siteId: string, slug: string) => unwrap(raw.GET<{ alternates: string[] }>(`${BASE}/sites/${encodeURIComponent(siteId)}/alternates?slug=${encodeURIComponent(slug)}`));

/** One mutation helper: every write refreshes the sites, the audit and the instructions of the page. */
function useWrite<V, D>(run: (v: V) => Promise<D>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => { void qc.invalidateQueries({ queryKey: ["website-domains"] }); } });
}
const post = <D,>(path: string, body?: unknown) => unwrap(raw.POST<D>(`${BASE}${path}`, { body: body ?? {} }));
export const useProvision = () => useWrite((v: { organizationId: string; slug: string; market?: string }) => post<{ site: Site; binding: Binding }>("/sites", v));
export const useRename = () => useWrite((v: { siteId: string; slug: string }) => post<SiteWhole>(`/sites/${encodeURIComponent(v.siteId)}/slug`, { slug: v.slug }));
export const usePublication = () => useWrite((v: { siteId: string; publication: Publication }) => post<SiteWhole>(`/sites/${encodeURIComponent(v.siteId)}/publication`, { publication: v.publication }));
export const useConnect = () => useWrite((v: { siteId: string; host: string }) => post<Instructions>(`/sites/${encodeURIComponent(v.siteId)}/domains`, { host: v.host }));
export const useSetPrimary = () => useWrite((v: { siteId: string; bindingId: string }) => post<SiteWhole>(`/sites/${encodeURIComponent(v.siteId)}/primary`, { bindingId: v.bindingId }));
export const useCheckProof = () => useWrite((v: { bindingId: string }) => post<{ proof: "VERIFIED" | "NOT_FOUND" | "EXPIRED"; binding: Binding }>(`/domains/${encodeURIComponent(v.bindingId)}/check-proof`));
export const useCheckRouting = () => useWrite((v: { bindingId: string }) => post<{ verdict: Verdict; binding: Binding }>(`/domains/${encodeURIComponent(v.bindingId)}/check-routing`));
export const useActivate = () => useWrite((v: { bindingId: string }) => post<{ binding: Binding }>(`/domains/${encodeURIComponent(v.bindingId)}/activate`));
export const useDetach = () => useWrite((v: { bindingId: string }) => post<{ binding: Binding }>(`/domains/${encodeURIComponent(v.bindingId)}/detach`));
export const useResume = () => useWrite((v: { bindingId: string }) => post<Binding>(`/domains/${encodeURIComponent(v.bindingId)}/resume`));
export const useRequestTransfer = () => useWrite((v: { siteId: string; host: string; note: string }) => post<{ requested: boolean; host: string }>(`/sites/${encodeURIComponent(v.siteId)}/transfer-requests`, { host: v.host, note: v.note }));
