import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { rawApi } from "./client";

/** Surgical revenue assurance workspace (kiorly.revenue_assurance, launch-locked). Reads plus the review actions; the API enforces roles, step-up and the second person. */
export interface Money {
  currency: string; quotationValueMinor: number; eligibleFeeMinor: number; invoicedMinor: number; collectedMinor: number; outstandingMinor: number; overdueMinor: number; disputedMinor: number;
  unreconciledEligibleMinor: number; confirmedLeakageMinor: number; suspectedLeakageMinor: number; suspectedWithUnknownAmount: number; recoveredMinor: number; netRecoveryMinor: number | null;
  evidenceCoverageBps: number | null; reportingCompletenessBps: number | null; confirmedLeakageRateBps: number | null; limitations: string[];
}
export interface RaAlert { id: string; ruleId: string; severity: "CRITICAL" | "HIGH" | "ANALYTICAL"; category: string; caseId: string | null; status: string; currency: string | null; exposureMinor: number | null; investigationId: string | null; detectedAt: string; evidence: Record<string, unknown> }
export interface Workspace {
  timezone: string;
  cases: { total: number; active: number; bySource: Record<string, number>; bySurgeon: Record<string, number>; byHospital: Record<string, number>; byAgency: Record<string, number> };
  money: Money[];
  queues: {
    exceptions: RaAlert[];
    investigations: Array<{ id: string; state: string; caseId: string | null; openedAt: string; assigneeSub: string | null }>;
    disputes: Array<{ id: string; kind: string; state: string; caseId: string; reviewDueAt: string }>;
    statements: Array<{ id: string; partnerRef: string; periodStart: string; periodEnd: string; currency: string; closingMinor: number; rejectedLines: number }>;
    settlementDeadlines: Array<{ feeId: string; caseId: string; dueAt: string; outstandingMinor: number; currency: string }>;
    contractExpiry: Array<{ id: string; agreementKey: string; effectiveTo: string }>;
  };
  caseList: Array<{ caseId: string; externalRef: string | null; source: string | null; journeyStatus: string; facilityRef: string | null; feeCount: number }>;
}
export interface Trace {
  directPayments?: Array<{ id: string; partyRef: string; amountMinor: number; currency: string; state: string; patientAnswer: string | null }>;
  parties?: Array<{ ref: string; kind: string; canonicalId: string | null }>;
  case: { id: string; externalRef: string | null; journeyStatus: string; facilityRef: string | null; agencyRef: string | null };
  attribution: Array<{ version: number; source: string; status: string }>;
  quotations: Array<{ quotationId: string; revision: number; status: string; currency: string; patientPayableMinor: number }>;
  snapshots: Array<{ id: string; agreementKey: string; agreementVersion: number }>;
  evidence: Array<{ id: string; category: string; sourceKind: string; claim: string; occurredAt: string }>;
  fees: Array<{ id: string; agreementKey: string; state: string; currency: string; amountMinor: number; collectedMinor: number }>;
  feeEvents: Array<{ id: string; kind: string; amountMinor: number; at: string; ledgerKey: string | null }>;
  payments: Array<{ id: string; kind: string; amountMinor: number; currency: string }>;
}
export type Filters = Partial<Record<"from" | "to" | "market" | "agencyRef" | "facilityRef" | "clinicianRef" | "procedureId" | "source" | "feeState" | "investigationState", string>>;

const KEY = ["revenue-assurance"] as const;
const q = encodeURIComponent;
const useInv = () => { const qc = useQueryClient(); return () => void qc.invalidateQueries({ queryKey: KEY }); };
export const useRaWorkspace = (f: Filters) => useQuery({
  queryKey: [...KEY, "workspace", f], retry: 0,
  queryFn: () => rawApi<Workspace>("GET", `/revenue-assurance/workspace?${Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k}=${q(v!)}`).join("&")}`),
});
export const useRaTrace = (caseId: string | null) => useQuery({ queryKey: [...KEY, "trace", caseId], enabled: !!caseId, queryFn: () => rawApi<Trace>("GET", `/revenue-assurance/cases/${q(caseId!)}/trace`) });
export const useRaScan = () => { const inv = useInv(); return useMutation({ mutationFn: () => rawApi<{ casesScanned: number; raised: number; cleared: number }>("POST", "/revenue-assurance/scan", {}), onSuccess: inv }); };
export const useRaOpenInvestigation = () => { const inv = useInv(); return useMutation({ mutationFn: (v: { alertId: string; note: string }) => rawApi("POST", `/revenue-assurance/alerts/${q(v.alertId)}/investigation`, { note: v.note }), onSuccess: inv }); };
export const useRaStatementDecision = () => { const inv = useInv(); return useMutation({ mutationFn: (v: { id: string; approve: boolean }) => rawApi("POST", `/revenue-assurance/statements/${q(v.id)}/decision`, { approve: v.approve }), onSuccess: inv }); };

export interface Advice { narrative: { text: string; badge: 'AI' | 'MOCK' } | null; completion: { confidence: string }; findings: Array<{ ruleId: string }>; steps: string[] }
export interface AgreementRow { id: string; agreementKey: string; version: number; payerPartyRef: string; feeType: string; status: string }
export const useRaAdvice = (caseId: string, lang: string) => useQuery({ queryKey: [...KEY, "advice", caseId, lang], retry: 0, queryFn: () => rawApi<Advice>("GET", `/revenue-assurance/cases/${q(caseId)}/advisor?lang=${lang}`) });
export const useRaAgreements = () => useQuery({ queryKey: [...KEY, "agreements"], queryFn: () => rawApi<AgreementRow[]>("GET", "/revenue-assurance/agreements") });
export const useRaAct = () => { const inv = useInv(); return useMutation({ mutationFn: (v: { path: string; body: unknown }) => rawApi("POST", `/revenue-assurance/${v.path}`, v.body as object), onSuccess: inv }); };
