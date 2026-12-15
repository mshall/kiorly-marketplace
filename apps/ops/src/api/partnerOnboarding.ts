import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

export type StepState = "DONE" | "FAILED" | "WARN" | "PENDING" | "ACTION" | "LOCKED";
export interface PartnerStep { key: string; type: "AUTO" | "HUMAN"; state: StepState; code?: string; detail?: Record<string, unknown>; actor?: "ops_admin" | "super_admin"; link?: string }
export interface PartnerRow { id: string; kind: "CLINIC" | "NURSE" | "PHARMACY" | "LAB" | "RADIOLOGY" | "DENTAL"; name: string; nameAr?: string | null; market: string; status: string; progress: number; humanActions: string[]; createdAt: string; updatedAt: string }
export interface ProviderPolicyAdvice {
  policyVersion: string;
  countryCode: string;
  vertical: string;
  operatingMode: string;
  organizationType: string;
  documents: Array<{ key: string; kind: string; required: boolean }>;
  credentials: Array<{ key: string; kind: string; required: boolean; registry?: string }>;
  risk: { tier: string; reasons: string[]; forceManualReview: boolean };
  activationGates: Record<string, boolean>;
  straightThroughEligible: boolean;
  productionVerificationRequired: true;
}
export interface GovernmentRegistryGate {
  registry: "EMS" | "EDA" | "MOH";
  integrationStatus: "AWAITING_HUMAN_CONFIRMATION" | "FIXTURE_ADVISORY_ONLY" | "LIVE_ENABLED";
  liveIntegrationAllowed: boolean;
  humanVerificationRequired: true;
  note: string;
}
export interface PartnerDetail extends Omit<PartnerRow, "humanActions"> {
  orgRef: string; baseUrl?: string | null; clientKey?: string | null; decisionReason?: string | null; checksRunAt?: string | null; requestedBy?: string | null; approvedBy?: string | null; liveAt?: string | null;
  rotationPending: boolean; steps: PartnerStep[]; blockers: string[]; humanActions: string[]; readiness: Record<string, unknown>;
  /** OB-13: Kiorly-only verification record (never partner input). */
  verification?: { documentIntelligence: { recommendation?: string; quality?: string; classification?: string; decisionRequired?: boolean; provenance?: string } | null; whatsappOptIn: { masked: string; recordedAt: string; recordedBy: string; evidenceRef: string } | null };
  /** E09 / ADR-109 policy advice (documents, credentials, risk). Informative — ops go-live stays authoritative. */
  providerPolicy?: ProviderPolicyAdvice;
  /** EMS/EDA/MOH — live government APIs await founder confirmation. */
  governmentRegistries?: GovernmentRegistryGate[];
}
const B = "/admin/onboarding/partners";
const K = { list: ["pob", "list"] as const, one: (id: string) => ["pob", id] as const, audit: (id: string) => ["pob", id, "audit"] as const };

export const usePartnerConnections = () => useQuery({ queryKey: K.list, queryFn: () => rawApi<PartnerRow[]>("GET", B), refetchInterval: 15_000 });
export const usePartnerConnection = (id: string) => useQuery({ queryKey: K.one(id), queryFn: () => rawApi<PartnerDetail>("GET", `${B}/${id}`) });
export const usePartnerAudit = (id: string) => useQuery({ queryKey: K.audit(id), queryFn: () => rawApi<Array<{ id: string; actor: string; action: string; createdAt: string }>>("GET", `${B}/${id}/audit`) });

/** Every action returns the refreshed detail, which is written straight into the cache. */
export function usePartnerAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { path: string; body?: unknown }) => rawApi<PartnerDetail>("POST", `${B}/${id}/${v.path}`, v.body ?? {}),
    onSuccess: (d) => { qc.setQueryData(K.one(id), d); void qc.invalidateQueries({ queryKey: K.list }); void qc.invalidateQueries({ queryKey: K.audit(id) }); },
  });
}

export type DocumentIntelligenceAdvice = {
  recommendation: string;
  quality: string;
  classification: string;
  decisionRequired: true;
  advisory: true;
  confidence?: number;
  connectionId: string;
  view: PartnerDetail;
};

/** E09 document-intelligence fixture — returns advice + refreshed connection view. */
export function useDocumentIntelligence(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { documentRef: string; mimeType: string; byteLength: number; label?: string }) =>
      rawApi<DocumentIntelligenceAdvice>("POST", `${B}/${id}/document-intelligence`, body),
    onSuccess: (r) => {
      if (r.view) qc.setQueryData(K.one(id), r.view);
      void qc.invalidateQueries({ queryKey: K.audit(id) });
    },
  });
}

export type LicenceAdviceResult = {
  advisory: true;
  decisionRequired: true;
  humanVerificationRequired: true;
  recommendation: string;
  result: string;
  provenance: string;
  note?: string;
  governmentRegistry?: GovernmentRegistryGate;
  validUntil: string | null;
};

/** Advisory EMS/EDA/MOH lookup — never marks verify_licence done. */
export function useLicenceAdvice(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { registry: "EMS" | "EDA" | "MOH"; licenceNumber: string; fullName?: string }) =>
      rawApi<LicenceAdviceResult>("POST", `${B}/${id}/licence-advice`, body),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: K.audit(id) }); },
  });
}

export type EnterprisePolicyResult = {
  mode: "D";
  decisionRequired: true;
  organizationType: string;
  verticals: string[];
  documents: Array<{ key: string; required: boolean }>;
  credentials: Array<{ key: string; required: boolean; registry?: string }>;
  straightThroughEligible: boolean;
  productionVerificationRequired: true;
};

/** Mode D multi-vertical / enterprise policy advice (fixture). */
export function useEnterprisePolicyAdvice() {
  return useMutation({
    mutationFn: (body: { verticals: string[]; organizationType: string; operatingMode?: string }) =>
      rawApi<EnterprisePolicyResult>("POST", `${B}/enterprise-policy`, body),
  });
}
