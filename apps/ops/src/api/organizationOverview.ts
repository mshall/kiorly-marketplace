import { useMutation, useQuery } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Organization overview (identity registry). Opened by canonical id or resolved by an exact registration identifier; never by name or phone. */
export type ParticipationState = "LIVE" | "IN_ONBOARDING" | "PAUSED" | "REJECTED" | "NOT_CONNECTED";
export interface OrgOverview {
  generatedAt: string;
  identity: {
    id: string; market: string; status: string; legalName: string; legalNameAr: string; tradingNames: string[]; classifications: string[];
    registrationAuthority: string; registrationNumber: string; mergedIntoId: string | null; survivorId: string | null;
    registrations: { id: string; market: string; authority: string; scheme: string; status: string }[];
  };
  structure: {
    branches: { id: string; nameEn: string; nameAr: string; status: string; market: string; facilityId: string | null }[];
    facilities: { id: string; nameEn: string; nameAr: string; kind: string; status: string; licenceValidTo: string | null }[];
    activeUnits: number;
  };
  verification: {
    record: { status: string; verified: boolean; makerChecker: boolean | null };
    facilitiesByStatus: Record<string, number>; credentialsByStatus: Record<string, number>;
    credentials: { id: string; subjectKind: string; subjectId: string; type: string; status: string; expiresAt: string | null }[];
    openDisputes: number; openDuplicateCandidates: number;
    control: { id: string; type: string; sourceKind: string; sourceId: string; status: string }[];
  };
  mappings: { id: string; entityType: string; canonicalId: string; product: string; localId: string; status: string }[];
  participation: {
    mappingId: string; product: string; kind: string; localId: string; state: ParticipationState; partnerConnectionId: string | null;
    partnerStatus: string | null; approvedAt: string | null; liveAt: string | null; listingsByStatus: Record<string, number> | null;
  }[];
  subscription: { state: "needs_domain_api"; owner: "product"; tenants: { product: string; localId: string }[] };
}

export const useOrgOverview = (id: string | undefined) =>
  useQuery({ queryKey: ["org-overview", id], enabled: !!id, retry: false, queryFn: () => rawApi<OrgOverview>("GET", `/identity/organizations/${encodeURIComponent(id!)}/overview`) });

export const useResolveOrganization = () =>
  useMutation({
    mutationFn: (v: { market: string; authority: string; value: string }) =>
      rawApi<{ matches: { id: string; status: string }[] }>("POST", "/identity/resolve", { entityType: "ORGANIZATION", ...v }),
  });
