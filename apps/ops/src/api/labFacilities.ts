import { useQuery } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Lab facility review queue (ADR-101, L-P0-2). READ ONLY: the decision (maker-checker) is taken in the Lab's own verification state, which feeds Kiorex through POST /lab/facility-records. */
export interface FacilityRow { labId: string; name: string | null; verification: "NOT_VERIFIED" | "VERIFIED" | "EXPIRED" | "REVOKED"; accreditationBody: string | null; accreditationValidUntil: string | null; shownAs: "VERIFIED" | "NOT_VERIFIED"; updatedAt: string }
export const useLabFacilityQueue = () => useQuery({ queryKey: ["lab-facility-review"], queryFn: () => rawApi<FacilityRow[]>("GET", "/admin/lab/facility-review"), refetchInterval: 60_000 });
