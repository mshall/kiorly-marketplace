import { canOpen } from "@/lib/roleAccess";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "product";

export type GateState = "ACTIVE" | "INACTIVE_UNVALIDATED";
export interface GateStatus { readonly state: GateState; readonly missingKeys: readonly string[] }

export type PolicyLifecycle = "DRAFT" | "PENDING_VALIDATION" | "VALIDATED" | "APPROVED" | "SCHEDULED" | "ACTIVE" | "SUSPENDED" | "EXPIRED" | "SUPERSEDED";
export interface PolicyVersionRow { readonly id: string; readonly country: string; readonly version: number; readonly status: PolicyLifecycle; readonly makerId: string; readonly checkerId: string | null; readonly updatedAtIso: string }

export type ParameterValidation = "UNVALIDATED" | "PENDING_LEGAL" | "VALIDATED";
export interface PolicyParameterRow { readonly key: string; readonly country: string; readonly valueSummary: string | null; readonly validation: ParameterValidation; readonly counselRef: string | null }

export interface ClaimRow { readonly id: string; readonly country: string; readonly currency: string; readonly amountMinor: number; readonly state: "OPEN" | "PAUSED" | "ALLOCATED"; readonly ageDays: number; readonly policyVersionId: string; readonly ledgerTxCount: number }
export interface HoldRow { readonly id: string; readonly country: string; readonly currency: string; readonly holdClass: "regulatory" | "dispute" | "risk"; readonly amountMinor: number; readonly state: "ACTIVE" | "PENDING"; readonly reviewDueIso: string; readonly validated: boolean }
export type ApprovalKind = "POLICY_PUBLISH" | "PARAMETER_VALIDATE" | "WRITE_OFF" | "PARTIAL_RELEASE";
export interface ApprovalRow { readonly id: string; readonly kind: ApprovalKind; readonly subjectRef: string; readonly makerId: string; readonly state: "PENDING" | "APPROVED" | "REJECTED"; readonly moneyMoving: boolean }
export interface AuditRow { readonly id: string; readonly atIso: string; readonly actorId: string; readonly actionCode: string; readonly reasonCode: string }

export interface PayRecoveryPageData {
  readonly gate: GateStatus;
  readonly policies: readonly PolicyVersionRow[];
  readonly parameters: readonly PolicyParameterRow[];
  readonly claims: readonly ClaimRow[];
  readonly holds: readonly HoldRow[];
  readonly approvals: readonly ApprovalRow[];
  readonly audit: readonly AuditRow[];
}

export type ActionBlockReason = "OK" | "FLAG_OFF" | "GATE_INACTIVE_UNVALIDATED" | "PORT_UNAVAILABLE";
export type ApprovalBlockReason = ActionBlockReason | "SELF_APPROVAL_BLOCKED" | "ALREADY_DECIDED";

export const parameterTone = (v: ParameterValidation): Tone => (v === "VALIDATED" ? "success" : "warning");
export const policyTone = (s: PolicyLifecycle): Tone => (s === "ACTIVE" ? "success" : s === "SUSPENDED" || s === "EXPIRED" ? "danger" : s === "DRAFT" ? "neutral" : "warning");
export const claimStateTone = (s: ClaimRow["state"]): Tone => (s === "OPEN" ? "info" : s === "PAUSED" ? "warning" : "success");
export const holdStateTone = (s: HoldRow["state"]): Tone => (s === "ACTIVE" ? "warning" : "neutral");
export const isOperationalPolicyStatus = (s: PolicyLifecycle): boolean => s === "ACTIVE";
export const parameterIsOperational = (p: PolicyParameterRow): boolean => p.validation === "VALIDATED";

export function canAttemptAction(args: { readonly moneyMoving: boolean; readonly gate: GateStatus; readonly flagOn: boolean; readonly portAvailable: boolean }): { readonly allowed: boolean; readonly reasonCode: ActionBlockReason } {
  if (!args.flagOn) return { allowed: false, reasonCode: "FLAG_OFF" };
  if (args.moneyMoving && args.gate.state !== "ACTIVE") return { allowed: false, reasonCode: "GATE_INACTIVE_UNVALIDATED" };
  if (!args.portAvailable) return { allowed: false, reasonCode: "PORT_UNAVAILABLE" };
  return { allowed: true, reasonCode: "OK" };
}

