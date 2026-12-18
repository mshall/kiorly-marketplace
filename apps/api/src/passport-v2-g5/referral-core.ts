/**
 * PASSPORT_V2 section 13 (g5): closed-loop referrals. PURE rules. EXTENDS ps-05 `service-request-core` (same request kinds, minimum-necessary payloads, same patient-led comparison);
 * it does not replace it. The parent machine has 11 states; the V2 loop has 16, and `PARENT_STATE_MAP` records how every parent state maps so a parent request can be read as a referral.
 *
 * Separation that matters clinically: DELIVERED is a TRANSPORT receipt (the result reached the referrer's inbox; machine evidence, no clinical meaning);
 * ACKNOWLEDGED is PROFESSIONAL (a named accountable clinician at the referring organisation has read it). One never implies the other.
 */
import { MINIMUM_FIELDS, type RequestKind } from '../passport-care/passport-care-public';

export const REFERRAL_STATES = ['CREATED', 'ISSUED', 'SHARED', 'VIEWED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'RESULT_AVAILABLE', 'DELIVERED', 'ACKNOWLEDGED', 'CLOSED', 'EXPIRED', 'CANCELED', 'REJECTED', 'REASSIGNED'] as const;
export type ReferralState = (typeof REFERRAL_STATES)[number];
export const TERMINAL_STATES: readonly ReferralState[] = ['CLOSED', 'EXPIRED', 'CANCELED'];
export const isTerminalState = (s: ReferralState): boolean => TERMINAL_STATES.includes(s);

/** Parent (ps-05) state to V2 state. Unmapped parent states are a defect, so a test iterates REQUEST_STATES against this table. */
export const PARENT_STATE_MAP: Record<string, ReferralState> = {
  ISSUED: 'ISSUED', OFFERED: 'SHARED', ACCEPTED: 'ACCEPTED', REJECTED: 'REJECTED', SCHEDULED: 'SCHEDULED', IN_PROGRESS: 'IN_PROGRESS',
  FULFILLED: 'COMPLETED', RELEASED: 'RESULT_AVAILABLE', ACKNOWLEDGED: 'ACKNOWLEDGED', EXPIRED: 'EXPIRED', CANCELED: 'CANCELED',
};

/**
 * Actors. ISSUER_CLINICIAN = a professional at the referring organisation (the only actor that can acknowledge). ISSUER_STAFF = administrative staff of the referrer.
 * TRANSPORT = the messaging layer reporting a delivery receipt. SYSTEM = timers.
 */
export const ACTORS = ['PATIENT', 'ISSUER_CLINICIAN', 'ISSUER_STAFF', 'RECIPIENT', 'TRANSPORT', 'SYSTEM'] as const;
export type ReferralActor = (typeof ACTORS)[number];

export type Guard =
  | 'NONE' | 'PATIENT_CONSENT_ACTIVE' | 'RECIPIENT_NOT_TRIED_BEFORE' | 'SELECTION_RECORDED' | 'NOT_STARTED' | 'RESULT_REVISION_NEW' | 'PROFESSIONAL_ACK' | 'FOLLOW_UP_DECISION' | 'DELIVERY_EVIDENCE';
export interface Edge { to: ReferralState; actors: ReferralActor[]; guard: Guard }

const E = (to: ReferralState, actors: ReferralActor[], guard: Guard = 'NONE'): Edge => ({ to, actors, guard });
const ISSUER: ReferralActor[] = ['ISSUER_CLINICIAN', 'ISSUER_STAFF'];
/** THE transition table for referrals. Every legal edge, its permitted actors and its guard. Anything not listed is illegal. */
export const TABLE: Record<ReferralState, Edge[]> = {
  CREATED: [E('ISSUED', ['ISSUER_CLINICIAN']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  ISSUED: [E('SHARED', ['PATIENT', ...ISSUER], 'SELECTION_RECORDED'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  SHARED: [E('VIEWED', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('REASSIGNED', ['PATIENT', ...ISSUER], 'RECIPIENT_NOT_TRIED_BEFORE'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT']), E('REJECTED', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE')],
  VIEWED: [E('ACCEPTED', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('REJECTED', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('REASSIGNED', ['PATIENT', ...ISSUER], 'RECIPIENT_NOT_TRIED_BEFORE'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  ACCEPTED: [E('SCHEDULED', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('REJECTED', ['RECIPIENT']), E('REASSIGNED', ['PATIENT', ...ISSUER], 'NOT_STARTED'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  SCHEDULED: [E('IN_PROGRESS', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('REJECTED', ['RECIPIENT']), E('REASSIGNED', ['PATIENT', ...ISSUER], 'NOT_STARTED'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  IN_PROGRESS: [E('COMPLETED', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('CANCELED', [...ISSUER, 'PATIENT'])],
  COMPLETED: [E('RESULT_AVAILABLE', ['RECIPIENT'], 'PATIENT_CONSENT_ACTIVE'), E('CLOSED', ISSUER, 'FOLLOW_UP_DECISION')],
  RESULT_AVAILABLE: [E('DELIVERED', ['TRANSPORT', 'PATIENT'], 'DELIVERY_EVIDENCE'), E('CLOSED', ISSUER, 'FOLLOW_UP_DECISION')],
  DELIVERED: [E('ACKNOWLEDGED', ['ISSUER_CLINICIAN'], 'PROFESSIONAL_ACK'), E('RESULT_AVAILABLE', ['RECIPIENT'], 'RESULT_REVISION_NEW')],
  ACKNOWLEDGED: [E('CLOSED', ISSUER, 'FOLLOW_UP_DECISION'), E('RESULT_AVAILABLE', ['RECIPIENT'], 'RESULT_REVISION_NEW')],
  REJECTED: [E('REASSIGNED', ['PATIENT', ...ISSUER], 'RECIPIENT_NOT_TRIED_BEFORE'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  REASSIGNED: [E('SHARED', ['PATIENT', ...ISSUER], 'SELECTION_RECORDED'), E('EXPIRED', ['SYSTEM']), E('CANCELED', [...ISSUER, 'PATIENT'])],
  CLOSED: [], EXPIRED: [], CANCELED: [],
};

export const ownerOfState = (s: ReferralState): 'ISSUER_ORG' | 'RECIPIENT_ORG' | 'PATIENT' | 'NONE' => {
  switch (s) {
    case 'CREATED': case 'ISSUED': case 'REJECTED': case 'REASSIGNED': case 'DELIVERED': case 'ACKNOWLEDGED': return 'ISSUER_ORG';
    case 'SHARED': return 'PATIENT'; // the patient (or the issuer on the patient's behalf) is choosing; nobody downstream owns it yet
    case 'VIEWED': case 'ACCEPTED': case 'SCHEDULED': case 'IN_PROGRESS': case 'COMPLETED': case 'RESULT_AVAILABLE': return 'RECIPIENT_ORG';
    default: return 'NONE';
  }
};

/** Timeouts per state (hours). When one elapses the escalation names the accountable owner; EXPIRED applies only to the states that can still be waited out. */
export const TIMEOUT_HOURS: Partial<Record<ReferralState, { hours: number; action: 'EXPIRE' | 'ESCALATE' }>> = {
  ISSUED: { hours: 24 * 14, action: 'EXPIRE' }, SHARED: { hours: 24 * 7, action: 'EXPIRE' }, VIEWED: { hours: 24 * 7, action: 'EXPIRE' },
  ACCEPTED: { hours: 24 * 14, action: 'EXPIRE' }, SCHEDULED: { hours: 24 * 60, action: 'EXPIRE' }, REJECTED: { hours: 24 * 3, action: 'ESCALATE' },
  REASSIGNED: { hours: 24 * 14, action: 'EXPIRE' },
  RESULT_AVAILABLE: { hours: 48, action: 'ESCALATE' }, DELIVERED: { hours: 72, action: 'ESCALATE' }, COMPLETED: { hours: 24, action: 'ESCALATE' },
};
export interface Overdue { overdue: boolean; action: 'EXPIRE' | 'ESCALATE' | 'NONE'; owner: ReturnType<typeof ownerOfState>; recovery: string | null }
export function overdue(state: ReferralState, enteredAt: Date, now: Date): Overdue {
  const t = TIMEOUT_HOURS[state];
  if (!t || now.getTime() - enteredAt.getTime() < t.hours * 3_600_000) return { overdue: false, action: 'NONE', owner: ownerOfState(state), recovery: null };
  const recovery: Partial<Record<ReferralState, string>> = {
    RESULT_AVAILABLE: 'RETRY_DELIVERY_THEN_PHONE_REFERRER', DELIVERED: 'ISSUER_CLINICIAN_MUST_ACKNOWLEDGE_OR_REASSIGN_REVIEW', REJECTED: 'OFFER_ANOTHER_PROVIDER_TO_PATIENT', COMPLETED: 'RECIPIENT_MUST_RELEASE_RESULT',
  };
  return { overdue: true, action: t.action, owner: ownerOfState(state), recovery: recovery[state] ?? null };
}

export interface ReferralFacts {
  state: ReferralState;
  /** The patient's consent for THIS referral and THIS recipient is currently active. */
  consentActive: boolean;
  /** Every recipient org that has already held this referral (REJECTED, REASSIGNED or current). */
  priorRecipients: string[];
  /** The recipient proposed by a SHARED / REASSIGNED move. */
  proposedRecipient?: string | null;
  selection?: { selectedBy: 'PATIENT' | 'ISSUER_ON_PATIENT_BEHALF'; patientConfirmed: boolean; financialInterest: boolean; disclosed: boolean } | null;
  /** True once the recipient started work (IN_PROGRESS reached at any time). */
  started: boolean;
  /** Highest result revision the issuer has been told about, and the revision being published now. */
  deliveredRevision: number; newRevision?: number;
  /** DELIVERED evidence: a transport receipt id, or a patient confirmation for a patient-carried route. */
  deliveryEvidence?: { kind: 'TRANSPORT_RECEIPT'; id: string } | { kind: 'PATIENT_CONFIRMATION' } | null;
  route: 'PARTICIPATING' | 'PATIENT_CARRIED';
  followUpDecision?: 'NONE_NEEDED' | 'PLANNED' | null;
  /** The acknowledging clinician is named and holds a professional role at the issuing organisation. */
  ackBy?: { clinicianId: string; organisationId: string } | null;
  issuerOrgId: string;
}
export type MoveRefusal =
  | 'ILLEGAL_TRANSITION' | 'ACTOR_NOT_ALLOWED' | 'ALREADY_TERMINAL' | 'CONSENT_WITHDRAWN' | 'RECIPIENT_ALREADY_TRIED' | 'SELECTION_NOT_PATIENT_LED' | 'STEERING_NOT_DISCLOSED' | 'WORK_ALREADY_STARTED'
  | 'REVISION_NOT_NEWER' | 'DELIVERY_EVIDENCE_REQUIRED' | 'ACK_REQUIRES_PROFESSIONAL' | 'ACK_REQUIRES_DELIVERY' | 'FOLLOW_UP_DECISION_REQUIRED' | 'RECIPIENT_REQUIRED';
export type MoveResult = { ok: true; edge: Edge; effects: string[] } | { ok: false; code: MoveRefusal };

export function planReferralMove(f: ReferralFacts, to: ReferralState, actor: ReferralActor): MoveResult {
  if (isTerminalState(f.state)) return { ok: false, code: 'ALREADY_TERMINAL' };
  const edge = TABLE[f.state].find((e) => e.to === to);
  if (!edge) return { ok: false, code: 'ILLEGAL_TRANSITION' };
  if (!edge.actors.includes(actor)) return { ok: false, code: to === 'ACKNOWLEDGED' ? 'ACK_REQUIRES_PROFESSIONAL' : 'ACTOR_NOT_ALLOWED' };
  const effects: string[] = [];
  switch (edge.guard) {
    case 'PATIENT_CONSENT_ACTIVE': if (!f.consentActive) return { ok: false, code: 'CONSENT_WITHDRAWN' }; break;
    case 'RECIPIENT_NOT_TRIED_BEFORE': break; // checked when the new recipient is named (SHARED after REASSIGNED); reassigning itself needs no new name yet
    case 'SELECTION_RECORDED': {
      if (!f.proposedRecipient) return { ok: false, code: 'RECIPIENT_REQUIRED' };
      if (f.priorRecipients.includes(f.proposedRecipient) && f.state === 'REASSIGNED') return { ok: false, code: 'RECIPIENT_ALREADY_TRIED' };
      if (!f.consentActive) return { ok: false, code: 'CONSENT_WITHDRAWN' };
      const s = f.selection;
      if (!s || !s.patientConfirmed) return { ok: false, code: 'SELECTION_NOT_PATIENT_LED' };
      if (s.selectedBy === 'ISSUER_ON_PATIENT_BEHALF' && actor === 'PATIENT') return { ok: false, code: 'SELECTION_NOT_PATIENT_LED' };
      if (s.financialInterest && !s.disclosed) return { ok: false, code: 'STEERING_NOT_DISCLOSED' };
      effects.push('SELECTION_RECORDED_WITH_DISCLOSURE');
      break;
    }
    case 'NOT_STARTED': if (f.started) return { ok: false, code: 'WORK_ALREADY_STARTED' }; effects.push('VOID_PREVIOUS_RECIPIENT_BILLING_CLAIM'); break;
    case 'RESULT_REVISION_NEW': if (!(f.newRevision !== undefined && f.newRevision > f.deliveredRevision)) return { ok: false, code: 'REVISION_NOT_NEWER' }; effects.push('CORRECTION_NOTICE', 'RESET_DELIVERY_AND_ACKNOWLEDGEMENT', 'NO_NEW_BILLABLE'); break;
    case 'DELIVERY_EVIDENCE': {
      const ev = f.deliveryEvidence;
      if (!ev) return { ok: false, code: 'DELIVERY_EVIDENCE_REQUIRED' };
      if (ev.kind === 'PATIENT_CONFIRMATION' && f.route !== 'PATIENT_CARRIED') return { ok: false, code: 'DELIVERY_EVIDENCE_REQUIRED' };
      if (actor === 'PATIENT' && ev.kind !== 'PATIENT_CONFIRMATION') return { ok: false, code: 'ACTOR_NOT_ALLOWED' };
      break;
    }
    case 'PROFESSIONAL_ACK': {
      if (!f.ackBy || f.ackBy.organisationId !== f.issuerOrgId) return { ok: false, code: 'ACK_REQUIRES_PROFESSIONAL' };
      if (f.state !== 'DELIVERED') return { ok: false, code: 'ACK_REQUIRES_DELIVERY' };
      break;
    }
    case 'FOLLOW_UP_DECISION': if (!f.followUpDecision) return { ok: false, code: 'FOLLOW_UP_DECISION_REQUIRED' }; break;
    default: break;
  }
  return { ok: true, edge, effects };
}

// ── callbacks: duplicates and out-of-order ──
export interface Callback { id: string; kind: 'DELIVERY_RECEIPT' | 'RECIPIENT_STATUS'; to: ReferralState; revision?: number; sentAt: Date }
export type CallbackDecision = { action: 'APPLY' } | { action: 'IGNORE'; reason: 'DUPLICATE_CALLBACK' | 'STALE_REVISION' | 'ALREADY_PAST_STATE' | 'TERMINAL' };
const ORDER: ReferralState[] = ['CREATED', 'ISSUED', 'SHARED', 'VIEWED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'RESULT_AVAILABLE', 'DELIVERED', 'ACKNOWLEDGED', 'CLOSED'];
/** A duplicate callback id is a no-op; a delivery receipt for a superseded result revision never marks the newer revision delivered; a receipt for a state already passed is ignored. */
export function decideCallback(o: { state: ReferralState; appliedIds: string[]; currentRevision: number; cb: Callback }): CallbackDecision {
  if (o.appliedIds.includes(o.cb.id)) return { action: 'IGNORE', reason: 'DUPLICATE_CALLBACK' };
  if (isTerminalState(o.state)) return { action: 'IGNORE', reason: 'TERMINAL' };
  if (o.cb.kind === 'DELIVERY_RECEIPT' && o.cb.revision !== undefined && o.cb.revision < o.currentRevision) return { action: 'IGNORE', reason: 'STALE_REVISION' };
  const a = ORDER.indexOf(o.state), b = ORDER.indexOf(o.cb.to);
  if (a >= 0 && b >= 0 && b <= a) return { action: 'IGNORE', reason: 'ALREADY_PAST_STATE' };
  return { action: 'APPLY' };
}

// ── consent withdrawal ──
export interface WithdrawalPlan { nextState: ReferralState; closeReason: 'CONSENT_WITHDRAWN' | null; recipientAccess: false; stopQueuedDelivery: true; claimsRecall: false; keepIssuerRecord: boolean; notes: string[] }
/**
 * The patient withdraws consent for this referral. Before the work is done: CANCELED. After a result exists: the referral is CLOSED with a reason, recipient access ends at once, queued
 * deliveries stop, and the plan never claims to recall what was already delivered or downloaded (the issuer's own clinical record is governed by its own retention duty).
 */
export function planWithdrawal(state: ReferralState): WithdrawalPlan {
  const base = { recipientAccess: false as const, stopQueuedDelivery: true as const, claimsRecall: false as const };
  if (isTerminalState(state)) return { ...base, nextState: state, closeReason: null, keepIssuerRecord: true, notes: ['ALREADY_TERMINAL'] };
  if (['CREATED', 'ISSUED', 'SHARED', 'VIEWED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'REJECTED', 'REASSIGNED'].includes(state))
    return { ...base, nextState: 'CANCELED', closeReason: null, keepIssuerRecord: true, notes: ['NO_RESULT_EXISTS', 'RECIPIENT_PAYLOAD_NO_LONGER_READABLE'] };
  return { ...base, nextState: 'CLOSED', closeReason: 'CONSENT_WITHDRAWN', keepIssuerRecord: true, notes: ['EXISTING_COPIES_NOT_RECALLED', 'FUTURE_RETRIEVAL_STOPPED', 'NO_FURTHER_CORRECTION_DELIVERY'] };
}
/** May this organisation read the referral payload or result now? Consent withdrawal and revocation fail identically from the caller's side. */
export function recipientMayRead(o: { state: ReferralState; consentActive: boolean; currentRecipientOrgId: string | null; orgId: string; withdrawn: boolean }): boolean {
  if (o.withdrawn || !o.consentActive) return false;
  if (!o.currentRecipientOrgId || o.currentRecipientOrgId !== o.orgId) return false;
  return !['CREATED', 'ISSUED', 'EXPIRED', 'CANCELED', 'CLOSED', 'REJECTED', 'REASSIGNED'].includes(o.state);
}

// ── duplicate orders and double billing ──
/** One active referral per (patient, issuer, kind, clinical order reference): a retry of the same order returns the original. */
export const orderKey = (patientSub: string, issuerOrgId: string, kind: RequestKind, orderRef: string): string => `${patientSub}|${issuerOrgId}|${kind}|${orderRef.trim().toLowerCase()}`;
export type BillingDecision = { ok: true; billingKey: string } | { ok: false; code: 'DUPLICATE_BILLING_BLOCKED' | 'BILLING_NOT_ALLOWED_IN_STATE' };
/** At most ONE billable per referral, whatever happens (reassignment voids the earlier recipient's claim first; a correction never creates a new billable). */
export function planBilling(o: { referralId: string; state: ReferralState; existingBillables: { key: string; voided: boolean }[] }): BillingDecision {
  if (!['COMPLETED', 'RESULT_AVAILABLE', 'DELIVERED', 'ACKNOWLEDGED', 'CLOSED'].includes(o.state)) return { ok: false, code: 'BILLING_NOT_ALLOWED_IN_STATE' };
  if (o.existingBillables.some((b) => !b.voided)) return { ok: false, code: 'DUPLICATE_BILLING_BLOCKED' };
  return { ok: true, billingKey: `ref:${o.referralId}:billable` };
}

/** Payload for the recipient: only the allow-listed minimum of the kind, never the issuer's other records. */
export const referralPayload = (kind: RequestKind, payload: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(payload).filter(([k]) => MINIMUM_FIELDS[kind].includes(k)));
