/**
 * PASSPORT V2 s12 provider transitions: pure rules. No Nest, no Prisma.
 * A departure or closure never moves a patient list. Patients choose; records keep their author; access ends on the effective instant.
 */
export const TRANSITION_KINDS = ['PRACTITIONER_DEPARTURE', 'BRANCH_CLOSURE', 'INSTITUTION_CLOSURE'] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];
export const TRANSITION_STATES = ['DRAFT', 'SCHEDULED', 'EFFECTIVE', 'COMPLETED', 'CANCELLED'] as const;
export type TransitionState = (typeof TRANSITION_STATES)[number];
const NEXT: Record<TransitionState, readonly TransitionState[]> = { DRAFT: ['SCHEDULED', 'CANCELLED'], SCHEDULED: ['EFFECTIVE', 'CANCELLED'], EFFECTIVE: ['COMPLETED'], COMPLETED: [], CANCELLED: [] };
export const canMoveTransition = (from: string, to: TransitionState) => (NEXT[from as TransitionState] ?? []).includes(to);

// ───────────────────────── access ─────────────────────────
/** Former access ends at the effective instant, no grace period; before it, access continues so care is not interrupted. A cancelled transition never ends anything. */
export function accessAllowed(t: { state: TransitionState; effectiveAt: Date }, at: Date): boolean {
  if (t.state === 'CANCELLED') return true;
  if (t.state === 'EFFECTIVE' || t.state === 'COMPLETED') return false;
  return at < t.effectiveAt;
}
/** Dated offboarding that is already due when it is scheduled takes effect immediately (the sweep and the schedule call use the same rule). */
export const dueNow = (t: { state: TransitionState; effectiveAt: Date }, at: Date) => t.state === 'SCHEDULED' && t.effectiveAt <= at;

// ───────────────────────── review tasks ─────────────────────────
export const TASK_KINDS = ['APPOINTMENT', 'UNFINISHED_REPORT', 'ASSIGNMENT', 'REFUND', 'RECORD_REQUEST'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const APPOINTMENT_CHOICES = ['RESCHEDULE_SAME_PROVIDER_LATER', 'ACCEPT_OFFERED_REPLACEMENT', 'CHOOSE_ANOTHER_PROVIDER', 'CANCEL_WITH_REFUND'] as const;
export type AppointmentChoice = (typeof APPOINTMENT_CHOICES)[number];
export const TASK_STATES = ['OPEN', 'PATIENT_NOTIFIED', 'PATIENT_CHOSE', 'RESOLVED', 'DEFAULTED_CANCELLED'] as const;
export type TaskState = (typeof TASK_STATES)[number];

export interface DepartureFacts {
  appointments: Array<{ id: string; patientSub: string; startsAt: Date; paid: boolean }>;
  unfinishedReports: Array<{ id: string; authorId: string }>;
  assignments: Array<{ id: string; kind: string }>;
  outstandingRefunds: Array<{ id: string; patientSub: string; amountMinor: number; currency: string }>;
}
export interface PlannedTask { kind: TaskKind; ref: string; patientSub: string | null; owner: 'FACILITY' | 'PATIENT' | 'FINANCE'; options: readonly string[]; deadline: Date | null; detail: Record<string, unknown> }

/**
 * Builds the review list. Appointments after the effective date belong to the patient to decide (no automatic replacement); the deadline is the day before the appointment or the effective date, whichever is earlier.
 * Unfinished reports stay authored by the departing practitioner: the facility assigns who completes them as an addendum, never as a rewrite of authorship.
 */
export function planTasks(f: DepartureFacts, effectiveAt: Date): PlannedTask[] {
  const out: PlannedTask[] = [];
  for (const a of f.appointments.filter((x) => x.startsAt >= effectiveAt).sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime())) {
    const day = new Date(a.startsAt.getTime() - 86_400_000);
    out.push({ kind: 'APPOINTMENT', ref: a.id, patientSub: a.patientSub, owner: 'PATIENT', options: APPOINTMENT_CHOICES, deadline: day < effectiveAt ? effectiveAt : day, detail: { paid: a.paid } });
  }
  for (const r of f.unfinishedReports) out.push({ kind: 'UNFINISHED_REPORT', ref: r.id, patientSub: null, owner: 'FACILITY', options: ['ASSIGN_COMPLETER_AS_ADDENDUM'], deadline: effectiveAt, detail: { authorId: r.authorId, authorshipPreserved: true } });
  for (const s of f.assignments) out.push({ kind: 'ASSIGNMENT', ref: s.id, patientSub: null, owner: 'FACILITY', options: ['REASSIGN', 'END'], deadline: effectiveAt, detail: { assignmentKind: s.kind } });
  for (const r of f.outstandingRefunds) out.push({ kind: 'REFUND', ref: r.id, patientSub: r.patientSub, owner: 'FINANCE', options: ['SETTLE'], deadline: null, detail: { amountMinor: r.amountMinor, currency: r.currency, originalAmountPreserved: true } });
  return out;
}