export function canApproveItem(item: ApprovalRow, actorId: string, gate: GateStatus, flagOn: boolean, portAvailable: boolean): { readonly allowed: boolean; readonly reasonCode: ApprovalBlockReason } {
  if (item.state !== "PENDING") return { allowed: false, reasonCode: "ALREADY_DECIDED" };
  if (item.makerId === actorId) return { allowed: false, reasonCode: "SELF_APPROVAL_BLOCKED" };
  return canAttemptAction({ moneyMoving: item.moneyMoving, gate, flagOn, portAvailable });
}

export type BlockReasonCode = ApprovalBlockReason;

export function blockReasonLabelKey(code: BlockReasonCode): string {
  switch (code) {
    case "OK": return "reasonReady";
    case "FLAG_OFF": return "reasonFlagOff";
    case "GATE_INACTIVE_UNVALIDATED": return "reasonGateInactive";
    case "PORT_UNAVAILABLE": return "reasonPortUnavailable";
    case "SELF_APPROVAL_BLOCKED": return "reasonSelfApproval";
    case "ALREADY_DECIDED": return "reasonAlreadyDecided";
  }
}

export function parameterStatusLabelKey(v: ParameterValidation): string {
  return v === "VALIDATED" ? "paramValidated" : v === "PENDING_LEGAL" ? "paramPendingReview" : "paramUnvalidated";
}

export function policyStatusLabelKey(s: PolicyLifecycle): string {
  switch (s) {
    case "DRAFT": return "polDraft";
    case "PENDING_VALIDATION": return "polPendingValidation";
    case "VALIDATED": return "polValidated";
    case "APPROVED": return "polApproved";
    case "SCHEDULED": return "polScheduled";
    case "ACTIVE": return "polActive";
    case "SUSPENDED": return "polSuspended";
    case "EXPIRED": return "polExpired";
    case "SUPERSEDED": return "polSuperseded";
  }
}

export function genericStateLabelKey(s: string): string {
  if (s === "OPEN") return "stOpen";
  if (s === "PAUSED") return "stPaused";
  if (s === "ALLOCATED") return "stAllocated";
  if (s === "ACTIVE") return "polActive";
  if (s === "PENDING") return "stPending";
  if (s === "APPROVED") return "polApproved";
  if (s === "REJECTED") return "stRejected";
  return "stUnknown";
}

export function holdClassLabelKey(h: HoldRow["holdClass"]): string {
  return h === "regulatory" ? "holdClassRegulatory" : h === "dispute" ? "holdClassDispute" : "holdClassRisk";
}

export type AgeBucketCode = "d0_30" | "d31_60" | "d61_90" | "d90p";
export function ageBucketCode(ageDays: number): AgeBucketCode {
  if (!Number.isInteger(ageDays) || ageDays < 0) throw new Error("INVALID_AGE_DAYS");
  if (ageDays <= 30) return "d0_30";
  if (ageDays <= 60) return "d31_60";
  if (ageDays <= 90) return "d61_90";
  return "d90p";
}

export function ageBucketLabelKey(b: AgeBucketCode): string {
  return b === "d0_30" ? "ageD0_30" : b === "d31_60" ? "ageD31_60" : b === "d61_90" ? "ageD61_90" : "ageD90p";
}

export interface ExposureSummaryLine { readonly currency: string; readonly claimMinor: number; readonly holdMinor: number; readonly claimCount: number; readonly holdCount: number }

function addSafe(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) throw new Error("AMOUNT_NOT_SAFE_INTEGER");
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error("AMOUNT_OVERFLOW");
  return sum;
}

export function summarizeExposure(claims: readonly ClaimRow[], holds: readonly HoldRow[]): readonly ExposureSummaryLine[] {
  const map = new Map<string, { claimMinor: number; holdMinor: number; claimCount: number; holdCount: number }>();
  for (const c of claims) {
    if (!Number.isSafeInteger(c.amountMinor) || c.amountMinor < 0) throw new Error("AMOUNT_NOT_SAFE_INTEGER");
    const cur = map.get(c.currency) ?? { claimMinor: 0, holdMinor: 0, claimCount: 0, holdCount: 0 };
    map.set(c.currency, { ...cur, claimMinor: addSafe(cur.claimMinor, c.amountMinor), claimCount: cur.claimCount + 1 });
  }
  for (const h of holds) {
    if (!Number.isSafeInteger(h.amountMinor) || h.amountMinor < 0) throw new Error("AMOUNT_NOT_SAFE_INTEGER");
    const cur = map.get(h.currency) ?? { claimMinor: 0, holdMinor: 0, claimCount: 0, holdCount: 0 };
    map.set(h.currency, { ...cur, holdMinor: addSafe(cur.holdMinor, h.amountMinor), holdCount: cur.holdCount + 1 });
  }
  return Object.freeze([...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, v]) => Object.freeze({ currency, ...v })));
}

