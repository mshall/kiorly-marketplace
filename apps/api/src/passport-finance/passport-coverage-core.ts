// PASSPORT_SCALE_01 section 16 (ps-06): insurance readiness, pure rules.
//
// Coverage is evidence with a source and a time, never a promise. Three trust levels are kept apart: what the patient typed (PATIENT_ENTERED), what a provider
// recorded at the desk (PROVIDER_RECORDED) and what was verified with the insurer (VERIFIED). Only VERIFIED coverage can ever say "approved", and even then the
// answer carries `reimbursementPromised: false`: a directory match or an approval is not a payment guarantee.

export type CoverageSource = 'PATIENT_ENTERED' | 'PROVIDER_RECORDED' | 'VERIFIED';

export type BenefitRule = { serviceCode: string; covered: boolean; copayMinor?: number; coinsuranceBps?: number; annualLimitMinor?: number };
export type ApprovalRef = { ref: string; serviceCode: string; status: 'APPROVED' | 'DENIED' | 'PENDING'; decidedAt: Date | null };

export type CoverageRecord = {
  id: string;
  /** The account that holds the card. */
  holderSub: string;
  /** The covered person when it is a dependant of the holder; null = the holder. Benefits are per person: a spouse or child is never covered by the holder's row implicitly. */
  dependantId: string | null;
  insurerName: string;
  planName: string | null;
  networkName: string | null;
  source: CoverageSource;
  recordedAt: Date;
  verifiedAt: Date | null;
  validFrom: Date | null;
  validUntil: Date | null;
  benefits: BenefitRule[];
  approvals: ApprovalRef[];
  claimRefs: string[];
};

export type CoverageStatus = 'NOT_YET_ACTIVE' | 'ACTIVE' | 'EXPIRED';

export function coverageStatus(c: Pick<CoverageRecord, 'validFrom' | 'validUntil'>, now: Date): CoverageStatus {
  if (c.validUntil && now.getTime() > endOfDay(c.validUntil)) return 'EXPIRED';
  if (c.validFrom && now.getTime() < c.validFrom.getTime()) return 'NOT_YET_ACTIVE';
  return 'ACTIVE';
}
const endOfDay = (d: Date) => d.getTime() + 86_400_000 - 1;

/** The honest label a screen shows beside coverage: where it came from and when that was. */
export function trustLabel(c: Pick<CoverageRecord, 'source' | 'recordedAt' | 'verifiedAt'>): { source: CoverageSource; asOf: Date } {
  return { source: c.source, asOf: c.source === 'VERIFIED' && c.verifiedAt ? c.verifiedAt : c.recordedAt };
}

export type EligibilityOutcome = 'EXPIRED' | 'NOT_YET_ACTIVE' | 'WRONG_PERSON' | 'UNVERIFIED' | 'NOT_COVERED_BY_PLAN' | 'DENIED' | 'PENDING_APPROVAL' | 'APPROVED';

export type Eligibility = {
  outcome: EligibilityOutcome;
  /** Always false. Coverage information is not a payment guarantee. */
  reimbursementPromised: false;
  basis: { source: CoverageSource; asOf: Date };
  /** The patient's expected share in minor units when the rule states one; otherwise null (unknown, not zero). */
  expectedCopayMinor: number | null;
};

/**
 * Can this coverage row be relied on for this person and service today? Order matters: a wrong person or an expired card is answered before benefits are read,
 * a patient-typed or desk-recorded row stays UNVERIFIED whatever its benefit list says, and a denial on file always wins over a generic benefit.
 */
export function eligibilityFor(c: CoverageRecord, person: { dependantId: string | null }, serviceCode: string, now: Date): Eligibility {
  const basis = trustLabel(c);
  const out = (outcome: EligibilityOutcome, expectedCopayMinor: number | null = null): Eligibility => ({ outcome, reimbursementPromised: false, basis, expectedCopayMinor });
  if ((c.dependantId ?? null) !== (person.dependantId ?? null)) return out('WRONG_PERSON');
  const status = coverageStatus(c, now);
  if (status === 'EXPIRED') return out('EXPIRED');
  if (status === 'NOT_YET_ACTIVE') return out('NOT_YET_ACTIVE');
  if (c.source !== 'VERIFIED') return out('UNVERIFIED');
  const approval = c.approvals.filter((a) => a.serviceCode === serviceCode).sort((a, b) => (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0))[0];
  if (approval?.status === 'DENIED') return out('DENIED');
  const rule = c.benefits.find((b) => b.serviceCode === serviceCode);
  if (!rule || !rule.covered) return out('NOT_COVERED_BY_PLAN');
  if (approval?.status === 'PENDING') return out('PENDING_APPROVAL', rule.copayMinor ?? null);
  return out('APPROVED', rule.copayMinor ?? null);
}

/** What a search may be filtered by. Only the network name: no member number, card image, policy reference or document ever goes into a search request. */
export type NetworkFilter = { networkName: string };

export function networkFilterFor(c: Pick<CoverageRecord, 'networkName'>): NetworkFilter | null {
  const n = c.networkName?.trim();
  return n ? { networkName: n } : null;
}

export type DirectoryProvider = { id: string; networks: string[] };

