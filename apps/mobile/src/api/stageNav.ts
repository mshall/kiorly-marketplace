// Passport V3 g2 (sections 05, 06) patient routes. Declared by hand until the next `npm run gen:api` picks the new paths up from the API spec; the client, auth and error handling are the shared ones.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import { useEffect, useState } from "react";
import type createClient from "openapi-fetch";
import { useAuth } from "@/auth/AuthProvider";
import { prefs } from "@/lib/storage";
import { cacheKey, DEFAULT_PLACE, loadCached, navFromCache, parseNav, parsePlace, PLACE_KEY, saveCached, SAFE_NAV, type CachedNav, type Place, type StageNavState } from "@/lib/stageNav";
import { api, send } from "./client";

export type AreaKey = "DOCTOR_VISIT" | "DENTAL" | "LAB_TESTS" | "IMAGING" | "PHARMACY" | "HOME_NURSING";
export type Kind = "NOTIFY_ME" | "EARLY_ACCESS";
export type SubStatus = "JOINED" | "PENDING_VERIFICATION" | "INVITED" | "ELIGIBLE" | "UNAVAILABLE" | "WITHDRAWN";
export interface AreaCard { area: AreaKey; availability: string; canBook: boolean; canJoin: boolean; kindsOffered: Kind[]; copyKey: string }
export interface Sub { id: string; market: string; city: string; district: string | null; area: AreaKey; kind: Kind; status: SubStatus; interests: string[]; marketingConsent: boolean; actions: string[] }
export interface Overview { noticeVersion: string; broadInterests: string[]; areas: AreaCard[]; subscriptions: Sub[]; configVersion: number }
export interface PlaceOptions { cities: { key: string; nameEn: string; nameAr: string; areas: { key: string; nameEn: string; nameAr: string }[] }[] }
type J<T> = { responses: { 200: { content: { "application/json": T } } } };
type StagePaths = {
  "/api/v1/me/passport-v3/navigation": { get: J<unknown> & { parameters: { query?: Record<string, string> } } };
  "/api/v1/me/passport-v3/coming-soon": { get: J<Overview> & { parameters: { query?: Record<string, string> } } };
  "/api/v1/public/passport/waitlist/options": { get: J<PlaceOptions> & { parameters: { query?: Record<string, string> } } };
};
// The shared client carries the auth, language and 401 handling; only the path types are narrowed here.
const typed = api as unknown as ReturnType<typeof createClient<StagePaths>>;
const raw = async (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => {
  const call = (api as unknown as Record<string, (p: string, init: { body?: unknown }) => Promise<{ data?: unknown; error?: unknown; response: Response }>>)[method];
  return send(call.call(api, path, { body }));
};

export const appBuild = (): number | undefined => { const n = Number(Constants.nativeBuildVersion ?? Constants.expoConfig?.android?.versionCode); return Number.isFinite(n) && n > 0 ? n : undefined; };

export function usePlace() {
  const [place, setPlace] = useState<Place>(DEFAULT_PLACE);
  useEffect(() => { void prefs.get(PLACE_KEY).then((s) => setPlace(parsePlace(s))); }, []);
  const choose = async (p: Place) => { setPlace(p); await prefs.set(PLACE_KEY, JSON.stringify(p)); };
  return { place, choose };
}

/** The stage navigation for this person and place. Signed out, offline, slow, corrupt or expired all resolve to a valid state: never a spinner in front of core access. */
export function useStageNav(): StageNavState & { loading: boolean; refetch: () => void } {
  const { status } = useAuth();
  const { place } = usePlace();
  const key = cacheKey(place.market, place.city);
  const [cached, setCached] = useState<CachedNav | null>(null);
  useEffect(() => { void loadCached((k) => prefs.get(k), key).then(setCached); }, [key]);
  const q = useQuery({
    queryKey: ["stage-nav", place.market, place.city], enabled: status === "signedIn", staleTime: 60_000, retry: 0,
    queryFn: async () => {
      const build = appBuild();
      const res = await send(typed.GET("/api/v1/me/passport-v3/navigation", { params: { query: { market: place.market, ...(place.city ? { city: place.city } : {}), ...(build ? { build: String(build) } : {}) } } as never }));
      const nav = parseNav(res);
      if (!nav) throw new Error("STAGE_NAV_CORRUPT");
      await saveCached((k, v) => prefs.set(k, v), key, nav, Date.now());
      return nav;
    },
  });
  const state: StageNavState = q.data ? { ...q.data, stale: false, safeDefault: false } : navFromCache(cached, Date.now());
  return { ...(status === "signedIn" ? state : SAFE_NAV), loading: q.isLoading && !cached, refetch: () => void q.refetch() };
}

export function useComingSoon(place: Place, enabled = true) {
  return useQuery({ queryKey: ["coming-soon", place.market, place.city], enabled, retry: 0, queryFn: () => send(typed.GET("/api/v1/me/passport-v3/coming-soon", { params: { query: { market: place.market, ...(place.city ? { city: place.city } : {}) } } as never })) });
}
export const usePlaceOptions = (market: string) => useQuery({ queryKey: ["place-options", market], retry: 0, staleTime: 3600_000, queryFn: () => send(typed.GET("/api/v1/public/passport/waitlist/options", { params: { query: { market } } as never })) });

const useInvalidate = () => { const qc = useQueryClient(); return () => { void qc.invalidateQueries({ queryKey: ["coming-soon"] }); void qc.invalidateQueries({ queryKey: ["stage-nav"] }); }; };
const check = (p: Promise<unknown>) => p;
export function useJoin(noticeVersion: string) {
  const done = useInvalidate();
  return useMutation({ mutationFn: (b: { market: string; city: string; area: AreaKey; kind: Kind; interests: string[]; marketingConsent: boolean }) => check(raw("POST", "/api/v1/me/passport-v3/coming-soon/subscriptions", { ...b, noticeVersion })), onSuccess: done });
}
export function useEditSub() { const done = useInvalidate(); return useMutation({ mutationFn: (a: { id: string; body: Record<string, unknown> }) => check(raw("PATCH", `/api/v1/me/passport-v3/coming-soon/subscriptions/${encodeURIComponent(a.id)}`, a.body)), onSuccess: done }); }
export function useLeave() { const done = useInvalidate(); return useMutation({ mutationFn: (id: string) => check(raw("DELETE", `/api/v1/me/passport-v3/coming-soon/subscriptions/${encodeURIComponent(id)}`)), onSuccess: done }); }
export function useLeaveAll() { const done = useInvalidate(); return useMutation({ mutationFn: () => check(raw("POST", "/api/v1/me/passport-v3/coming-soon/withdraw-all")), onSuccess: done }); }
export function useVerify() { const done = useInvalidate(); return useMutation({ mutationFn: (id: string) => check(raw("POST", `/api/v1/me/passport-v3/coming-soon/subscriptions/${encodeURIComponent(id)}/verify`)), onSuccess: done }); }
export function useDismissCard(market: string) { const done = useInvalidate(); return useMutation({ mutationFn: (kind: string) => check(raw("POST", "/api/v1/me/passport-v3/home-card/dismiss", { market, kind })), onSuccess: done }); }
