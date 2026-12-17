/**
 * Cross-provider service requests (PASSPORT_SCALE_01 s13). Pure state machine, minimum-necessary payloads per request kind, recipient checks and patient-led comparison.
 * The patient chooses; nothing here ranks by commission or sponsorship.
 */
export const REQUEST_KINDS = ['LAB', 'IMAGING', 'NURSING', 'SPECIALIST_FOLLOW_UP', 'DENTAL', 'PRESCRIPTION'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const REQUEST_STATES = ['ISSUED', 'OFFERED', 'ACCEPTED', 'REJECTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED', 'RELEASED', 'ACKNOWLEDGED', 'EXPIRED', 'CANCELED'] as const;
export type RequestState = (typeof REQUEST_STATES)[number];
export const TERMINAL: RequestState[] = ['ACKNOWLEDGED', 'EXPIRED', 'CANCELED'];

const EDGES: Record<RequestState, RequestState[]> = {
  ISSUED: ['OFFERED', 'EXPIRED', 'CANCELED'],
  OFFERED: ['ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELED'],
  /** A rejection reroutes: the patient (or the issuer on the patient's behalf) offers it to another provider. */
  REJECTED: ['OFFERED', 'EXPIRED', 'CANCELED'],
  ACCEPTED: ['SCHEDULED', 'REJECTED', 'CANCELED', 'EXPIRED'],
  SCHEDULED: ['IN_PROGRESS', 'REJECTED', 'CANCELED', 'EXPIRED'],
  IN_PROGRESS: ['FULFILLED', 'CANCELED'],
  FULFILLED: ['RELEASED'], RELEASED: ['ACKNOWLEDGED'], ACKNOWLEDGED: [], EXPIRED: [], CANCELED: [],
};
export const canMoveRequest = (a: RequestState, b: RequestState) => EDGES[a]?.includes(b) ?? false;
/** States in which the CURRENT recipient may read the minimum payload. */
export const RECIPIENT_VISIBLE: RequestState[] = ['OFFERED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED', 'RELEASED'];

/** Minimum necessary: the fields a recipient of each kind may ever receive. Anything else in the stored payload is dropped at the handoff. */
export const MINIMUM_FIELDS: Record<RequestKind, readonly string[]> = {
  LAB: ['tests', 'clinicalQuestion', 'fasting', 'patientName', 'patientDob', 'sex'],
  IMAGING: ['studies', 'clinicalQuestion', 'priorStudyRef', 'patientName', 'patientDob', 'sex', 'pregnancyPossible'],
  NURSING: ['procedure', 'visitWindow', 'patientName', 'district', 'mobilityNote'],
  SPECIALIST_FOLLOW_UP: ['reason', 'summaryNote', 'patientName', 'patientDob'],
  DENTAL: ['procedure', 'toothRef', 'patientName', 'patientDob'],
  PRESCRIPTION: ['prescriptionRef', 'patientName', 'patientDob'],
};
export const minimumPayload = (kind: RequestKind, payload: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(payload).filter(([k]) => MINIMUM_FIELDS[kind].includes(k)));
/** Keys a request payload may never carry whatever the kind (unrelated records, identifiers of other care). */
export const FORBIDDEN_PAYLOAD_KEY = /(national|passport|insurance_?member|full_?record|history|diagnos|other_?provider|vault|timeline)/i;
export const payloadViolations = (kind: RequestKind, payload: Record<string, unknown>): string[] =>
  Object.keys(payload).filter((k) => FORBIDDEN_PAYLOAD_KEY.test(k) || !MINIMUM_FIELDS[kind].includes(k));

export type RecipientCheck = { ok: true } | { ok: false; code: 'NOT_CURRENT_RECIPIENT' | 'REQUEST_NOT_VISIBLE' | 'REVOKED' | 'NON_PARTICIPATING' };
/** Whether `orgId` may read this request's payload now. Revocation (CANCELED) and any non-recipient fail identically from the caller's side. */
export function recipientMayRead(o: { state: RequestState; currentRecipientOrgId: string | null; orgId: string }): RecipientCheck {
  if (o.state === 'CANCELED') return { ok: false, code: 'REVOKED' };
  if (!o.currentRecipientOrgId || o.currentRecipientOrgId !== o.orgId) return { ok: false, code: 'NOT_CURRENT_RECIPIENT' };
  return RECIPIENT_VISIBLE.includes(o.state) ? { ok: true } : { ok: false, code: 'REQUEST_NOT_VISIBLE' };
}

/** Who may drive which transition. The patient: offer, cancel, acknowledge. The recipient: accept, reject, schedule, start, fulfil, release. Time: expire. */
export type Actor = 'PATIENT' | 'RECIPIENT' | 'SYSTEM';
export const ACTOR_MAY: Record<Actor, RequestState[]> = {
  PATIENT: ['OFFERED', 'CANCELED', 'ACKNOWLEDGED'],
  RECIPIENT: ['ACCEPTED', 'REJECTED', 'SCHEDULED', 'IN_PROGRESS', 'FULFILLED', 'RELEASED'],
  SYSTEM: ['EXPIRED'],
};
export type MoveResult = { ok: true } | { ok: false; code: 'ILLEGAL_TRANSITION' | 'ACTOR_NOT_ALLOWED' | 'DUPLICATE_FULFILLMENT' | 'ALREADY_TERMINAL' };
export function planMove(o: { from: RequestState; to: RequestState; actor: Actor }): MoveResult {
  if (o.from === o.to && (o.to === 'FULFILLED' || o.to === 'RELEASED')) return { ok: false, code: 'DUPLICATE_FULFILLMENT' };
  if (TERMINAL.includes(o.from)) return { ok: false, code: 'ALREADY_TERMINAL' };
  if (!ACTOR_MAY[o.actor].includes(o.to)) return { ok: false, code: 'ACTOR_NOT_ALLOWED' };
  return canMoveRequest(o.from, o.to) ? { ok: true } : { ok: false, code: 'ILLEGAL_TRANSITION' };
}
export const requestExpired = (expiresAt: Date | null, state: RequestState, now: Date) => !!expiresAt && !TERMINAL.includes(state) && !['FULFILLED', 'RELEASED'].includes(state) && expiresAt <= now;

/** Opaque references only; a request correlates a payment or a plan by id and never carries unrelated records. */
export const FINANCIAL_REF = /^[A-Za-z0-9_-]{6,64}$/;

// ── patient-led comparison ──
export type Candidate = { orgId: string; name: string; priceMinor: number | null; distanceKm: number | null; earliestAt: Date | null; acceptsInsurance: string[]; homeAvailable: boolean; participating: boolean; sponsored?: boolean };
export type SortKey = 'price' | 'proximity' | 'time';
/**
 * Comparable offers: only PARTICIPATING providers that fit the filters. Sorted by the patient's chosen key (unknown values last); ties keep input order. Sponsored candidates are
 * never moved ahead and always carry the SPONSORED label.
 */
export function compareCandidates(c: Candidate[], o: { sortBy: SortKey; insurer?: string; homeOnly?: boolean }) {
  const key = (x: Candidate) => (o.sortBy === 'price' ? x.priceMinor : o.sortBy === 'proximity' ? x.distanceKm : x.earliestAt ? x.earliestAt.getTime() : null);
  return c
    .map((x, i) => ({ x, i }))
    .filter(({ x }) => x.participating && (!o.insurer || x.acceptsInsurance.includes(o.insurer)) && (!o.homeOnly || x.homeAvailable))
    .sort((a, b) => { const ka = key(a.x), kb = key(b.x); if (ka === kb) return a.i - b.i; if (ka === null) return 1; if (kb === null) return -1; return ka - kb; })
    .map(({ x }) => ({ ...x, label: x.sponsored ? 'SPONSORED' : null }));
}
