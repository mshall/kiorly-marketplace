// eRx patient side: the state of an issued prescription (cancelled / replaced by the prescriber, validity) and the pharmacy choice.
// Routes: GET/PUT /api/v1/me/prescriptions/:id/pharmacy (flag kiorly.pharmacy_orders; owner only; excluded from the shared OpenAPI file, so untyped here).
// The choice is the PATIENT's: nothing is sent until they confirm what is shared (acknowledgedShare). No commission, rate or ranking field ever reaches this screen.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, send } from "@/api/client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; PUT<D>(p: string, o: { body?: unknown }): R<D> };

export type RxState = "ACTIVE" | "CANCELLED" | "SUPERSEDED";
export type HandoffStatus = "NOT_SENT_BY_CLINIC" | "WAITING" | "DELIVERED" | "PROBLEM";
export type ChangeBlocked = null | "RX_ALREADY_DISPENSED" | "PHARMACY_STATE_UNKNOWN" | "RX_HANDOFF_PAYLOAD_GONE" | "RX_NOT_ACTIVE";
export const DATA_SHARED_CODES = ["MEDICINES_AND_DOSES", "PRESCRIBER_AND_CLINIC", "PATIENT_REFERENCE", "CONSENT_PROOF"] as const;
export interface EligiblePharmacy { id: string; partnerId: string; name: string; pickup: boolean; deliveryEnabled: boolean }
export interface ChoiceView {
  prescription: { recordId: string; state: RxState };
  eligible: EligiblePharmacy[]; eligibleUnavailable: boolean;
  chosen: { partnerId: string; pharmacyId: string | null; name: string | null; chosenAt: string; handoff: HandoffStatus } | null;
  canChange: boolean; changeBlocked: ChangeBlocked; withdrawnPartnerIds: string[]; dataShared: string[];
}
export interface ChooseResult { changed: boolean; unchanged: boolean; previousNotified: boolean; released: number }

export const choiceKey = (id: string) => ["rx-choice", id] as const;
const path = (id: string) => `/api/v1/me/prescriptions/${encodeURIComponent(id)}/pharmacy`;

/** What the patient sees for the prescription as a whole: the issuer's cancel/replace wins; otherwise expired by the signed validity, otherwise active. */
export function rxDisplayState(r: { rxState?: string | null; validUntil?: string | null }, now = Date.now()): "ACTIVE" | "CANCELLED" | "SUPERSEDED" | "EXPIRED" {
  if (r.rxState === "CANCELLED") return "CANCELLED";
  if (r.rxState === "SUPERSEDED") return "SUPERSEDED";
  if (r.validUntil && Date.parse(r.validUntil) <= now) return "EXPIRED";
  return "ACTIVE";
}
/** Days left on a validity, rounded up; null when the issuer stated none or it is over. */
export function validityDaysLeft(validUntil: string | null | undefined, now = Date.now()): number | null {
  if (!validUntil) return null; const ms = Date.parse(validUntil) - now; return Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / 86_400_000) : null;
}
/** A server code to a closed set of strings the screen has copy for. */
export const CHOICE_ERRORS = ["SHARE_ACK_REQUIRED", "RX_CANCELLED", "RX_SUPERSEDED", "PHARMACY_NOT_ELIGIBLE", "RX_PHARMACY_WITHDRAWN", "RX_CHANGE_WITHIN_SAME_PARTNER", "RX_ALREADY_DISPENSED", "PHARMACY_SYSTEM_BUSY", "PHARMACY_STATE_UNKNOWN", "RX_HANDOFF_PAYLOAD_GONE", "RX_NOT_ROUTABLE"] as const;
export const choiceErrorKey = (code?: string | null) => (code && (CHOICE_ERRORS as readonly string[]).includes(code) ? code : "GENERIC");

export const useRxChoice = (recordId: string, enabled = true) => useQuery({ queryKey: choiceKey(recordId), enabled: enabled && !!recordId, retry: 0, queryFn: () => send(raw.GET<ChoiceView>(path(recordId))) });
export function useChoosePharmacy(recordId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { partnerId: string; pharmacyId: string }) => send(raw.PUT<ChooseResult>(path(recordId), { body: { ...b, acknowledgedShare: true } })), onSuccess: () => { void qc.invalidateQueries({ queryKey: choiceKey(recordId) }); } });
}
