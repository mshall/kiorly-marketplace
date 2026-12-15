import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** G-XP-01 (2c-A): which Kiorly Radiology partner registration runs each imaging facility. Set once at partner onboarding; a re-link needs a note. Ops reads, super admin links (the API enforces both). */
export interface RadiologyRegistration { id: string; name: string; active: boolean; baseUrl: string | null }
export interface FacilityLink { facilityId: string; facilityName: string | null; registrationId: string; registrationName: string | null; registrationActive: boolean; radiologyOrgId: string; linkedBy: string; note: string | null; updatedAt: string }
export interface CandidateFacility { facilityId: string; orgId: string; name: string; governorate?: string | null; modalities?: string[] }

const KEY = ["imaging-links"] as const;
export const useRadiologyRegistrations = () => useQuery({ queryKey: [...KEY, "registrations"], queryFn: () => rawApi<RadiologyRegistration[]>("GET", "/admin/imaging/radiology-registrations") });
export const useFacilityLinks = () => useQuery({ queryKey: [...KEY, "links"], queryFn: () => rawApi<FacilityLink[]>("GET", "/admin/imaging/radiology-links") });
export const useCandidates = (registrationId: string | null) => useQuery({ queryKey: [...KEY, "candidates", registrationId], enabled: !!registrationId, retry: false, queryFn: () => rawApi<CandidateFacility[]>("GET", `/admin/imaging/radiology-registrations/${encodeURIComponent(registrationId!)}/facilities`) });
export const useLinkFacility = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { facilityId: string; registrationId: string; radiologyOrgId: string; relink?: boolean; note?: string }) =>
      rawApi<{ unchanged: boolean }>("PUT", `/admin/imaging/facilities/${encodeURIComponent(v.facilityId)}/radiology-link`, { registrationId: v.registrationId, radiologyOrgId: v.radiologyOrgId, ...(v.relink ? { relink: true, note: v.note } : {}) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
};

/** The imaging centre records as ops sees them (licence facts and where they came from). */
export interface FacilityRecordView { facilityId: string; name: string; effectiveVerification: string; licenceNo: string | null; licenceValidUntil: string | null; radiationLicenceValidUntil: string | null; licenceSource: string | null; licenceIssuer?: string | null; licenceEvidenceBy: string | null }
export const useFacilityRecords = () => useQuery({ queryKey: [...KEY, "records"], queryFn: () => rawApi<FacilityRecordView[]>("GET", "/admin/imaging/facilities") });
export interface LicenceEvidence { licenceNo: string; issuer: string; licenceValidUntil: string; radiationLicenceNo?: string; radiationLicenceValidUntil?: string; documentRef: string; note?: string }
/** Licence evidence checked by Kiorly (super admin), when the centre sends none (contracts 1.39.0 fields are optional). Audited; the person who enters it cannot confirm the approval. */
export const useRecordLicenceEvidence = () => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: { facilityId: string } & LicenceEvidence) => { const { facilityId, ...b } = v; return rawApi<FacilityRecordView>("PUT", `/admin/imaging/facility-review/${encodeURIComponent(facilityId)}/licence-evidence`, b); }, onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }) });
};
