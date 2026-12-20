// Kiorly Pay for the patient (WS5), on the served patient routes (kiorly-platform apps/api/src/patient-pay, 1f49f739/c8d4e576):
//   GET  /api/v1/me/payments/:id            own payment: state, amount, nextAction (pay-contract CheckoutAction), refunds
//   GET  /api/v1/me/payments/:id/methods    method families available now (capability registry; no provider names; brandingRequired only)
//   POST /api/v1/me/payments/:id/confirm    pay with a family { method, channel } -> the same payment view; safe to repeat
//   GET  /api/v1/me/saved-methods           own saved methods (brand, last4, expiry); POST /api/v1/me/saved-methods/:id/revoke
//   GET  /api/v1/me/refunds                 own refunds and their status
// Off by default: the server answers 403 FEATURE_DISABLED while KX_PAY_ORCHESTRATION is off, and the app then shows nothing of it.
// A payment is created by the booking or order flow; the app never creates one and never trusts a provider return: it re-reads the state.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Platform } from "react-native";
import { api, send } from "@/api/client";
import { ApiError } from "@/api/errors";
import { fulfilmentDecision, nextPollDelayMs, type CheckoutAction } from "./contract";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D> };
const BASE = "/api/v1/me";

export interface PayMethod { method: string; brandingRequired?: string[] }
export interface PatientRefund { id: string; paymentId: string; amountMinor: number; currency: string; status: string; requestedAt: string; settledAt: string | null; failedAt: string | null; subject?: { kind: string; id: string | null } }
export interface PatientPayment { id: string; orchestrated: boolean; state: string; amount: { amountMinor: number; currency: string }; refundedMinor: number; method: string | null; nextAction: CheckoutAction; subject: { kind: string; id: string | null }; refunds: PatientRefund[]; createdAt: string }
export interface SavedMethod { id: string; methodFamily?: string; brand: string | null; last4: string | null; expMonth?: number | null; expYear?: number | null; mitAllowed?: boolean; status: string; createdAt?: string }

export const payKeys = { payment: (id: string) => ["pay", "payment", id] as const, methods: (id: string) => ["pay", "methods", id] as const, saved: ["pay", "saved"] as const, refunds: ["pay", "refunds"] as const };
/** Final for the screen (stop polling): the signed state decided it. AUTHORIZED with automatic capture still waits. */
export const isFinal = (p: Pick<PatientPayment, "state">) => fulfilmentDecision({ status: p.state }) !== "WAIT";
export const isFeatureOff = (e: unknown) => e instanceof ApiError && (e.isFeatureDisabled || e.code === "FEATURE_DISABLED");
export const channel = (): "web" | "ios" | "android" => (Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web");

export const usePayment = (id: string | null) => useQuery({
  queryKey: payKeys.payment(id ?? ""), enabled: !!id, retry: 0,
  queryFn: () => send(raw.GET<PatientPayment>(`${BASE}/payments/${encodeURIComponent(id!)}`)),
  refetchInterval: (q) => { const d = q.state.data as PatientPayment | undefined; return !d || isFinal(d) ? false : nextPollDelayMs(Math.min(q.state.dataUpdateCount, 4), 2000, 15000); },
});
export const usePayMethods = (id: string | null, enabled = true) => useQuery({ queryKey: payKeys.methods(id ?? ""), enabled: enabled && !!id, retry: 0, queryFn: () => send(raw.GET<{ methods: PayMethod[] }>(`${BASE}/payments/${encodeURIComponent(id!)}/methods`)) });
export function useConfirmPayment(id: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (method: string) => send(raw.POST<PatientPayment>(`${BASE}/payments/${encodeURIComponent(id)}/confirm`, { body: { method, channel: channel() } })), onSuccess: (p) => qc.setQueryData(payKeys.payment(id), p) });
}
export const useSavedMethods = (enabled = true) => useQuery({ queryKey: payKeys.saved, enabled, retry: 0, queryFn: () => send(raw.GET<{ savedMethods: SavedMethod[] }>(`${BASE}/saved-methods`)) });
export function useRevokeSaved() { const qc = useQueryClient(); return useMutation({ mutationFn: (id: string) => send(raw.POST<unknown>(`${BASE}/saved-methods/${encodeURIComponent(id)}/revoke`, { body: {} })), onSuccess: () => void qc.invalidateQueries({ queryKey: payKeys.saved }) }); }
export const useRefunds = (enabled = true) => useQuery({ queryKey: payKeys.refunds, enabled, retry: 0, queryFn: () => send(raw.GET<{ refunds: PatientRefund[] }>(`${BASE}/refunds`)) });
/** Whether Kiorly Pay is on for this patient: the server answers the saved-methods read (403 FEATURE_DISABLED while it is off). Used to show the Account entry. */
export function usePayEnabled() { const q = useSavedMethods(true); return { enabled: !!q.data && !q.error, isLoading: q.isLoading }; }
/** Copy key for a server refusal (closed set; anything else is generic). */
export const PAY_ERRORS = ["FEATURE_DISABLED", "PAYMENT_NOT_FOUND", "INVALID_METHOD", "NOT_ORCHESTRATED", "METHOD_NOT_AVAILABLE", "SAVED_METHOD_NOT_FOUND", "PROVIDER_UNAVAILABLE", "PAY_UNAVAILABLE"] as const;
export const payErrorKey = (code?: string | null) => ((PAY_ERRORS as readonly string[]).includes(code ?? "") ? code! : "GENERIC");
