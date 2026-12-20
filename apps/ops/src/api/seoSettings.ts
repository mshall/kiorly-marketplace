import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** SEO settings (Marketing): versioned per surface and section; ROBOTS and REDIRECTS wait for a second person. The API is the authority on roles and validation. */
export type SeoSurface = "kiorly-marketplace" | "kiorly-site";
export type SeoSection = "META" | "INDEXING" | "ROBOTS" | "REDIRECTS" | "VERIFICATION" | "ANALYTICS";
export const SECTIONS: SeoSection[] = ["META", "INDEXING", "ROBOTS", "REDIRECTS", "VERIFICATION", "ANALYTICS"];
export interface MetaText { title?: string; description?: string }
export interface MetaEntry { ar?: MetaText; en?: MetaText; ogImage?: string }
export interface Settings {
  meta: { defaultOgImage?: string; routes: Record<string, MetaEntry>; entities: Record<string, MetaEntry> };
  indexing: { routes: Record<string, { indexable?: boolean; sitemap?: boolean }>; noindexPaths: string[]; canonicalOverrides: { path: string; canonical: string }[]; structuredData: Record<string, boolean> };
  robots: { disallow: string[] };
  redirects: { rules: { from: string; to?: string; status: 301 | 410 }[] };
  verification: { google?: string; bing?: string; yandex?: string };
  analytics: { ga4?: string; gtm?: string };
}
export interface VersionRow { id: string; surface: SeoSurface; section: SeoSection; version: number; status: string; checksum: string; createdBy: string; createdAt: string; decidedBy: string | null; decidedAt: string | null; reason: string | null; decisionNote: string | null; payload?: unknown }
export interface Overview { surface: SeoSurface; effective: Settings & { versions: Record<SeoSection, number>; updatedAt: string | null }; canWrite: boolean; makerChecker: SeoSection[]; signed: boolean; pending: VersionRow[]; history: Record<SeoSection, VersionRow[]> }
export interface Issue { path: string; code: string; message: string }

/** Route keys and structured-data types per surface (mirrors the API schema; the API rejects anything else). */
export const ROUTES: Record<SeoSurface, string[]> = {
  "kiorly-marketplace": ["home", "hub", "city", "district", "care-district", "city-hub", "district-hub", "same-day", "telemedicine", "doctor", "nurse", "clinic", "pharmacy", "lab"],
  "kiorly-site": ["home"],
};
export const PLACEHOLDERS: Record<SeoSurface, string[]> = { "kiorly-marketplace": ["name", "specialty", "city", "district", "country", "clinic", "count", "fees", "rating", "where", "care", "brand"], "kiorly-site": ["brand"] };
export const SD_TYPES: Record<SeoSurface, string[]> = {
  "kiorly-marketplace": ["Organization", "WebSite", "BreadcrumbList", "CollectionPage", "ItemList", "Physician", "Dentist", "MedicalBusiness", "MedicalClinic", "Pharmacy", "AggregateRating"],
  "kiorly-site": ["Organization", "WebSite", "WebPage", "SoftwareApplication", "FAQPage"],
};
export const SECTION_KEY: Record<SeoSection, keyof Settings> = { META: "meta", INDEXING: "indexing", ROBOTS: "robots", REDIRECTS: "redirects", VERIFICATION: "verification", ANALYTICS: "analytics" };

const B = "/admin/seo-settings";
const key = (s: SeoSurface) => ["seo-settings", s] as const;
export const useSeoOverview = (s: SeoSurface) => useQuery({ queryKey: key(s), queryFn: () => rawApi<Overview>("GET", `${B}/${s}`) });
export const useSeoVersions = (s: SeoSurface, section: SeoSection | null) => useQuery({ queryKey: [...key(s), section], enabled: !!section, queryFn: () => rawApi<{ versions: VersionRow[] }>("GET", `${B}/${s}/${section}/versions`) });
function useChange<V, R = unknown>(s: SeoSurface, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: key(s) }) });
}
export const useValidateSection = (s: SeoSurface) => useMutation({ mutationFn: (v: { section: SeoSection; payload: unknown }) => rawApi<{ ok: boolean; issues: Issue[] }>("POST", `${B}/${s}/${v.section}/validate`, { payload: v.payload }) });
export const useSaveSection = (s: SeoSurface) => useChange(s, (v: { section: SeoSection; payload: unknown; reason: string }) => rawApi<VersionRow>("POST", `${B}/${s}/${v.section}`, { payload: v.payload, reason: v.reason }));
export const useRollback = (s: SeoSurface) => useChange(s, (v: { section: SeoSection; version: number; reason: string }) => rawApi<VersionRow>("POST", `${B}/${s}/${v.section}/rollback`, { version: v.version, reason: v.reason }));
export const useDecide = (s: SeoSurface) => useChange(s, (v: { id: string; action: "approve" | "reject" | "withdraw"; note?: string }) => rawApi<VersionRow>("POST", `${B}/${s}/versions/${v.id}/${v.action}`, v.note ? { note: v.note } : {}));
