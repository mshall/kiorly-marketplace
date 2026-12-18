/**
 * PASSPORT V2 s23 (g7): Passport operations console queues. PURE.
 *
 * A case carries a SAFE SUMMARY only: coded reason, pseudonymous subject reference, branch/organization/market, priority, SLA, opaque evidence references and a coded next step.
 * It never carries clinical content, contact details or free text beyond a short sanitized note. Working a case never opens a clinical document; exceptional access is a separate,
 * purpose-bound, expiring, second-person-approved and audited grant that this console can request but does not itself serve.
 */
export const QUEUES = ['CLAIMS', 'DUPLICATES', 'IDENTITY_CONFLICTS', 'RECOVERY', 'CORRECTION', 'WITHDRAWAL', 'EXPORT', 'SUSPECTED_UNAUTHORIZED_ACCESS', 'GUARDIANSHIP', 'SYNC', 'INVITATION_FAILURES', 'MARKET_RELOCATION', 'DOCUMENT_SHARING'] as const;
export type Queue = (typeof QUEUES)[number];
export const SUPER_ROLES = ['super_admin', 'platform_owner', 'marketplace_super_admin', 'business_super_admin'] as const;
/** Narrow queue seats; registered in auth/internal-roles.ts (unscoped, no clinical access). The console itself enforces queue, market, organization and branch. */
export const SEAT_QUEUES: Record<string, readonly Queue[]> = {
  passport_ops_identity: ['CLAIMS', 'DUPLICATES', 'IDENTITY_CONFLICTS', 'RECOVERY', 'GUARDIANSHIP', 'MARKET_RELOCATION'],
  passport_ops_privacy: ['CORRECTION', 'WITHDRAWAL', 'EXPORT', 'SUSPECTED_UNAUTHORIZED_ACCESS', 'DOCUMENT_SHARING'],
  passport_ops_integration: ['SYNC', 'INVITATION_FAILURES'],
  ops_admin: ['CLAIMS', 'DUPLICATES', 'INVITATION_FAILURES', 'SYNC'],
};
export const PASSPORT_OPS_SEATS = Object.keys(SEAT_QUEUES);

