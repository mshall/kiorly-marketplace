// Imaging (radiology) patient hooks: own referrals from the issuing clinic, the verified-centre marketplace and bookings.
// Results (released reports, viewer link, sharing): GET /me/imaging/reports[/:facilityId/:reportId], POST .../images, POST .../share (a read-through proxy of the centre; own data, so not behind the marketplace flag).
// Routes (kiorex-platform apps/api/src/imaging): GET /me/imaging/referrals, GET /imaging/facilities[/:id/services[/:sid/slots]], POST/GET /imaging/bookings, POST /imaging/bookings/:id/cancel.
// Everything except reading own referrals and bookings is behind the launch-locked flag `kiorly.radiology_bookings`; a 403 FEATURE_DISABLED renders "unavailable".
// Self-booking is blocked for every modality (FD-R03): a booking always needs a referral. No price, payment or commission exists here (FD-R05).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, send } from "@/api/client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D> };

export const IMAGING_FLAG = "kiorly.radiology_bookings";
export type ReferralStatus = "ISSUED" | "CANCELLED" | "SUPERSEDED" | "EXPIRED" | "FULFILLED";
export type ReferralPriority = "ROUTINE" | "URGENT" | "STAT" | string;
export interface ImagingReferral { referralId: string; version: number; modality: string; priority: ReferralPriority; status: ReferralStatus | string; validUntil: string; issuedAt: string; booked: boolean; trustLevel?: string }
export interface ImagingFacility { facilityId: string; name: string; nameAr?: string | null; governorate?: string | null; area?: string | null; modalities: string[]; verified: boolean; referralRequired: boolean }
export interface ImagingService { serviceId: string; facilityId: string; modality: string; code: string; nameEn: string; nameAr: string | null; referralRequired: boolean; selfBooking: boolean }
export interface ImagingSlot { startsAt: string; endsAt: string }
export interface ImagingBooking { id: string; status: string; facilityId: string; serviceId: string; modality: string; referralId: string; referralVersion: number; slotStartsAt: string; slotEndsAt: string; cancelReason: string | null; reportReleased: boolean; createdAt: string }

/** A released (or since-corrected) report as the centre lists it. The platform only reads it through; nothing is stored. */
export interface ImagingReportItem { facilityId: string; facilityName: string; reportId: string; versionNo: number; state: "RELEASED" | "SUPERSEDED" | string; accession: string; modality: string; signedAt: string | null }
export interface ImagingReportList { items: ImagingReportItem[]; unavailable: string[] }
export interface SealedReport { centreName: string; patientName?: string; patientDob?: string; accession: string; modality: string; procedure: string; language: string; technique: string; findings: string; impression: string; versionNo: number; kind: string; reason?: string | null; signedBy: string; signedAt: string; contentHash: string; verificationCode: string; verifyUrl: string; state: string }
export interface ImagingReportDetail { facilityId: string; facilityName: string; reportId: string; document: SealedReport; imagesAvailable: boolean }
export type ShareAudience = "REFERRER" | "THIRD_PARTY";
export const SHARE_HOURS = [24, 72, 168] as const;

const BASE = "/api/v1";
export const imagingKeys = { referrals: ["imaging", "referrals"] as const, bookings: ["imaging", "bookings"] as const, reports: ["imaging", "reports"] as const };

/** A referral can be booked only while ISSUED, not already booked and not past its validity. */
export function referralBookable(r: Pick<ImagingReferral, "status" | "booked" | "validUntil">, now = Date.now()): boolean {
  return r.status === "ISSUED" && !r.booked && Date.parse(r.validUntil) > now;
}
/** The state the patient sees: an ISSUED referral past its date reads as expired even before the server flips it. */
export function referralDisplayState(r: Pick<ImagingReferral, "status" | "validUntil" | "booked">, now = Date.now()): "ISSUED" | "BOOKED" | "CANCELLED" | "SUPERSEDED" | "EXPIRED" | "FULFILLED" {
  if (r.status === "CANCELLED") return "CANCELLED";
  if (r.status === "SUPERSEDED") return "SUPERSEDED";
  if (r.status === "FULFILLED") return "FULFILLED";
  if (r.status === "EXPIRED" || Date.parse(r.validUntil) <= now) return "EXPIRED";
  return r.booked ? "BOOKED" : "ISSUED";
}
export const bookingCancellable = (b: Pick<ImagingBooking, "status" | "slotStartsAt">, now = Date.now()) => (b.status === "CONFIRMED" || b.status === "REQUESTED") && Date.parse(b.slotStartsAt) > now;

