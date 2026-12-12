/**
 * Prescription verification gateway, pure rules (WP4, spec sections 17-18). No I/O.
 *
 * Eight INDEPENDENT verdicts; the overall answer is derived, never stored, and is never GREEN while any verdict is UNKNOWN.
 * One opaque token (kxrx2, from @kiorly/erx-core) is the only thing a QR carries. Two levels: PUBLIC (minimal, no patient, drug, clinic or doctor data)
 * and PROFESSIONAL (authenticated, consent / legal basis, professional authorisation). Nothing here says a prescription is legally valid anywhere.
 */
export const VERDICT_KEYS = ['authenticity', 'cryptographicIntegrity', 'certificateValidityAtSigning', 'timestampEvidence', 'lifecycleStatus', 'dispensingEligibility', 'regulatoryEligibility', 'remainingQuantity'] as const;
export type VerdictKey = (typeof VERDICT_KEYS)[number];
export type Verdict = 'GREEN' | 'AMBER' | 'RED' | 'UNKNOWN';
export type Verdicts = Record<VerdictKey, Verdict>;
export type Overall = Verdict;

/** RED beats UNKNOWN beats AMBER beats GREEN: one unknown fact can never be hidden behind good ones. */
export function overallOf(v: Verdicts): Overall {
  const all = VERDICT_KEYS.map((k) => v[k]);
  if (all.includes('RED')) return 'RED';
  if (all.includes('UNKNOWN')) return 'UNKNOWN';
  if (all.includes('AMBER')) return 'AMBER';
  return 'GREEN';
}

export type LifecycleState = 'ACTIVE' | 'REVOKED' | 'CANCELLED' | 'SUPERSEDED' | 'EXPIRED';
export type EvidenceFlag = boolean | null | undefined; // null/undefined = not established

/** What the gateway knows. Everything not established stays undefined and becomes UNKNOWN (never GREEN by default). */
export interface VerifyFacts {
  /** The token MAC verified, the record exists and the audience matches. */
  authentic: boolean;
  lifecycle: LifecycleState;
  /** Trust evidence stored with the prescription (RxV2TrustEnvelope or provider evidence). Absent today for server-side L2 signatures. */
  integrityVerified?: EvidenceFlag;
  certificateValidAtSigning?: EvidenceFlag;
  /** true = a trusted timestamp is present and verified; false = checked and absent/invalid. */
  timestampVerified?: EvidenceFlag;
  /** From the entitlement ledger (WP5). Undefined while the ledger is not connected. */
  entitlement?: { state: 'AVAILABLE' | 'RESERVED' | 'EXHAUSTED' | 'BLOCKED'; remainingQuantity: number | null } | null;
  /** decidePolicy result for action "dispense" (WP7); undefined = no policy answer (fail closed). */
  policy?: { allowed: boolean; code: string } | null;
}

const fromFlag = (f: EvidenceFlag): Verdict => (f === true ? 'GREEN' : f === false ? 'RED' : 'UNKNOWN');

export function computeVerdicts(f: VerifyFacts): Verdicts {
  const active = f.lifecycle === 'ACTIVE';
  const policy: Verdict = !f.policy ? 'UNKNOWN' : f.policy.allowed ? 'GREEN' : 'RED'; // unknown policy => deny (scenario 35): never GREEN
  const ent = f.entitlement;
  return {
    authenticity: f.authentic ? 'GREEN' : 'RED',
    cryptographicIntegrity: fromFlag(f.integrityVerified),
    certificateValidityAtSigning: fromFlag(f.certificateValidAtSigning),
    timestampEvidence: f.timestampVerified === true ? 'GREEN' : f.timestampVerified === false ? 'AMBER' : 'UNKNOWN',
    lifecycleStatus: active ? 'GREEN' : 'RED', // revoked, cancelled, superseded and expired are all RED for dispensing; the reason class is a separate field
    dispensingEligibility: !active ? 'RED' : !ent ? 'UNKNOWN' : ent.state === 'AVAILABLE' ? 'GREEN' : ent.state === 'RESERVED' ? 'AMBER' : 'RED',
    regulatoryEligibility: policy,
    remainingQuantity: !ent || ent.remainingQuantity === null ? 'UNKNOWN' : ent.remainingQuantity > 0 ? 'GREEN' : 'RED',
  };
}