export const STATES = ['OPEN', 'CLAIMED', 'PENDING_EVIDENCE', 'ESCALATED', 'RESOLVED', 'REOPENED'] as const;
export type CaseState = (typeof STATES)[number];
export const ACTIONS = ['CLAIM', 'RELEASE', 'REQUEST_EVIDENCE', 'EVIDENCE_RECEIVED', 'ESCALATE', 'RESOLVE', 'APPROVE_RESOLUTION', 'REOPEN'] as const;
export type CaseAction = (typeof ACTIONS)[number];
export const PRIORITIES = ['P1', 'P2', 'P3'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const SLA_HOURS: Record<Priority, number> = { P1: 4, P2: 24, P3: 72 };
export const NEXT_STEPS = ['VERIFY_IDENTITY_AGAIN', 'CONTACT_OWNER_VIA_VERIFIED_CHANNEL', 'REVIEW_EVIDENCE', 'AWAIT_SECOND_REVIEWER', 'RETRY_DELIVERY', 'CONFIRM_WITH_GUARDIAN', 'NO_ACTION_RECORD_ONLY'] as const;
export const REASON_CODES = ['SAME_PHONE', 'SAME_NAME_DOB', 'DISPUTED_MERGE', 'FALSE_LINK_SUSPECTED', 'RECOVERY_FRAUD_CONCERN', 'LOST_DEVICE', 'GUARDIAN_CHANGE', 'WITHDRAWAL_REQUESTED', 'EXPORT_REQUESTED', 'CORRECTION_REQUESTED', 'UNUSUAL_ACCESS', 'DELIVERY_FAILED', 'SYNC_REJECTED', 'RELOCATION_REQUESTED', 'SHARE_FAILED', 'OTHER_CODED'] as const;

/** Fixed reason to queue mapping keeps summaries typed instead of free text. */
export function priorityOf(queue: Queue, reason: string, ageHours = 0): Priority {
  if (queue === 'SUSPECTED_UNAUTHORIZED_ACCESS' || reason === 'RECOVERY_FRAUD_CONCERN' || reason === 'FALSE_LINK_SUSPECTED') return 'P1';
  if (queue === 'WITHDRAWAL' || queue === 'RECOVERY' || queue === 'GUARDIANSHIP' || queue === 'IDENTITY_CONFLICTS') return ageHours > 12 ? 'P1' : 'P2';
  return ageHours > 48 ? 'P2' : 'P3';
}
export const slaDueAt = (openedAt: Date, p: Priority): Date => new Date(openedAt.getTime() + SLA_HOURS[p] * 3_600_000);
export const slaState = (due: Date, now: Date, state: CaseState, p: Priority): 'MET' | 'ON_TRACK' | 'AT_RISK' | 'BREACHED' => {
  if (state === 'RESOLVED') return 'MET';
  const left = due.getTime() - now.getTime();
  return left < 0 ? 'BREACHED' : left < 0.25 * SLA_HOURS[p] * 3_600_000 ? 'AT_RISK' : 'ON_TRACK';
};

export interface Actor { sub: string; roles: readonly string[]; branches?: readonly string[] | null; organizations?: readonly string[] | null; markets?: readonly string[] | null }
export interface CaseScope { queue: Queue; market: string; orgRef: string | null; branchRef: string | null }
export const isSuper = (a: Actor): boolean => a.roles.some((r) => (SUPER_ROLES as readonly string[]).includes(r));
export const queuesFor = (a: Actor): Queue[] => isSuper(a) ? [...QUEUES] : [...new Set(a.roles.flatMap((r) => SEAT_QUEUES[r] ?? []))];
/** A case is visible only inside the actor's queue permission, market, organization and branch. Not visible means "not found" (no existence leak). */
export function canSee(a: Actor, c: CaseScope): boolean {
  if (!queuesFor(a).includes(c.queue)) return false;
  if (isSuper(a)) return true;
  if (a.markets && a.markets.length && !a.markets.map((m) => m.toUpperCase()).includes(c.market.toUpperCase())) return false;
  if (a.organizations && a.organizations.length && c.orgRef && !a.organizations.includes(c.orgRef)) return false;
  if (a.branches && a.branches.length && c.branchRef && !a.branches.includes(c.branchRef)) return false;
  return true;
}

export interface CaseFacts { state: CaseState; ownerSub: string | null; queue: Queue; reason: string; priority: Priority; needsSecondReview: boolean; secondReviewerSub: string | null; resolvedBy: string | null; reopenCount: number }
export type Transition = { ok: true; to: CaseState; owner: string | null; needsSecondReview?: boolean } | { ok: false; code: string; message: string };
const needsFourEyes = (queue: Queue, reason: string): boolean => reason === 'RECOVERY_FRAUD_CONCERN' || reason === 'DISPUTED_MERGE' || reason === 'FALSE_LINK_SUSPECTED' || queue === 'SUSPECTED_UNAUTHORIZED_ACCESS';
export const requiresSecondReview = needsFourEyes;

export function transition(c: CaseFacts, action: CaseAction, actor: string, opts: { escalateToRole?: string; actorRoles?: readonly string[] } = {}): Transition {
  const no = (code: string, message: string): Transition => ({ ok: false, code, message });
  switch (action) {
    case 'CLAIM':
      if (c.state !== 'OPEN' && c.state !== 'REOPENED' && c.state !== 'ESCALATED') return no('NOT_CLAIMABLE', 'Only an open, reopened or escalated case can be claimed');
      return { ok: true, to: 'CLAIMED', owner: actor };
    case 'RELEASE':
      if (c.state !== 'CLAIMED' || c.ownerSub !== actor) return no('NOT_OWNER', 'Only the owner can release a claimed case');
      return { ok: true, to: 'OPEN', owner: null };
    case 'REQUEST_EVIDENCE':
      if (c.state !== 'CLAIMED' || c.ownerSub !== actor) return no('NOT_OWNER', 'Only the owner can request evidence');
      return { ok: true, to: 'PENDING_EVIDENCE', owner: actor };
    case 'EVIDENCE_RECEIVED':
      if (c.state !== 'PENDING_EVIDENCE') return no('INVALID_STATE', 'The case is not waiting for evidence');
      return { ok: true, to: 'CLAIMED', owner: c.ownerSub };
    case 'ESCALATE': {
      if (c.state !== 'CLAIMED' && c.state !== 'PENDING_EVIDENCE') return no('INVALID_STATE', 'Only a case you are working can be escalated');
      if (c.ownerSub !== actor) return no('NOT_OWNER', 'Only the owner can escalate');
      if (!opts.escalateToRole || !(['passport_ops_identity', 'passport_ops_privacy', 'passport_ops_integration', ...SUPER_ROLES] as string[]).includes(opts.escalateToRole)) return no('ESCALATION_TARGET_INVALID', 'Name a valid escalation role');
      return { ok: true, to: 'ESCALATED', owner: null };
    }
    case 'RESOLVE':
      if (c.state !== 'CLAIMED' || c.ownerSub !== actor) return no('NOT_OWNER', 'Claim the case before resolving it');
      if (needsFourEyes(c.queue, c.reason)) return { ok: true, to: c.state, owner: c.ownerSub, needsSecondReview: true }; // stays put until a second person approves
      return { ok: true, to: 'RESOLVED', owner: c.ownerSub };
    case 'APPROVE_RESOLUTION':
      if (!needsFourEyes(c.queue, c.reason)) return no('NOT_REQUIRED', 'This case does not need a second reviewer');
      if (c.state !== 'CLAIMED' || !c.resolvedBy) return no('INVALID_STATE', 'Nothing awaiting approval');
      if (actor === c.ownerSub || actor === c.resolvedBy) return no('SECOND_PERSON_REQUIRED', 'The second reviewer must be a different person');
      return { ok: true, to: 'RESOLVED', owner: c.ownerSub };
    case 'REOPEN':
      if (c.state !== 'RESOLVED') return no('INVALID_STATE', 'Only a resolved case can be reopened');
      if (c.reopenCount >= 5) return no('REOPEN_LIMIT', 'Reopened five times; escalate through the owner of the queue');
      return { ok: true, to: 'REOPENED', owner: null };
  }
}


// ───────────── safe summary ─────────────
const FORBIDDEN_KEY = /(diagnos|result|report|document|note|phone|email|mobile|address|name|dob|birth|nationalid|passport|token|secret|medic|prescri|allerg|body|content|text)/i;
const ALLOWED_SUMMARY_KEYS = ['reasonCode', 'count', 'ageHours', 'channelKind', 'attempts', 'fromMarket', 'toMarket', 'sourceProduct'] as const;
export function sanitizeSummary(input: Record<string, unknown>): { ok: true; value: Record<string, string | number> } | { ok: false; code: string; message: string } {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(input)) {
    if (FORBIDDEN_KEY.test(k) && k !== 'reasonCode') return { ok: false, code: 'SUMMARY_KEY_FORBIDDEN', message: `Key ${k} could carry personal or clinical content` };
    if (!(ALLOWED_SUMMARY_KEYS as readonly string[]).includes(k)) return { ok: false, code: 'SUMMARY_KEY_UNKNOWN', message: `Key ${k} is not an allowed summary field` };
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,40}$/.test(v)) out[k] = v;
    else return { ok: false, code: 'SUMMARY_VALUE_INVALID', message: `Value of ${k} must be a short code or a number` };
  }
  return { ok: true, value: out };
}
export const sanitizeNote = (s: unknown): string => (typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').replace(/\b\d{6,}\b/g, '[number]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').trim().slice(0, 200) : '');
export const EVIDENCE_REF = /^[A-Za-z0-9_-]{8,64}$/;

// ───────────── exceptional access request (never serves content) ─────────────
export const EXCEPTIONAL_PURPOSES = ['SAFETY_INVESTIGATION', 'LEGAL_REQUEST', 'PATIENT_REQUESTED_ASSISTANCE'] as const;
export const MAX_EXCEPTIONAL_MS = 4 * 3_600_000;
export function validateExceptional(b: { purpose: string; ttlMinutes: number; scopeRef: string }, requesterHasFreshStepUp: boolean): { ok: true; ttlMs: number } | { ok: false; code: string; message: string } {
  if (!(EXCEPTIONAL_PURPOSES as readonly string[]).includes(b.purpose)) return { ok: false, code: 'PURPOSE_INVALID', message: 'Pick a listed purpose' };
  if (!requesterHasFreshStepUp) return { ok: false, code: 'STEP_UP_REQUIRED', message: 'Fresh MFA is required for exceptional access' };
  if (!Number.isInteger(b.ttlMinutes) || b.ttlMinutes < 5 || b.ttlMinutes * 60_000 > MAX_EXCEPTIONAL_MS) return { ok: false, code: 'TTL_INVALID', message: 'Expiry must be 5 minutes to 4 hours' };
  if (!EVIDENCE_REF.test(b.scopeRef)) return { ok: false, code: 'SCOPE_INVALID', message: 'Scope must be an opaque reference to one item' };
  return { ok: true, ttlMs: b.ttlMinutes * 60_000 };
}
export function decideExceptional(requester: string, reviewer: string, now: Date, expiresAt: Date, decision: 'APPROVE' | 'REJECT'): { ok: true } | { ok: false; code: string; message: string } {
  if (reviewer === requester) return { ok: false, code: 'SECOND_PERSON_REQUIRED', message: 'A different person must review exceptional access' };
  if (now >= expiresAt) return { ok: false, code: 'EXPIRED', message: 'The request expired before review' };
  return decision === 'APPROVE' || decision === 'REJECT' ? { ok: true } : { ok: false, code: 'DECISION_INVALID', message: 'APPROVE or REJECT' };
}
export const grantActive = (g: { status: string; expiresAt: Date }, now: Date): boolean => g.status === 'APPROVED' && now < g.expiresAt;