export interface AgingBucketLine { readonly currency: string; readonly bucket: AgeBucketCode; readonly count: number; readonly amountMinor: number }

export function agingSummaryRows(claims: readonly ClaimRow[]): readonly AgingBucketLine[] {
  const map = new Map<string, { currency: string; bucket: AgeBucketCode; count: number; amountMinor: number }>();
  const order: readonly AgeBucketCode[] = ["d0_30", "d31_60", "d61_90", "d90p"];
  for (const c of claims) {
    const b = ageBucketCode(c.ageDays);
    const key = `${c.currency}:${b}`;
    const prev = map.get(key) ?? { currency: c.currency, bucket: b, count: 0, amountMinor: 0 };
    map.set(key, { currency: c.currency, bucket: b, count: prev.count + 1, amountMinor: addSafe(prev.amountMinor, c.amountMinor) });
  }
  const rows = [...map.values()].sort((a, b) => (a.currency !== b.currency ? (a.currency < b.currency ? -1 : 1) : order.indexOf(a.bucket) - order.indexOf(b.bucket)));
  return Object.freeze(rows.map((r) => Object.freeze({ ...r })));
}

export function filterRowsByText<T>(rows: readonly T[], query: string, fields: (row: T) => readonly string[]): readonly T[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => fields(r).some((f) => f.toLowerCase().includes(q)));
}

export interface ActionPortRequest {
  readonly actionCode: string;
  readonly subjectRef: string;
  readonly actorId: string;
  readonly policyVersionId: string;
  readonly requestedAtIso: string;
}

export interface ActionPortResult { readonly ok: boolean; readonly code: string }

export interface ProposalPreview {
  readonly actionCode: string;
  readonly subjectRef: string;
  readonly actorId: string;
  readonly policyVersionId: string;
  readonly requestedAtIso: string;
  readonly idempotencyKeyPreview: string;
  readonly makerChecker: "REQUIRED";
  readonly state: "PROPOSAL_PREVIEW";
}

export function buildProposalPreview(req: ActionPortRequest): ProposalPreview {
  if (!req.actionCode || !req.subjectRef || !req.actorId || !req.policyVersionId || !req.requestedAtIso) throw new Error("INCOMPLETE_PROPOSAL_CONTEXT");
  const key = `preview:${req.actionCode}:${req.subjectRef}:${req.policyVersionId}`;
  if (key.length > 200) throw new Error("PROPOSAL_KEY_TOO_LONG");
  return Object.freeze({
    actionCode: req.actionCode,
    subjectRef: req.subjectRef,
    actorId: req.actorId,
    policyVersionId: req.policyVersionId,
    requestedAtIso: req.requestedAtIso,
    idempotencyKeyPreview: key,
    makerChecker: "REQUIRED",
    state: "PROPOSAL_PREVIEW",
  });
}

export const PAY_CONTROL_NAV_PATH = "/pay-control" as const;
export const PAY_RECOVERY_NAV_PATH = "/pay-control/recovery" as const;

/** Navigation visibility inherits the existing /pay-control role and finance scope rules (canOpen checks both). */
export function canSeePayControlNav(roles: readonly string[]): boolean {
  return canOpen(roles, PAY_RECOVERY_NAV_PATH);
}

/** Roving focus index for Tab / Shift+Tab inside an open modal; wraps both ways, -1 when no focusable exists. */
export function nextDialogFocusIndex(currentIndex: number, delta: 1 | -1, focusableCount: number): number {
  if (focusableCount <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= focusableCount) return delta === 1 ? 0 : focusableCount - 1;
  const raw = currentIndex + delta;
  return (raw + focusableCount) % focusableCount;
}
