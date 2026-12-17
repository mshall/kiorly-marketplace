import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi, rawBlob } from "@/api/client";

/** Help Center client (Workstream F). The server decides what each person may read; nothing here filters for security. */
const BASE = "/admin/internal/help";

export interface HelpSummary {
  articleId: string; featureId: string; kind: string; workspace: string; route: string | null; roleFamily: string | null;
  title: string; summary: string; language: string; dir: "ltr" | "rtl"; languages: string[];
  availability: { state: "available" | "disabled" | "partial" | "planned"; envFlag?: string };
  version: string; lastVerified: string; domain: string; humanReviewRequired: boolean;
  translation: { origin: string; review: string; notice: "MACHINE_DRAFT" | "MACHINE_DRAFT_HUMAN_REVIEW_REQUIRED" | null; fallback: boolean };
}
export interface HelpCatalogue { language: string; languages: Array<{ code: string; dir: string; review: string }>; appVersion: string; effectiveCapabilities: string[]; guides: HelpSummary[]; articles: HelpSummary[] }
export interface HelpSection { id: string; heading: string; body: string }
export interface HelpMediaRef { id: string; file: string; url: string; alt: string; callouts: Array<{ n: number; label: string }> }
export interface HelpArticle extends HelpSummary { sections: HelpSection[]; related: Array<{ articleId: string; title: string }>; media: HelpMediaRef[]; lastVerifiedAppVersion: string; appVersion: string }
export interface HelpMatch { articleId: string; kind: string; title: string; snippet: string; matchedLanguage: string }

/** i18n language -> help language code (any code the server knows; it falls back to English itself). */
export function useHelpLang(): string {
  const { i18n } = useTranslation();
  return (i18n.language || "en").toLowerCase().split(/[-_]/)[0]!;
}

export const useHelpCatalogue = (lang: string) => useQuery({ queryKey: ["help", "catalogue", lang], queryFn: () => rawApi<HelpCatalogue>("GET", `${BASE}/catalogue?lang=${encodeURIComponent(lang)}`), staleTime: 60_000 });
export const useHelpArticle = (id: string, lang: string) => useQuery({ queryKey: ["help", "article", id, lang], queryFn: () => rawApi<HelpArticle>("GET", `${BASE}/articles/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`), retry: false });
export const useHelpSearch = (q: string, lang: string) => useQuery({
  queryKey: ["help", "search", q, lang], enabled: q.trim().length >= 2,
  queryFn: () => rawApi<{ matches: HelpMatch[] }>("GET", `${BASE}/search?q=${encodeURIComponent(q.trim())}&lang=${encodeURIComponent(lang)}`),
});
export const useHelpContext = (route: string, lang: string) => useQuery({ queryKey: ["help", "context", route, lang], queryFn: () => rawApi<{ articles: HelpSummary[] }>("GET", `${BASE}/context?route=${encodeURIComponent(route)}&lang=${encodeURIComponent(lang)}`), staleTime: 120_000, retry: false });
export const useHelpFeedback = () => useMutation({
  mutationFn: (b: { articleId: string; kind: string; comment?: string; language: string }) => rawApi<{ ok: true; ticketId: string }>("POST", `${BASE}/feedback`, { ...b, appVersion: "ops" }),
});
/** Media is fetched with the bearer token (an <img src> cannot carry it) and shown from a blob URL. */
export const fetchHelpMedia = (url: string) => rawBlob(url);
