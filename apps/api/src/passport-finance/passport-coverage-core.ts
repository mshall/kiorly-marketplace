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
