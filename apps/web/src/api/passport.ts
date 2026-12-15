// Kiorly Digital Health Passport, patient side: /api/v1/me/passport/*. The QR holds only a short-lived signed token (no demographics); history rows carry ids and codes, never values.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toApiError } from "./errors";
import { useAuth } from "@/auth/AuthProvider";

export type PassportPurpose = "IDENTITY_SHARE" | "CHECK_IN";
export type PassportField = "name" | "dob" | "sex" | "phone" | "nationalIdLast4" | "nationalIdFull";
export interface PassportToken { token: string; jti: string; purpose: PassportPurpose; dependantId: string | null; issuedAt: string; expiresAt: string; ttlSeconds: number }
export interface PassportGrant { id: string; dependantId: string | null; providerOrgId: string; providerProduct: string; providerName: string | null; fields: PassportField[]; purpose: string; grantedAt: string; expiresAt: string | null; revokedAt: string | null; active: boolean }
export interface PassportEvent { id: string; kind: string; jti: string | null; dependantId: string | null; providerOrgId: string | null; providerProduct: string | null; providerName: string | null; purpose: string | null; fields: string[]; reasonCode: string | null; createdAt: string }
export interface PassportShares { grants: PassportGrant[]; events: PassportEvent[] }
export interface PassportApproval { id: string; dependantId: string | null; providerOrgId: string; providerProduct: string; providerName: string | null; purpose: string; requestedFields: PassportField[]; createdAt: string; expiresAt: string }

async function call<T>(token: string | null, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${window.location.origin}/api/v1/me/passport${path}`, { method, headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await r.json().catch(() => null);
  if (!r.ok) throw toApiError(r.status, json);
  return json as T;
}
const K = { shares: ["passport", "shares"], pending: ["passport", "pending"] } as const;
const useToken = () => useAuth().user?.token ?? null;

export const usePassportShares = () => { const t = useToken(); return useQuery({ queryKey: K.shares, retry: 0, refetchInterval: 6000, queryFn: () => call<PassportShares>(t, "GET", "/shares") }); };
export const usePassportPending = () => { const t = useToken(); return useQuery({ queryKey: K.pending, retry: 0, refetchInterval: 4000, queryFn: () => call<PassportApproval[]>(t, "GET", "/pending-approvals") }); };
export const useIssuePassport = () => { const t = useToken(); const qc = useQueryClient(); return useMutation({ mutationFn: (v: { purpose: PassportPurpose; dependantId?: string }) => call<PassportToken>(t, "POST", "/tokens", v), onSuccess: () => void qc.invalidateQueries({ queryKey: K.shares }) }); };
export const useRevokePassportShare = () => { const t = useToken(); const qc = useQueryClient(); return useMutation({ mutationFn: (id: string) => call<{ ok: boolean }>(t, "POST", `/shares/${encodeURIComponent(id)}/revoke`), onSuccess: () => void qc.invalidateQueries({ queryKey: K.shares }) }); };
export const useRevokeAllPassport = () => { const t = useToken(); const qc = useQueryClient(); return useMutation({ mutationFn: () => call<{ ok: boolean; revokedTokens: number }>(t, "POST", "/tokens/revoke-all"), onSuccess: () => { void qc.invalidateQueries({ queryKey: K.shares }); void qc.invalidateQueries({ queryKey: K.pending }); } }); };
export const useDecidePassport = () => { const t = useToken(); const qc = useQueryClient(); return useMutation({ mutationFn: (v: { id: string; decision: "approve" | "deny"; fields?: PassportField[] }) => call<{ ok: boolean; status: string }>(t, "POST", `/approvals/${encodeURIComponent(v.id)}`, { decision: v.decision, ...(v.fields ? { fields: v.fields } : {}) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: K.shares }); void qc.invalidateQueries({ queryKey: K.pending }); } }); };
