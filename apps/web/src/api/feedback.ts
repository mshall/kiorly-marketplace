// Patient feedback engine (contracts 1.64.0, kiorex.patient_feedback): one review after any completed service, asked once by Kiorly.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D> };
const enc = encodeURIComponent;

export type ProviderType = "CLINIC_DOCTOR" | "NURSE" | "PHYSIO" | "PHARMACY" | "LAB" | "RADIOLOGY" | "DENTAL" | "HOSPITAL" | "TRAVEL_AGENCY";
export type ServiceKind = "booking" | "pharmacy" | "lab" | "imaging" | "surgery" | "travel";
export interface Label { key: string; en: string; ar: string }
export interface Dimension extends Label { required: boolean }
export interface Tag extends Label { tone: "POSITIVE" | "NEGATIVE" }
export interface OwnReview { id: string; providerType: ProviderType; overall: number; dimensions: Record<string, number>; tags: string[]; comment: string | null; commentState: string; status: string; recommendNps: number | null; reply: { text: string; at: string } | null; editableUntil: string; createdAt: string }
export interface ReviewForm {
  providerType: ProviderType; providerName: { en: string | null; ar: string | null }; source: string; completed: boolean; editable: boolean; askRecommend: boolean;
  config: { version: number; dimensions: Dimension[]; tags: Tag[]; maxComment: number; maxTags: number };
  review: OwnReview | null;
}
export interface ReviewInput { overall: number; dimensions?: Record<string, number>; tags?: string[]; comment?: string; recommendNps?: number; locale?: "ar" | "en" }
export interface SubmitResult { review: OwnReview; outcome: "PUBLISHED" | "PENDING_MODERATION" | "NO_COMMENT"; stripped: string[] }
export interface Summary {
  providerType: ProviderType; providerRef: string; average: number; count: number; distribution: Record<string, number>;
  dimensions: (Label & { average: number })[]; isNew: boolean; newBelowCount: number; tags: Tag[];
}
export interface PublicReview { id: string; overall: number; dimensions: Record<string, number>; tags: Tag[]; comment: string | null; author: string | null; verified: boolean; providerType: ProviderType; reply: { text: string; at: string } | null; createdAt: string; edited: boolean }
export interface ReviewPage { page: number; pageSize: number; total: number; items: PublicReview[] }
export interface CardRating { id: string; average: number; count: number; isNew: boolean }
export type Sort = "recent" | "highest" | "lowest";

/** Where a form comes from: a signed-in Kiorly booking/order, or a product's signed invitation link (no login). */
export type FormSource = { kind: ServiceKind; id: string } | { token: string };
const formPath = (s: FormSource) => ("token" in s ? `/api/v1/feedback/invite/${enc(s.token)}` : `/api/v1/feedback/services/${s.kind}/${enc(s.id)}`);

export const useReviewForm = (s: FormSource) => useQuery({ queryKey: ["fb-form", formPath(s)], retry: 0, queryFn: () => unwrap(raw.GET<ReviewForm>(formPath(s))) });
export const useSubmitFeedback = (s: FormSource) => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: ReviewInput) => unwrap(raw.POST<SubmitResult>(formPath(s), { body: b })), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["fb-form", formPath(s)] }); void qc.invalidateQueries({ queryKey: ["fb"] }); } });
};
export const checkComment = (comment: string) => unwrap(raw.POST<{ outcome: "OK" | "NEEDS_REPHRASE"; categories: string[]; stripped: string[] }>("/api/v1/feedback/check", { body: { comment } }));

export const useProviderSummary = (type: ProviderType, ref: string, enabled = true) => useQuery({ queryKey: ["fb", "sum", type, ref], enabled: enabled && !!ref, queryFn: () => unwrap(raw.GET<Summary>(`/api/v1/feedback/providers/${type}/${enc(ref)}/summary`)) });
export const useProviderReviews = (type: ProviderType, ref: string, q: { sort: Sort; stars?: number; withComment?: boolean; page: number }, enabled = true) => {
  const qs = new URLSearchParams({ sort: q.sort, page: String(q.page), ...(q.stars ? { stars: String(q.stars) } : {}), ...(q.withComment ? { withComment: "true" } : {}) });
  return useQuery({ queryKey: ["fb", "list", type, ref, qs.toString()], enabled: enabled && !!ref, placeholderData: (p) => p, queryFn: () => unwrap(raw.GET<ReviewPage>(`/api/v1/feedback/providers/${type}/${enc(ref)}/reviews?${qs}`)) });
};
/** Listing cards: one request for every card on screen. */
export const useCardRatings = (ids: string[]) => useQuery({ queryKey: ["fb", "cards", [...ids].sort().join(",")], enabled: ids.length > 0, staleTime: 60_000, queryFn: async () => new Map((await unwrap(raw.GET<CardRating[]>(`/api/v1/feedback/ratings?ids=${enc(ids.slice(0, 50).join(","))}`))).map((r) => [r.id, r])) });
export const useReportReview = () => useMutation({ mutationFn: (b: { id: string; reason: string }) => unwrap(raw.POST<{ status: string }>(`/api/v1/feedback/reviews/${enc(b.id)}/report`, { body: { reason: b.reason } })) });

export const REPORT_REASONS = ["OFFENSIVE", "PERSONAL_DATA", "FAKE", "NOT_A_PATIENT", "OTHER"] as const;
/** The public profile route of any provider type (Clinic listings keep their doctor page). */
export const providerReviewsPath = (type: ProviderType, ref: string) => `/providers/${type.toLowerCase().replace(/_/g, "-")}/${enc(ref)}`;
export const typeFromSlug = (slug: string): ProviderType | null => {
  const t = slug.toUpperCase().replace(/-/g, "_");
  return (["CLINIC_DOCTOR", "NURSE", "PHYSIO", "PHARMACY", "LAB", "RADIOLOGY", "DENTAL"] as const).find((x) => x === t) ?? null;
};
export const labelOf = (l: { en: string; ar: string }, lang: string) => (lang.startsWith("ar") ? l.ar : l.en);
