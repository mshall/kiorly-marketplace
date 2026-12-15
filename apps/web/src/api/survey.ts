// The shared Kiorly survey page (contracts 1.63.0): a signed link from a provider's review invitation. Public (the token is the key); the answer goes to the provider.
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, unwrap } from "./client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
const raw = api as unknown as { GET<D>(p: string): R<D>; POST<D>(p: string, o?: { body?: unknown }): R<D> };
export interface SurveyView { orgName: string; product: string; locale: "ar" | "en" | null; answered: boolean; expiresAt: string }
export const NPS = Array.from({ length: 11 }, (_, i) => i);
export const surveyErrorKey = (code: string | undefined) => (code === "SURVEY_EXPIRED" ? "expired" : code === "ALREADY_ANSWERED" ? "answered" : code === "FEATURE_DISABLED" ? "off" : code === "SURVEY_INVALID" ? "invalid" : "generic");
export const useSurvey = (token: string) => useQuery({ queryKey: ["survey", token], retry: 0, queryFn: () => unwrap(raw.GET<SurveyView>(`/api/v1/surveys/${encodeURIComponent(token)}`)) });
export const useAnswerSurvey = (token: string) => useMutation({ mutationFn: (b: { nps: number; comment?: string }) => unwrap(raw.POST<{ status: string }>(`/api/v1/surveys/${encodeURIComponent(token)}`, { body: b })) });
