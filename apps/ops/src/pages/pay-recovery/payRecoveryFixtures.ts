import type { PayRecoveryPageData } from "./payRecoveryModel";

export const SYNTHETIC_NOW_ISO = "2026-12-26T09:00:00.000Z";
export const SYNTHETIC_ACTOR_ID = "checker-preview-02";

export const SYNTHETIC_PAY_RECOVERY_DATA: PayRecoveryPageData = Object.freeze({
  gate: Object.freeze({ state: "INACTIVE_UNVALIDATED" as const, missingKeys: Object.freeze(["EG.recoveryCapMinor", "EG.reviewWindowDays"]) }),
  policies: Object.freeze([
    Object.freeze({ id: "pol-syn-eg-1", country: "EG", version: 1, status: "DRAFT" as const, makerId: "maker-preview-01", checkerId: null, updatedAtIso: "2026-12-25T14:00:00.000Z" }),
    Object.freeze({ id: "pol-syn-sa-1", country: "SA", version: 2, status: "PENDING_VALIDATION" as const, makerId: "maker-preview-01", checkerId: null, updatedAtIso: "2026-12-25T15:30:00.000Z" }),
  ]),
  parameters: Object.freeze([
    Object.freeze({ key: "EG.recoveryCapMinor", country: "EG", valueSummary: null, validation: "UNVALIDATED" as const, counselRef: null }),
    Object.freeze({ key: "EG.reviewWindowDays", country: "EG", valueSummary: null, validation: "PENDING_LEGAL" as const, counselRef: "PACK-REF-PENDING-01" }),
    Object.freeze({ key: "SA.offsetScheduleDays", country: "SA", valueSummary: null, validation: "UNVALIDATED" as const, counselRef: null }),
  ]),
  claims: Object.freeze([
    Object.freeze({ id: "clm-syn-0001", country: "EG", currency: "EGP", amountMinor: 125000, state: "OPEN" as const, ageDays: 12, policyVersionId: "pol-syn-eg-1", ledgerTxCount: 2 }),
    Object.freeze({ id: "clm-syn-0002", country: "EG", currency: "EGP", amountMinor: 450000, state: "PAUSED" as const, ageDays: 47, policyVersionId: "pol-syn-eg-1", ledgerTxCount: 1 }),
    Object.freeze({ id: "clm-syn-0003", country: "SA", currency: "SAR", amountMinor: 86000, state: "OPEN" as const, ageDays: 75, policyVersionId: "pol-syn-sa-1", ledgerTxCount: 3 }),
  ]),
  holds: Object.freeze([
    Object.freeze({ id: "hld-syn-0001", country: "EG", currency: "EGP", holdClass: "dispute" as const, amountMinor: 90000, state: "ACTIVE" as const, reviewDueIso: "2027-01-10T00:00:00.000Z", validated: false }),
    Object.freeze({ id: "hld-syn-0002", country: "SA", currency: "SAR", holdClass: "risk" as const, amountMinor: 40000, state: "PENDING" as const, reviewDueIso: "2027-01-05T00:00:00.000Z", validated: false }),
  ]),
  approvals: Object.freeze([
    Object.freeze({ id: "apr-syn-0001", kind: "POLICY_PUBLISH" as const, subjectRef: "pol-syn-eg-1", makerId: "maker-preview-01", state: "PENDING" as const, moneyMoving: false }),
    Object.freeze({ id: "apr-syn-0002", kind: "WRITE_OFF" as const, subjectRef: "clm-syn-0001", makerId: "maker-preview-01", state: "PENDING" as const, moneyMoving: true }),
    Object.freeze({ id: "apr-syn-0003", kind: "PARAMETER_VALIDATE" as const, subjectRef: "EG.reviewWindowDays", makerId: "checker-preview-02", state: "PENDING" as const, moneyMoving: false }),
  ]),
  audit: Object.freeze([
    Object.freeze({ id: "aud-syn-0001", atIso: "2026-12-25T14:00:00.000Z", actorId: "maker-preview-01", actionCode: "POLICY_DRAFT_CREATED", reasonCode: "COUNTRY_OVERLAY_PREPARED" }),
    Object.freeze({ id: "aud-syn-0002", atIso: "2026-12-25T15:30:00.000Z", actorId: "maker-preview-01", actionCode: "PARAMETER_SUBMITTED", reasonCode: "COUNSEL_PACK_ATTACHED" }),
    Object.freeze({ id: "aud-syn-0003", atIso: "2026-12-25T16:10:00.000Z", actorId: "gate-service", actionCode: "MONEY_GATE_EVALUATED", reasonCode: "INACTIVE_UNVALIDATED_PARAMETERS" }),
  ]),
});