export interface PublicResult { level: 'PUBLIC'; overall: Overall; verdicts: Verdicts; lifecycle: LifecycleState; /** closed notice code, never free text */ notice: string }
export interface ProfessionalResult extends Omit<PublicResult, 'level'> { level: 'PROFESSIONAL'; clinicId: string | null; signedAt: string | null; validUntil: string | null; remainingQuantity: number | null; policyCode: string | null }

export const publicResult = (f: VerifyFacts): PublicResult => {
  const verdicts = computeVerdicts(f);
  const overall = overallOf(verdicts);
  return { level: 'PUBLIC', overall, verdicts, lifecycle: f.lifecycle, notice: overall === 'GREEN' ? 'NO_DISPENSING_DECISION_HERE' : 'DO_NOT_DISPENSE_ON_THIS_SCREEN' };
};

/** Uniform answer for every token that is not validly signed (malformed, forged, unknown record, wrong pharmacy): identical body and status, so nothing can be enumerated. */
export const NOT_FOUND_BODY = Object.freeze({ level: 'PUBLIC' as const, found: false as const, code: 'NOT_FOUND' as const });

export const PROFESSIONAL_ROLES = ['pharmacist', 'pharmacy_staff', 'physician', 'doctor', 'ops_admin', 'super_admin'] as const;
export const isProfessional = (roles: readonly string[]): boolean => roles.some((r) => (PROFESSIONAL_ROLES as readonly string[]).includes(r));

export type ProfessionalGate = { ok: true } | { ok: false; code: 'PROFESSIONAL_ROLE_REQUIRED' | 'CONSENT_REQUIRED' };
/** Professional level needs a professional role AND a legal basis: the patient's PRESCRIPTIONS share consent. No consent row = no consent. */
export function professionalGate(roles: readonly string[], consentGranted: boolean): ProfessionalGate {
  if (!isProfessional(roles)) return { ok: false, code: 'PROFESSIONAL_ROLE_REQUIRED' };
  if (!consentGranted) return { ok: false, code: 'CONSENT_REQUIRED' };
  return { ok: true };
}

export const professionalResult = (f: VerifyFacts, d: { clinicId: string | null; signedAt: Date | null; validUntilMs: number | null }): ProfessionalResult => {
  const p = publicResult(f);
  return { ...p, level: 'PROFESSIONAL', clinicId: d.clinicId, signedAt: d.signedAt?.toISOString() ?? null, validUntil: d.validUntilMs === null ? null : new Date(d.validUntilMs).toISOString(), remainingQuantity: f.entitlement?.remainingQuantity ?? null, policyCode: f.policy?.code ?? null };
};

/** Headers for every verification answer (spec 17): not indexed, no referrer leak of the token URL, never cached, no sniffing, no framing. */
export const VERIFY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store, max-age=0',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
});

/** Lifecycle state from the stored record: revocation and expiry awareness (scenarios 13, 14). Expired wins only when nothing stronger applies. */
export function lifecycleOf(r: { status: string; rxState: string | null }, expired: boolean): LifecycleState {
  if (r.status !== 'ACTIVE') return 'REVOKED';
  if (r.rxState === 'CANCELLED') return 'CANCELLED';
  if (r.rxState === 'SUPERSEDED') return 'SUPERSEDED';
  if (r.rxState) return 'REVOKED'; // any state this gateway does not know is not ACTIVE (fail closed)
  return expired ? 'EXPIRED' : 'ACTIVE';
}
