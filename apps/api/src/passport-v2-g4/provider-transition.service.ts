import { PROVIDER_OWNED_ACCESS, type ProviderOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject, Optional } from '@nestjs/common';
import { OWNER_ACCESS_FLOW, runOwnerAccessTx, type OwnerAccessFlow } from '@kiorly/platform/service-ports/service-ports-public';
import { cfg } from '@kiorly/platform/common/config';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { passportV2G4On } from './passport-v2-g4-flags';
import { PassportBookingService } from '../passport-care/passport-care-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { audit } from './g4-audit';
import { OffboardingRelationshipRevoker } from './offboarding-relationship-revoke';
import {
  TRANSITION_KINDS, accessAllowed, applyChoice, canMoveTransition, custodyApproved, custodyPlanErrors, defaultAfterDeadline, dueNow, mayBecomeEffective, planTasks,
  type CustodyPlan, type DepartureFacts, type TaskKind, type TaskState, type TransitionKind, type TransitionState,
} from './provider-transition-core';

type Tr = NonNullable<Awaited<ReturnType<PrismaService['pv2ProviderTransition']['findUnique']>>>;
const REF = /^[A-Za-z0-9_.:-]{1,120}$/;
/** Market minimum retention in years. Unset is NOT defaulted: a closure stays blocked until legal sets it (KX_MIN_RETENTION_YEARS_EG etc.). */
export const minRetentionYears = (market: string, env: NodeJS.ProcessEnv = process.env): number | null => { const v = Number(env[`KX_MIN_RETENTION_YEARS_${market.toUpperCase()}`]); return Number.isFinite(v) && v > 0 ? v : null; };

/**
 * PASSPORT V2 s12. Reuses RegistryAffiliation / IdentityRelationship (access), PassportReservation + PassportBookingService (appointments, refund flags) and the Pv2 audit.
 * It never moves a patient list, never rewrites authorship, and never sends a message itself: notices go through the Messaging Hub owners (group g1) as transactional events.
 */