export const useImagingReferrals = () => useQuery({ queryKey: imagingKeys.referrals, retry: 0, queryFn: () => send(raw.GET<{ items: ImagingReferral[] }>(`${BASE}/me/imaging/referrals`)) });
export const useImagingBookings = () => useQuery({ queryKey: imagingKeys.bookings, retry: 0, queryFn: () => send(raw.GET<ImagingBooking[]>(`${BASE}/imaging/bookings`)) });
export const useImagingFacilities = (modality?: string, enabled = true) => useQuery({ queryKey: ["imaging", "facilities", modality ?? "all"], enabled, retry: 0, queryFn: () => send(raw.GET<{ items: ImagingFacility[] }>(`${BASE}/imaging/facilities${modality ? `?modality=${encodeURIComponent(modality)}` : ""}`)) });
export const useImagingServices = (facilityId?: string, modality?: string) => useQuery({ queryKey: ["imaging", "services", facilityId, modality], enabled: !!facilityId, retry: 0, queryFn: () => send(raw.GET<{ items: ImagingService[] }>(`${BASE}/imaging/facilities/${encodeURIComponent(facilityId!)}/services${modality ? `?modality=${encodeURIComponent(modality)}` : ""}`)) });
export const useImagingSlots = (facilityId?: string, serviceId?: string) => useQuery({ queryKey: ["imaging", "slots", facilityId, serviceId], enabled: !!facilityId && !!serviceId, retry: 0, queryFn: () => send(raw.GET<{ slots: ImagingSlot[] }>(`${BASE}/imaging/facilities/${encodeURIComponent(facilityId!)}/services/${encodeURIComponent(serviceId!)}/slots`)) });
export function useBookImaging() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { facilityId: string; serviceId: string; slotStartsAt: string; referralId: string }) => send(raw.POST<ImagingBooking>(`${BASE}/imaging/bookings`, { body: b })), onSuccess: () => { void qc.invalidateQueries({ queryKey: imagingKeys.referrals }); void qc.invalidateQueries({ queryKey: imagingKeys.bookings }); } });
}
export function useCancelImagingBooking() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => send(raw.POST<ImagingBooking>(`${BASE}/imaging/bookings/${encodeURIComponent(id)}/cancel`)), onSuccess: () => { void qc.invalidateQueries({ queryKey: imagingKeys.referrals }); void qc.invalidateQueries({ queryKey: imagingKeys.bookings }); } });
}

/** A corrected report keeps the old version visible but marked: the patient must read the newest one. */
export const reportNeedsCaution = (r: Pick<ImagingReportItem, "state">) => r.state === "SUPERSEDED";
/** The viewer link is opened only when it is https (the server enforces it too). */
export const isSafeViewerUrl = (u: string) => /^https:\/\/[^\s]+$/i.test(u);
/** Arabic documents are read right to left whatever the app language is. */
export const documentIsRtl = (language: string) => language.toLowerCase().startsWith("ar");
/** Newest signature first; a centre that could not be reached never hides the others. */
export const sortReports = (items: ImagingReportItem[]) => [...items].sort((a, b) => String(b.signedAt ?? "").localeCompare(String(a.signedAt ?? "")));

export const useImagingReports = () => useQuery({ queryKey: imagingKeys.reports, retry: 0, queryFn: () => send(raw.GET<ImagingReportList>(`${BASE}/me/imaging/reports`)) });
export const useImagingReport = (facilityId?: string, reportId?: string) => useQuery({ queryKey: [...imagingKeys.reports, facilityId, reportId], enabled: !!facilityId && !!reportId, retry: 0, queryFn: () => send(raw.GET<ImagingReportDetail>(`${BASE}/me/imaging/reports/${encodeURIComponent(facilityId!)}/${encodeURIComponent(reportId!)}`)) });
export function useReportImages() {
  return useMutation({ mutationFn: (a: { facilityId: string; reportId: string }) => send(raw.POST<{ viewerUrl: string; expiresInSeconds: number; forReviewOnly: boolean }>(`${BASE}/me/imaging/reports/${encodeURIComponent(a.facilityId)}/${encodeURIComponent(a.reportId)}/images`)) });
}
export function useShareReport() {
  return useMutation({ mutationFn: (a: { facilityId: string; reportId: string; audience: ShareAudience; expiresInHours: number }) => send(raw.POST<{ shareId: string; url: string; expiresAt: string; audience: ShareAudience }>(`${BASE}/me/imaging/reports/${encodeURIComponent(a.facilityId)}/${encodeURIComponent(a.reportId)}/share`, { body: { audience: a.audience, expiresInHours: a.expiresInHours } })) });
}