/** Providers listed under the approved network. A listing match says "in the listed network", never "covered": the answer carries the same no-promise flag. */
export function applyNetworkFilter(providers: DirectoryProvider[], filter: NetworkFilter | null): { providerId: string; inNetwork: boolean; reimbursementPromised: false }[] {
  const wanted = filter?.networkName.toLowerCase();
  return providers.map((p) => ({ providerId: p.id, inNetwork: !!wanted && p.networks.some((n) => n.toLowerCase() === wanted), reimbursementPromised: false as const }));
}

// ───────────── writers (ps-06 phase 2) ─────────────

export type ProviderRecordInput = { insurerName: string; planName?: string | null; networkName?: string | null; validFrom?: Date | null; validUntil?: Date | null; benefits?: BenefitRule[]; approvals?: ApprovalRef[]; claimRefs?: string[] };
export type WriteResult = Pick<CoverageRecord, 'insurerName' | 'planName' | 'networkName' | 'source' | 'verifiedAt' | 'validFrom' | 'validUntil' | 'benefits' | 'approvals' | 'claimRefs'> & { verificationReset: boolean };

const norm = (v?: string | null) => (v ?? '').trim().toLowerCase();
const sameDay = (a?: Date | null, b?: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const mergeApprovals = (old: ApprovalRef[], add: ApprovalRef[]) => { const m = new Map(old.map((a) => [a.ref, a])); for (const a of add) m.set(a.ref, a); return [...m.values()]; };
const mergeRefs = (old: string[], add: string[]) => [...new Set([...old, ...add])];

/**
 * A provider records what it saw (front desk, claim). The row becomes PROVIDER_RECORDED, never VERIFIED. A VERIFIED row whose insurer, plan, network, dates or benefits
 * the provider changes is no longer what the insurer confirmed: it drops back to PROVIDER_RECORDED and verifiedAt is cleared (verificationReset). Approvals and claim
 * references only add (an approval of the same ref is replaced by the newer record); they never change the source.
 */
export function mergeProviderRecord(existing: CoverageRecord | null, input: ProviderRecordInput): WriteResult {
  const next = {
    insurerName: input.insurerName.trim(), planName: input.planName ?? existing?.planName ?? null, networkName: input.networkName ?? existing?.networkName ?? null,
    validFrom: input.validFrom !== undefined ? input.validFrom : existing?.validFrom ?? null, validUntil: input.validUntil !== undefined ? input.validUntil : existing?.validUntil ?? null,
    benefits: input.benefits ?? existing?.benefits ?? [],
  };
  const approvals = mergeApprovals(existing?.approvals ?? [], input.approvals ?? []); const claimRefs = mergeRefs(existing?.claimRefs ?? [], input.claimRefs ?? []);
  const changed = !existing || norm(existing.insurerName) !== norm(next.insurerName) || norm(existing.planName) !== norm(next.planName) || norm(existing.networkName) !== norm(next.networkName)
    || !sameDay(existing.validFrom, next.validFrom) || !sameDay(existing.validUntil, next.validUntil) || JSON.stringify(existing.benefits) !== JSON.stringify(next.benefits);
  const keepVerified = existing?.source === 'VERIFIED' && !changed;
  return { ...next, approvals, claimRefs, source: keepVerified ? 'VERIFIED' : 'PROVIDER_RECORDED', verifiedAt: keepVerified ? existing!.verifiedAt : null, verificationReset: existing?.source === 'VERIFIED' && changed };
}

/** An insurer's answer, as an adapter delivers it. */
export type InsurerVerification = { insurerRef: string; verifiedAt: Date; insurerName: string; decision: 'ACTIVE' | 'INACTIVE'; planName?: string | null; networkName?: string | null; validFrom?: Date | null; validUntil?: Date | null; benefits?: BenefitRule[] };

/**
 * The only way a row becomes VERIFIED: an insurer's answer for the same insurer, not in the future, with a reference. ACTIVE replaces the stated terms with the insurer's.
 * INACTIVE keeps the row but ends it the day before the answer, so it reads EXPIRED (a terminated policy is never treated as live).
 */
export function applyVerification(existing: CoverageRecord, v: InsurerVerification, now: Date): { ok: true; result: WriteResult } | { ok: false; code: string } {
  if (!v.insurerRef?.trim()) return { ok: false, code: 'INSURER_REF_REQUIRED' };
  if (norm(v.insurerName) !== norm(existing.insurerName)) return { ok: false, code: 'INSURER_MISMATCH' };
  if (v.verifiedAt.getTime() > now.getTime()) return { ok: false, code: 'VERIFIED_IN_FUTURE' };
  const base = { insurerName: existing.insurerName, approvals: existing.approvals, claimRefs: existing.claimRefs, source: 'VERIFIED' as const, verifiedAt: v.verifiedAt, verificationReset: false };
  if (v.decision === 'INACTIVE') {
    const dayBefore = new Date(Date.UTC(v.verifiedAt.getUTCFullYear(), v.verifiedAt.getUTCMonth(), v.verifiedAt.getUTCDate() - 1));
    return { ok: true, result: { ...base, planName: existing.planName, networkName: existing.networkName, validFrom: existing.validFrom, validUntil: existing.validUntil && existing.validUntil < dayBefore ? existing.validUntil : dayBefore, benefits: existing.benefits } };
  }
  return { ok: true, result: { ...base, planName: v.planName ?? existing.planName, networkName: v.networkName ?? existing.networkName, validFrom: v.validFrom ?? existing.validFrom, validUntil: v.validUntil ?? existing.validUntil, benefits: v.benefits ?? existing.benefits } };
}
