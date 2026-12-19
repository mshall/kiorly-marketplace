import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Passport V2 shadow check (super-admin + MFA step-up on the API). The app's own token is used; nothing here widens access. */
export interface ShadowRunResult { id: string; zeroLive: boolean; sinkMessages?: number; ledgerEntries?: number; scaleLabel?: string }
export interface ShadowRunRow { id: string; zeroLive: boolean; seed: number; providers: number; load: number; createdAt: string }

const KEY = ["passport-v2-shadow-runs"] as const;
export const useShadowRuns = (enabled: boolean) => useQuery({ queryKey: KEY, enabled, retry: 0, queryFn: () => rawApi<ShadowRunRow[]>("GET", "/admin/passport-v2/shadow/runs") });
export const useRunShadow = () => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => rawApi<ShadowRunResult>("POST", "/admin/passport-v2/shadow/runs", {}), onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
};