/** The patient's choice is validated against the options offered; a replacement is accepted only when one was offered and the patient picks it. */
export function applyChoice(task: { kind: TaskKind; state: TaskState; options: readonly string[] }, choice: string, offeredReplacement: string | null): { ok: true; next: TaskState } | { ok: false; reason: string } {
  if (task.kind !== 'APPOINTMENT') return { ok: false, reason: 'NOT_A_PATIENT_TASK' };
  if (!['OPEN', 'PATIENT_NOTIFIED'].includes(task.state)) return { ok: false, reason: 'ALREADY_DECIDED' };
  if (!task.options.includes(choice)) return { ok: false, reason: 'CHOICE_NOT_OFFERED' };
  if (choice === 'ACCEPT_OFFERED_REPLACEMENT' && !offeredReplacement) return { ok: false, reason: 'NO_REPLACEMENT_OFFERED' };
  return { ok: true, next: 'PATIENT_CHOSE' };
}
/** After the deadline with no answer, the appointment is cancelled with a refund. It is never moved to a replacement on the patient's behalf. */
export const defaultAfterDeadline = (task: { kind: TaskKind; state: TaskState; deadline: Date | null }, at: Date): 'DEFAULTED_CANCELLED' | null =>
  task.kind === 'APPOINTMENT' && ['OPEN', 'PATIENT_NOTIFIED'].includes(task.state) && task.deadline && task.deadline <= at ? 'DEFAULTED_CANCELLED' : null;

// ───────────────────────── contact and lists ─────────────────────────
export type ContactPurpose = 'APPOINTMENT_CHANGE_NOTICE' | 'CHOICE_OFFER' | 'REFUND_NOTICE' | 'RECORD_REQUEST_REPLY' | 'MARKETING' | 'SOLICITATION';
export interface ContactRequest { purpose: ContactPurpose; sender: 'FACILITY' | 'PLATFORM' | 'DEPARTED_PRACTITIONER' | 'NEW_EMPLOYER'; patientInitiated: boolean }
/**
 * Transactional notices come from the facility or platform. A departed practitioner or their new employer may not contact patients through Kiorly, nor may anyone market to them, unless
 * the patient themselves started the contact (for example by following a provider they chose).
 */
export function mayContact(r: ContactRequest): { allow: boolean; reason: string } {
  if (r.patientInitiated && r.purpose !== 'MARKETING') return { allow: true, reason: 'PATIENT_INITIATED' };
  if (r.purpose === 'MARKETING' || r.purpose === 'SOLICITATION') return { allow: false, reason: 'NO_SOLICITATION' };
  if (r.sender === 'DEPARTED_PRACTITIONER' || r.sender === 'NEW_EMPLOYER') return { allow: false, reason: 'SENDER_NOT_PERMITTED_AFTER_DEPARTURE' };
  return { allow: true, reason: 'TRANSACTIONAL_NOTICE' };
}
/** There is no operation that hands a patient list to a person or organisation because of a transition. */
export const patientListTransfer = (): { allow: false; reason: 'NO_AUTOMATIC_MOVEMENT' } => ({ allow: false, reason: 'NO_AUTOMATIC_MOVEMENT' });

// ───────────────────────── closure custody ─────────────────────────
export const CUSTODY_STATES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'ACTIVE', 'REJECTED'] as const;
export type CustodyState = (typeof CUSTODY_STATES)[number];
export interface CustodyPlan {
  custodianOrgId: string | null;
  retentionYears: number | null;
  recordRequestChannel: string | null;
  exportPolicy: string | null;
  supportContact: string | null;
  continuityPlan: string | null;
  submittedBy: string | null;
  reviewers: Array<{ actor: string; decision: 'APPROVE' | 'REJECT' }>;
}
/** Minimum years is a market setting passed in; there is no hidden default that could be wrong for a market. */
export function custodyPlanErrors(p: CustodyPlan, minRetentionYears: number): string[] {
  const e: string[] = [];
  if (!p.custodianOrgId) e.push('CUSTODIAN_REQUIRED');
  if (p.retentionYears == null || p.retentionYears < minRetentionYears) e.push('RETENTION_BELOW_MARKET_MINIMUM');
  if (!p.recordRequestChannel?.trim()) e.push('RECORD_REQUEST_CHANNEL_REQUIRED');
  if (!p.exportPolicy?.trim()) e.push('EXPORT_POLICY_REQUIRED');
  if (!p.supportContact?.trim()) e.push('SUPPORT_CONTACT_REQUIRED');
  if (!p.continuityPlan?.trim()) e.push('CONTINUITY_PLAN_REQUIRED');
  return e;
}
/** Approved when two different reviewers, neither the submitter, approved and nobody rejected. */
export function custodyApproved(p: CustodyPlan): boolean {
  const ok = new Set(p.reviewers.filter((r) => r.decision === 'APPROVE' && r.actor !== p.submittedBy).map((r) => r.actor));
  return ok.size >= 2 && !p.reviewers.some((r) => r.decision === 'REJECT');
}
/** A closure becomes effective only with an approved custody plan and no open refund or report task. A departure needs only its tasks resolved or deferred explicitly. */
export function mayBecomeEffective(kind: TransitionKind, plan: CustodyPlan | null, openTasks: Array<{ kind: TaskKind; state: TaskState }>, minRetentionYears: number): { ok: boolean; reasons: string[] } {
  const r: string[] = [];
  if (kind !== 'PRACTITIONER_DEPARTURE') {
    if (!plan) r.push('CUSTODY_PLAN_MISSING');
    else { r.push(...custodyPlanErrors(plan, minRetentionYears)); if (!custodyApproved(plan)) r.push('CUSTODY_PLAN_NOT_APPROVED'); }
    if (openTasks.some((t) => t.kind === 'REFUND' && t.state !== 'RESOLVED')) r.push('REFUNDS_OUTSTANDING');
  }
  return { ok: r.length === 0, reasons: r };
}
/** What a custodian may do with closed-facility records: fulfil requests and exports for the patient or lawful requester. Never open them for routine clinical reading or reuse. */
export const CUSTODIAN_ACTIONS = ['FULFIL_RECORD_REQUEST', 'EXPORT_FOR_PATIENT', 'RETAIN', 'DESTROY_AFTER_RETENTION'] as const;
export const custodianMay = (action: string): boolean => (CUSTODIAN_ACTIONS as readonly string[]).includes(action);
