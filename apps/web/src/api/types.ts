import type { components } from "./schema";
export type CareType = components["schemas"]["CareTypeDto"]["code"];
export type ServiceLocation = "IN_CLINIC" | "HOME";
export type HomeBooking = components["schemas"]["HomeBookingDto"];
/** Clinic-owned video visit carried by a booking (the Clinic hosts the P2P call; this is only the session id, state, window and patient join URL). */
export type Telehealth = components["schemas"]["BookingTelehealthDto"];
// UI view-models (bilingual names, whole-EGP money) built by ./adapters.ts from the GENERATED response types in ./schema.d.ts.
// These are presentation models, not hand-typed copies of the wire format.
export interface Specialty { code: string; nameAr: string; nameEn: string }
export interface Slot { slotId: string; startsAt: string; endsAt: string; visitTypeId: string }
export interface VisitType { id: string; nameAr: string; nameEn: string; feeEgp: number; durationMin: number; depositRequired: boolean; depositEgp: number | null; serviceLocation?: ServiceLocation; surchargeEgp?: number }
export interface DoctorSummary {
  id: string; nameAr: string; nameEn: string; specialtyCode: string; photoUrl: string | null; verified: boolean; sponsored: boolean; bookable: boolean; clinicPhone: string | null; ratingAvg: number | null; ratingCount: number; feeFromEgp: number; depositRequired: boolean;
  clinicNameAr: string; clinicNameEn: string; areaAr: string; areaEn: string; distanceKm: number | null; latitude?: number | null; longitude?: number | null;
  /** Comparison data carried on the card: where the rating comes from, and the operational signals that passed the publication rules (suppressed ones are absent). */
  reviewsVerified?: number; signals?: { key: "confirmation_speed" | "facility_cancellations" | "slot_accuracy"; value: number; unit: "seconds" | "percent"; denominator: number }[]; signalsMeta?: { periodDays: number; computedAt: string }; languages: string[]; gender: "F" | "M"; nextSlots: Slot[];
  careType?: CareType; serviceLocations?: ServiceLocation[]; coverageDistricts?: string[]; homeFeeEgp?: number | null; homeSurchargeEgp?: number; badge?: { en: string; ar: string } | null; assignsClinician?: boolean;
}
export interface Clinic { id: string; nameAr: string; nameEn: string; addressAr: string; addressEn: string; phone: string; lat: number | null; lng: number | null; paymentMethods: string[]; hoursAr: string[]; hoursEn: string[] }
export interface DoctorProfile {
  summary: DoctorSummary; bioAr: string | null; bioEn: string | null; subSpecialtiesAr: string[]; subSpecialtiesEn: string[]; visitTypes: VisitType[]; clinic: Clinic;
  careType: CareType; serviceLocations: ServiceLocation[]; categoryEnabled: boolean; home: { enabled: boolean; coverageDistricts: string[]; surchargeEgp: number };
  bookable: boolean; cancellationPolicy: { freeCancelHoursBefore: number; depositRefundable: boolean; textAr: string; textEn: string };
}
export interface Review { id: string; rating: number; text: string | null; createdAt: string; clinicReply: { text: string; createdAt: string | null } | null }
export interface ReviewList { items: Review[]; ratingAvg: number | null; ratingCount: number }
export interface Patient { id: string; nameAr: string | null; nameEn: string | null; phone: string; email: string | null; dob: string | null; gender: string | null; locale: "ar" | "en"; market?: string; createdAt?: string }
export interface FamilyMember { id: string; name: string; relationship: string; dob: string | null; gender: string | null; guardianAccessExpired: boolean }
export type ConsentType = "marketplace_processing" | "reminders" | "record_sharing" | "ai_processing";
export interface Consent { type: ConsentType; granted: boolean; updatedAt: string | null }
export interface Session { id: string; device: string; lastSeenAt: string; current: boolean }
export type BookingStatus = "INTENT" | "HELD" | "PENDING_CLINIC" | "CONFIRMED" | "CHECKED_IN" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "EXPIRED";
export type DepositStatus = "NONE" | "REQUIRED" | "PAID" | "REFUNDED" | "FORFEITED" | "RELEASED" | "HOLD_FOR_REVIEW";
export type BookingChannel = "MARKETPLACE" | "CLINIC_LINK" | "WHATSAPP";
export interface Booking {
  id: string; status: BookingStatus; channel: BookingChannel;
  doctor: { id: string; nameAr: string; nameEn: string; specialtyCode: string; verified: boolean };
  clinic: Clinic; patient: { id: string; name: string }; visitType: VisitType;
  startsAt: string; endsAt: string; holdExpiresAt: string | null; pendingDueAt: string | null; failureCode: string | null;
  deposit: { requiredEgp: number; paidEgp: number; status: DepositStatus; payUrl: string | null };
  cancellation: { reason: string | null; byClinic: boolean; canCancel: boolean; canReschedule: boolean; windowClosesAt: string | null };
  timeline: { status: BookingStatus; at: string; note: string | null }[]; reviewable: boolean; reviewed: boolean;
  serviceLocation: ServiceLocation; careType: CareType | null; visitDistrict: string | null; home: HomeBooking | null; telehealth: Telehealth | null;
}
export interface SearchResponse { items: DoctorSummary[]; total: number; page: number; pageSize: number; emergency: boolean; noMarketLive?: boolean; /** The single availability decision the server made for this search. */ availability?: { state: string; bookingOpen: boolean; showProviderCount: boolean; publicNotice: string | null; cta: string } }

export interface SearchParams {
  q?: string; specialty?: string; subSpecialty?: string; governorate?: string; minFee?: number; area?: string; gender?: "F" | "M" | ""; language?: string;
  sort?: "earliest" | "distance" | "rating" | "fee"; maxFee?: number; minRating?: number;
  acceptsDeposit?: boolean; availableWithinDays?: number; page?: number;
  careType?: CareType; serviceLocation?: ServiceLocation; district?: string;
  /** Page-only intent flags (never sent to the search API): the vertical the request is about, an unverified insurance wish, an opening-hours wish. Closed vocabulary, never free text. */
  svc?: "lab" | "imaging" | "pharmacy"; ins?: boolean; open?: boolean; ask?: "brain" | "spine";
  /** "Near me": the patient's position (sent with sort=distance; never stored or logged by the web app). */
  lat?: number; lng?: number;
}