@Injectable()
export class ProviderTransitionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('provider-transition');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly booking: PassportBookingService, @Inject(PROVIDER_OWNED_ACCESS) private readonly providerAccess: ProviderOwnedAccess, private readonly offboardingRevoker: OffboardingRelationshipRevoker, @Optional() @Inject(OWNER_ACCESS_FLOW) private readonly ownerFlow?: OwnerAccessFlow) {}
  /** A dated transition must take effect on its date without anyone clicking: the sweep runs every 5 minutes where background jobs are enabled. */
  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => { if (passportV2G4On()) void this.sweep().catch((e) => this.log.warn(`sweep failed: ${(e as Error).message}`)); }, 5 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async own(orgId: string, id: string): Promise<Tr> {
    const t = await this.prisma.pv2ProviderTransition.findUnique({ where: { id } });
    if (!t || t.orgId !== orgId) throw notFound('TRANSITION_NOT_FOUND', 'Transition not found');
    return t;
  }

  async create(orgId: string, actor: string, b: { kind: TransitionKind; subjectRef: string; effectiveAt: string; reason?: string; market?: string }) {
    if (!TRANSITION_KINDS.includes(b.kind)) throw badRequest('INVALID_KIND', 'Unknown transition kind');
    if (!REF.test(b.subjectRef ?? '')) throw badRequest('INVALID_SUBJECT', 'subjectRef is required');
    const at = new Date(b.effectiveAt);
    if (Number.isNaN(at.getTime())) throw badRequest('INVALID_DATE', 'effectiveAt must be a date');
    const t = await this.prisma.pv2ProviderTransition.create({ data: { kind: b.kind, orgId, subjectRef: b.subjectRef, effectiveAt: at, reason: b.reason?.slice(0, 500), createdBy: actor, market: (b.market ?? 'EG').toUpperCase() } });
    await audit(this.prisma, 'TRANSITION', 'TRANSITION', t.id, 'CREATED', actor, { kind: b.kind, orgId });
    return t;
  }

  /** What would be reviewed, computed from live records; used by both the preview and the scheduling step. */
  private async facts(t: Tr, extra?: { unfinishedReports?: DepartureFacts['unfinishedReports']; assignments?: DepartureFacts['assignments'] }): Promise<DepartureFacts> {
    const slotFilter = t.kind === 'INSTITUTION_CLOSURE' ? { orgId: t.orgId } : { orgId: t.orgId, resourceId: t.subjectRef };
    const res = await this.prisma.passportReservation.findMany({ where: { orgId: t.orgId, status: { in: ['HELD', 'PENDING', 'CONFIRMED'] }, slots: { some: { releasedAt: null } } }, include: { slots: true }, take: 2000 });
    const slotRows = await this.prisma.passportCapacitySlot.findMany({ where: { ...slotFilter, startsAt: { gte: t.effectiveAt } }, select: { id: true, startsAt: true } });
    const byId = new Map(slotRows.map((s) => [s.id, s.startsAt]));
    const appointments = res.flatMap((r) => { const s = r.slots.filter((x) => !x.releasedAt && byId.has(x.slotId)).map((x) => byId.get(x.slotId)!).sort((a, b) => a.getTime() - b.getTime())[0]; return s ? [{ id: r.id, patientSub: r.patientSub, startsAt: s, paid: !!r.paymentRef }] : []; });
    const refunds = await this.prisma.passportReservation.findMany({ where: { orgId: t.orgId, refundDue: true }, select: { id: true, patientSub: true }, take: 500 });
    return { appointments, unfinishedReports: extra?.unfinishedReports ?? [], assignments: extra?.assignments ?? [], outstandingRefunds: refunds.map((r) => ({ id: r.id, patientSub: r.patientSub, amountMinor: 0, currency: 'EGP' })) };
  }
  async preview(orgId: string, id: string) { const t = await this.own(orgId, id); return planTasks(await this.facts(t), t.effectiveAt); }

  /** Schedule: tasks are created idempotently; if the date is already due the transition takes effect now. Provider-held items (reports, assignments) come from the provider's own system as asserted facts. */
  async schedule(orgId: string, actor: string, id: string, b: { unfinishedReports?: DepartureFacts['unfinishedReports']; assignments?: DepartureFacts['assignments'] } = {}, now = new Date()) {
    const t = await this.own(orgId, id);
    if (!canMoveTransition(t.state, 'SCHEDULED')) throw conflict('ILLEGAL_TRANSITION', `Cannot schedule a ${t.state} transition`);
    const tasks = planTasks(await this.facts(t, b), t.effectiveAt);
    await this.prisma.$transaction(async (tx) => {
      for (const p of tasks) {
        const owner = p.kind === 'APPOINTMENT' && !p.patientSub ? 'FACILITY' : p.owner;
        await tx.pv2TransitionTask.upsert({ where: { transitionId_kind_ref: { transitionId: id, kind: p.kind, ref: p.ref } }, create: { transitionId: id, kind: p.kind, ref: p.ref, patientSub: p.patientSub, owner, options: [...p.options], deadline: p.deadline, detail: p.detail as never }, update: {} });
      }
      await tx.pv2ProviderTransition.update({ where: { id }, data: { state: 'SCHEDULED' } });
      await audit(tx, 'TRANSITION', 'TRANSITION', id, 'SCHEDULED', actor, { tasks: tasks.length });
    });
    if (!dueNow({ state: 'SCHEDULED', effectiveAt: t.effectiveAt }, now)) return this.view(orgId, id);
    // Already due: take effect now. When a closure is not ready the schedule still stands and the reasons are returned; the sweep applies it as soon as they clear.
    try { await this.takeEffect(id, actor, now); } catch (e) {
      const r = (e as { response?: { code?: string; reasons?: string[] } }).response;
      if (!r?.code || !['NOT_READY', 'RETENTION_MINIMUM_UNCONFIGURED'].includes(r.code)) throw e;
      return { ...(await this.view(orgId, id)), effectBlocked: { code: r.code, reasons: r.reasons ?? [] } };
    }
    return this.view(orgId, id);
  }
  async cancel(orgId: string, actor: string, id: string) {
    const t = await this.own(orgId, id);
    if (!canMoveTransition(t.state, 'CANCELLED')) throw conflict('ILLEGAL_TRANSITION', `Cannot cancel a ${t.state} transition`);
    await this.prisma.pv2ProviderTransition.update({ where: { id }, data: { state: 'CANCELLED' } });
    await audit(this.prisma, 'TRANSITION', 'TRANSITION', id, 'CANCELLED', actor);
    return this.view(orgId, id);
  }
  async view(orgId: string, id: string) {
    const t = await this.own(orgId, id);
    const [tasks, plan] = await Promise.all([this.prisma.pv2TransitionTask.findMany({ where: { transitionId: id }, orderBy: [{ kind: 'asc' }, { deadline: 'asc' }], take: 2000 }), this.prisma.pv2CustodyPlan.findUnique({ where: { transitionId: id } })]);
    return { transition: t, accessActive: accessAllowed({ state: t.state as TransitionState, effectiveAt: t.effectiveAt }, new Date()), tasks, custodyPlan: plan };
  }

  // ── effect ──
  /** Idempotent. Ends former access at once: affiliation, relationships, acting contexts. Calendar entries and reservations are untouched until each task is decided. */
  async takeEffect(id: string, actor: string, now = new Date()) {
    const t = await this.prisma.pv2ProviderTransition.findUnique({ where: { id } });
    if (!t) throw notFound('TRANSITION_NOT_FOUND', 'Transition not found');
    if (t.state === 'EFFECTIVE' || t.state === 'COMPLETED') return t;
    if (!canMoveTransition(t.state, 'EFFECTIVE')) throw conflict('ILLEGAL_TRANSITION', `Cannot take effect from ${t.state}`);
    const plan = await this.prisma.pv2CustodyPlan.findUnique({ where: { transitionId: id } });
    const tasks = await this.prisma.pv2TransitionTask.findMany({ where: { transitionId: id }, select: { kind: true, state: true } });
    const min = minRetentionYears(t.market);
    if (t.kind !== 'PRACTITIONER_DEPARTURE' && min == null) throw unprocessable('RETENTION_MINIMUM_UNCONFIGURED', 'The market retention minimum is not configured; legal must set it before a closure can take effect', { market: t.market });
    const g = mayBecomeEffective(t.kind as TransitionKind, plan ? asPlan(plan) : null, tasks.map((x) => ({ kind: x.kind as TaskKind, state: x.state as TaskState })), min ?? 0);
    if (!g.ok) throw unprocessable('NOT_READY', 'The transition cannot take effect yet', { reasons: g.reasons });
    // AH-C2 P12-13b (M4): relationship revocation is an owner command executed BEFORE the local access transaction (never inside a cross-service tx, never durable-queued).
    let departure: { accountSub: string | null; facilities: string[]; scope: string[]; rels: number } | undefined;
    if (t.kind === 'PRACTITIONER_DEPARTURE') {
      const p = await this.providerAccess.registryPractitioner().findUnique({ where: { id: t.subjectRef } });
      const facilities = await this.facilitiesOf(this.prisma, t.orgId);
      const scope = [t.orgId, ...facilities];
      const subjectPairs = [{ sourceKind: 'PRACTITIONER' as const, sourceId: t.subjectRef }, ...(p?.accountSub ? [{ sourceKind: 'ACCOUNT' as const, sourceId: p.accountSub }] : [])];
      const r = await this.offboardingRevoker.revoke({ transitionId: id, subjectPairs, targetIds: scope, nowIso: now.toISOString() });
      departure = { accountSub: p?.accountSub ?? null, facilities, scope, rels: r.count };
    }
    return runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      let sessions = 0, rels = 0, affs = 0;
      if (t.kind === 'PRACTITIONER_DEPARTURE' && departure) {
        const a = await this.providerAccess.registryAffiliation(tx).updateMany({ where: { practitionerId: t.subjectRef, facilityId: { in: departure.facilities }, status: { in: ['ACTIVE', 'REQUESTED', 'SUSPENDED', 'DISPUTED'] } }, data: { status: 'REVOKED', validTo: now, reason: 'OFFBOARDED' } });
        affs = a.count;
        rels = departure.rels; // count returned by this owner revoke call (a later retry after partial failure can count 0 for rows already REVOKED)
        const { scope, accountSub } = departure;
        if (accountSub) sessions = (await tx.pv2ActingSession.updateMany({ where: { sub: accountSub, persona: { in: ['STAFF', 'PROFESSIONAL'] }, OR: [{ orgId: { in: scope } }, { subjectRef: { in: scope } }], revokedAt: null }, data: { revokedAt: now } })).count;
        await tx.pv2PublicationConsent.updateMany({ where: { practitionerId: t.subjectRef, status: 'GRANTED' }, data: { status: 'WITHDRAWN', decidedBy: 'system:offboarding', decidedAt: now } });
      }
      const row = await tx.pv2ProviderTransition.update({ where: { id }, data: { state: 'EFFECTIVE', appliedAt: now } });
      await audit(tx, 'TRANSITION', 'TRANSITION', id, 'EFFECTIVE', actor, { affiliationsEnded: affs, relationshipsRevoked: rels, contextsRevoked: sessions });
      return row;
    });
  }
  private async facilitiesOf(db: Pick<PrismaService, 'registryFacility'>, orgId: string): Promise<string[]> {
    return (await this.providerAccess.registryFacility(db).findMany({ where: { organizationId: orgId }, select: { id: true }, take: 500 })).map((f) => f.id);
  }

  // ── patient choice and defaults ──
  async myTasks(sub: string) { return this.prisma.pv2TransitionTask.findMany({ where: { patientSub: sub, kind: 'APPOINTMENT' }, orderBy: { deadline: 'asc' }, take: 100, select: { id: true, ref: true, state: true, options: true, deadline: true, choice: true } }); }
  /** The patient decides. Cancel with refund cancels as the patient; nothing is moved to a replacement unless the patient picked an offered one. */
  async choose(sub: string, taskId: string, choice: string, now = new Date()) {
    const task = await this.prisma.pv2TransitionTask.findUnique({ where: { id: taskId } });
    if (!task || task.patientSub !== sub) throw notFound('TASK_NOT_FOUND', 'Task not found');
    const offered = null; // A replacement is offered by the facility through its own booking flow; ACCEPT_OFFERED_REPLACEMENT is refused until that flow attaches one (reported as a delta, never auto-assigned).
    const r = applyChoice({ kind: task.kind as TaskKind, state: task.state as TaskState, options: task.options }, choice, offered);
    if (!r.ok) throw conflict(r.reason, 'That choice is not available');
    if (choice === 'CANCEL_WITH_REFUND') await this.cancelReservation(task.ref, { sub }, now);
    await this.prisma.pv2TransitionTask.update({ where: { id: taskId }, data: { state: choice === 'CANCEL_WITH_REFUND' ? 'RESOLVED' : 'PATIENT_CHOSE', choice, resolvedAt: choice === 'CANCEL_WITH_REFUND' ? now : null, resolvedBy: sub } });
    await audit(this.prisma, 'TRANSITION', 'TASK', taskId, 'PATIENT_CHOSE', sub, { choice });
    return { id: taskId, choice };
  }
  private async cancelReservation(id: string, actor: { sub?: string; orgId?: string }, now: Date) {
    const before = await this.prisma.passportReservation.findUnique({ where: { id }, select: { paymentRef: true } });
    await this.booking.cancel(actor, id, now);
    if (before?.paymentRef) await this.prisma.passportReservation.update({ where: { id }, data: { refundDue: true } });
  }
  /** Facility resolves a non-patient task (report completer assigned, assignment moved, refund settled elsewhere). */
  async resolve(orgId: string, actor: string, taskId: string, note?: string) {
    const task = await this.prisma.pv2TransitionTask.findUnique({ where: { id: taskId } });
    if (!task) throw notFound('TASK_NOT_FOUND', 'Task not found');
    await this.own(orgId, task.transitionId);
    if (task.kind === 'APPOINTMENT' && task.patientSub && !['DEFAULTED_CANCELLED'].includes(task.state)) throw forbidden('PATIENT_DECIDES', 'The patient decides about their own appointment');
    await this.prisma.pv2TransitionTask.update({ where: { id: taskId }, data: { state: 'RESOLVED', resolvedBy: actor, resolvedAt: new Date(), detail: { ...(task.detail as object), note: note?.slice(0, 300) } as never } });
    await audit(this.prisma, 'TRANSITION', 'TASK', taskId, 'RESOLVED', actor);
    return { id: taskId, state: 'RESOLVED' };
  }
  /** Sweep: transitions that became due take effect, and unanswered appointment tasks past their deadline are cancelled with a refund flag. Never reassigns. */
  async sweep(actor = 'system:sweep', now = new Date()) {
    const due = await this.prisma.pv2ProviderTransition.findMany({ where: { state: 'SCHEDULED', effectiveAt: { lte: now } }, take: 200 });
    let effective = 0, blocked = 0;
    for (const t of due) { try { await this.takeEffect(t.id, actor, now); effective++; } catch { blocked++; } }
    const open = await this.prisma.pv2TransitionTask.findMany({ where: { kind: 'APPOINTMENT', state: { in: ['OPEN', 'PATIENT_NOTIFIED'] }, deadline: { lte: now } }, take: 500 });
    let defaulted = 0;
    for (const task of open) {
      if (!defaultAfterDeadline({ kind: 'APPOINTMENT', state: task.state as TaskState, deadline: task.deadline }, now)) continue;
      const tr = await this.prisma.pv2ProviderTransition.findUnique({ where: { id: task.transitionId } });
      if (!tr || tr.state === 'SCHEDULED' && tr.effectiveAt > now) continue;
      try { await this.cancelReservation(task.ref, { orgId: tr.orgId }, now); } catch { /* already cancelled or completed: still close the task */ }
      await this.prisma.pv2TransitionTask.update({ where: { id: task.id }, data: { state: 'DEFAULTED_CANCELLED', resolvedAt: now, resolvedBy: actor } });
      await audit(this.prisma, 'TRANSITION', 'TASK', task.id, 'DEFAULTED_CANCELLED', actor);
      defaulted++;
    }
    return { effective, blocked, defaulted };
  }

  // ── closure custody ──
  async saveCustody(orgId: string, actor: string, id: string, b: Partial<Omit<CustodyPlan, 'reviewers' | 'submittedBy'>>) {
    const t = await this.own(orgId, id);
    if (t.kind === 'PRACTITIONER_DEPARTURE') throw badRequest('NOT_A_CLOSURE', 'A custody plan belongs to a branch or institution closure');
    if (t.state !== 'DRAFT' && t.state !== 'SCHEDULED') throw conflict('TRANSITION_LOCKED', 'The plan can no longer change');
    const data = { custodianOrgId: b.custodianOrgId ?? null, retentionYears: b.retentionYears ?? null, recordRequestChannel: b.recordRequestChannel ?? null, exportPolicy: b.exportPolicy ?? null, supportContact: b.supportContact ?? null, continuityPlan: b.continuityPlan ?? null, state: 'DRAFT', reviewers: [] as never, submittedBy: null };
    const row = await this.prisma.pv2CustodyPlan.upsert({ where: { transitionId: id }, create: { transitionId: id, ...data }, update: data });
    await audit(this.prisma, 'TRANSITION', 'CUSTODY', row.id, 'SAVED', actor);
    return row;
  }
  async submitCustody(orgId: string, actor: string, id: string) {
    const t = await this.own(orgId, id);
    const p = await this.prisma.pv2CustodyPlan.findUnique({ where: { transitionId: id } });
    if (!p) throw notFound('PLAN_NOT_FOUND', 'No custody plan');
    const min = minRetentionYears(t.market);
    if (min == null) throw unprocessable('RETENTION_MINIMUM_UNCONFIGURED', 'The market retention minimum is not configured', { market: t.market });
    const errs = custodyPlanErrors(asPlan(p), min);
    if (errs.length) throw unprocessable('PLAN_INCOMPLETE', 'The custody plan is incomplete', { errors: errs });
    const row = await this.prisma.pv2CustodyPlan.update({ where: { id: p.id }, data: { state: 'SUBMITTED', submittedBy: actor, reviewers: [] as never } });
    await audit(this.prisma, 'TRANSITION', 'CUSTODY', p.id, 'SUBMITTED', actor);
    return row;
  }
  /** Kiorly operations review. Two different reviewers approve; a rejection stops it. */
  async reviewCustody(actor: string, planId: string, decision: 'APPROVE' | 'REJECT') {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.pv2CustodyPlan.findUnique({ where: { id: planId } });
      if (!p) throw notFound('PLAN_NOT_FOUND', 'No custody plan');
      if (p.state !== 'SUBMITTED') throw conflict('NOT_UNDER_REVIEW', 'The plan is not awaiting review');
      if (p.submittedBy === actor) throw conflict('SELF_REVIEW', 'The submitter cannot review');
      const reviewers = [...(p.reviewers as Array<{ actor: string; decision: 'APPROVE' | 'REJECT' }>).filter((r) => r.actor !== actor), { actor, decision }];
      const next = decision === 'REJECT' ? 'REJECTED' : custodyApproved({ ...asPlan(p), reviewers }) ? 'APPROVED' : 'SUBMITTED';
      const row = await tx.pv2CustodyPlan.update({ where: { id: planId }, data: { reviewers: reviewers as never, state: next } });
      await audit(tx, 'TRANSITION', 'CUSTODY', planId, `REVIEW_${decision}`, actor, { state: next });
      return row;
    });
  }
}
function asPlan(p: NonNullable<Awaited<ReturnType<PrismaService['pv2CustodyPlan']['findUnique']>>>): CustodyPlan {
  return { custodianOrgId: p.custodianOrgId, retentionYears: p.retentionYears, recordRequestChannel: p.recordRequestChannel, exportPolicy: p.exportPolicy, supportContact: p.supportContact, continuityPlan: p.continuityPlan, submittedBy: p.submittedBy, reviewers: p.reviewers as CustodyPlan['reviewers'] };
}
