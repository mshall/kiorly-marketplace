// Imaging (radiology) on the patient web (3 Dec 2026), the same journey as the app (apps/mobile src/modules/imaging/api.ts): own referrals from the
// issuing clinic, verified centres, referral-gated booking, own appointments. Routes: kiorex-platform apps/api/src/imaging. The API reaches the centre
// through the G-XP-01 partner adapter when KX_IMAGING_HTTP_ENABLED is on, else its mock; listing and booking sit behind the launch-locked flag
// `kiorly.radiology_bookings` (403 FEATURE_DISABLED renders "unavailable"). Self-booking is blocked for every modality (FD-R03); no price or payment (FD-R05).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D> };
const BASE = "/api/v1";

export const IMAGING_FLAG = "kiorly.radiology_bookings";
export interface ImagingReferral { referralId: string; version: number; modality: string; priority: string; status: string; validUntil: string; issuedAt: string; booked: boolean; trustLevel?: string }
export interface ImagingFacility { facilityId: string; name: string; nameAr?: string | null; governorate?: string | null; area?: string | null; modalities: string[]; verified: boolean; referralRequired: boolean }
export interface ImagingService { serviceId: string; facilityId: string; modality: string; code: string; nameEn: string; nameAr: string | null; referralRequired: boolean; selfBooking: boolean }
export interface ImagingSlot { startsAt: string; endsAt: string }
export interface ImagingBooking { id: string; status: string; facilityId: string; serviceId: string; modality: string; referralId: string; referralVersion: number; slotStartsAt: string; slotEndsAt: string; cancelReason: string | null; reportReleased: boolean; createdAt: string }

export type ReferralState = "ISSUED" | "BOOKED" | "CANCELLED" | "SUPERSEDED" | "EXPIRED" | "FULFILLED";
/** A referral can be booked only while ISSUED, not already booked and not past its validity. */
export const referralBookable = (r: Pick<ImagingReferral, "status" | "booked" | "validUntil">, now = Date.now()) => r.status === "ISSUED" && !r.booked && Date.parse(r.validUntil) > now;
/** What the patient sees: an ISSUED referral past its date reads as expired even before the server flips it. */
export function referralDisplayState(r: Pick<ImagingReferral, "status" | "validUntil" | "booked">, now = Date.now()): ReferralState {
  if (r.status === "CANCELLED" || r.status === "SUPERSEDED" || r.status === "FULFILLED") return r.status;
  if (r.status === "EXPIRED" || Date.parse(r.validUntil) <= now) return "EXPIRED";
  return r.booked ? "BOOKED" : "ISSUED";
}
export const bookingCancellable = (b: Pick<ImagingBooking, "status" | "slotStartsAt">, now = Date.now()) => (b.status === "CONFIRMED" || b.status === "REQUESTED") && Date.parse(b.slotStartsAt) > now;
/** Refusal codes the centre or the platform may answer a booking with; each has its own message, anything else is the generic one. */
export const BOOK_REFUSALS = ["REFERRAL_REQUIRED", "REFERRAL_NOT_FOUND", "REFERRAL_NOT_ISSUED", "REFERRAL_EXPIRED", "REFERRAL_MODALITY_MISMATCH", "REFERRAL_ALREADY_BOOKED", "SLOT_UNAVAILABLE", "MARKETPLACE_SWITCH_OFF", "IMAGING_UNAVAILABLE"] as const;
export const refusalKey = (code: string | undefined) => (BOOK_REFUSALS as readonly string[]).includes(code ?? "") ? `imaging.err.${code}` : "imaging.bookFailed";

export const imagingKeys = { referrals: ["imaging", "referrals"] as const, bookings: ["imaging", "bookings"] as const };
const enc = encodeURIComponent;
export const useImagingReferrals = () => useQuery({ queryKey: imagingKeys.referrals, retry: 0, queryFn: () => unwrap(raw.GET<{ items: ImagingReferral[] }>(`${BASE}/me/imaging/referrals`)) });
export const useImagingBookings = () => useQuery({ queryKey: imagingKeys.bookings, retry: 0, queryFn: () => unwrap(raw.GET<ImagingBooking[]>(`${BASE}/imaging/bookings`)) });
export const useImagingFacilities = (modality?: string) => useQuery({ queryKey: ["imaging", "facilities", modality ?? "all"], retry: 0, queryFn: () => unwrap(raw.GET<{ items: ImagingFacility[] }>(`${BASE}/imaging/facilities${modality ? `?modality=${enc(modality)}` : ""}`)) });
export const useImagingServices = (facilityId?: string, modality?: string) => useQuery({ queryKey: ["imaging", "services", facilityId, modality], enabled: !!facilityId, retry: 0, queryFn: () => unwrap(raw.GET<{ items: ImagingService[] }>(`${BASE}/imaging/facilities/${enc(facilityId!)}/services${modality ? `?modality=${enc(modality)}` : ""}`)) });
export const useImagingSlots = (facilityId?: string, serviceId?: string) => useQuery({ queryKey: ["imaging", "slots", facilityId, serviceId], enabled: !!facilityId && !!serviceId, retry: 0, queryFn: () => unwrap(raw.GET<{ slots: ImagingSlot[] }>(`${BASE}/imaging/facilities/${enc(facilityId!)}/services/${enc(serviceId!)}/slots`)) });
export function useBookImaging() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { facilityId: string; serviceId: string; slotStartsAt: string; referralId: string }) => unwrap(raw.POST<ImagingBooking>(`${BASE}/imaging/bookings`, { body: b })), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["imaging"] }); } });
}
export function useCancelImagingBooking() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => unwrap(raw.POST<ImagingBooking>(`${BASE}/imaging/bookings/${enc(id)}/cancel`)), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["imaging"] }); } });
}
