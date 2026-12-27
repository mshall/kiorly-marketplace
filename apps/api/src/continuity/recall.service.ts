import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { PatientProfileReads } from '../common/patient-profile-reads';
import { BOOKING_INTENT_READS, type BookingIntentReads, PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { CONTINUITY_FLAG } from './continuity.service';
import { DEFAULT_RECALL_POLICY, decideRecall, RECALL_KINDS, type RecallKind, type RecallPolicy, type StepState } from './recall.core';

const MARKET = 'EG';
const D = 86_400_000;
const POLICY_KEY = 'continuity.recall.policy';
const PATIENT_STEPS = ['DECLINED', 'DONE_ELSEWHERE'] as const;
const BOOKED_STATUSES = ['HELD', 'PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED'];

/**
 * Depth Master 06.08. Queues recall messages through EngagementService.notify, the platform's single sending path: consent, opt-out, quiet hours, dedupe and
 * channel rules are applied there. This service only decides whether a step may be queued, and records the attempt. Nothing is ever sent to a provider or an outside list.
 */
@Injectable()
export class RecallService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('continuity-recall');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly engagement: EngagementService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, private readonly profiles: PatientProfileReads) {}

  onModuleInit() {
    if (process.env.JOBS_ENABLED !== 'false') {
      this.timer = setInterval(() => void this.run().catch((e) => this.log.error(`recall run failed: ${(e as Error).name}`)), 3_600_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private on() { return this.flags.assertEnabled(CONTINUITY_FLAG, { market: MARKET }); }

  async policy(): Promise<RecallPolicy> {
    const v = ((await this.prisma.kvState.findUnique({ where: { key: POLICY_KEY } }))?.value ?? {}) as Partial<RecallPolicy>;
    const n = (x: unknown, d: number) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : d);
    return { ...DEFAULT_RECALL_POLICY, spacingHours: n(v.spacingHours, DEFAULT_RECALL_POLICY.spacingHours), maxAttempts: Math.min(n(v.maxAttempts, DEFAULT_RECALL_POLICY.maxAttempts), 6), missedVisitDelayHours: n(v.missedVisitDelayHours, DEFAULT_RECALL_POLICY.missedVisitDelayHours) };
  }

  // ───────────── patient choices ─────────────

  async prefs(sub: string) {
    await this.on();
    return { optedOut: (await this.prisma.recallOptOut.findMany({ where: { sub } })).map((r) => r.kind) };
  }

  async setOptOut(sub: string, kind: string, optedOut: boolean) {
    await this.on();
    if (kind !== 'ALL' && !(RECALL_KINDS as readonly string[]).includes(kind)) throw badRequest('KIND_INVALID', 'Unknown reminder type');
    if (optedOut) await this.prisma.recallOptOut.upsert({ where: { sub_kind: { sub, kind } }, create: { sub, kind }, update: {} });
    else await this.prisma.recallOptOut.deleteMany({ where: { sub, kind } });
    return this.prefs(sub);
  }

  async mine(sub: string) {
    await this.on();
    return (await this.prisma.recallItem.findMany({ where: { sub, stepState: 'OPEN' }, orderBy: { dueAt: 'asc' }, take: 50 })).map((r) => ({ id: r.id, kind: r.kind, dueAt: r.dueAt.toISOString(), providerApproved: r.providerApproved, dependantId: r.dependantId }));
  }

  /** The patient declines or did it elsewhere: that closes the step and stops every later message. */
  async patientStep(sub: string, id: string, state: string) {
    await this.on();
    if (!(PATIENT_STEPS as readonly string[]).includes(state)) throw badRequest('STATE_INVALID', 'Choose declined or done elsewhere');
    const r = await this.prisma.recallItem.updateMany({ where: { id, sub, stepState: 'OPEN' }, data: { stepState: state } });
    if (!r.count) throw notFound('RECALL_NOT_FOUND', 'No open reminder with this id');
    return { id, stepState: state };
  }

  /** A clinician's instruction (repeat care, vaccination, follow-up) reaches Kiorly through operations until the Clinic sends it itself. The approval reference is mandatory. */
  async instruct(actor: string, i: { sub: string; dependantId?: string; kind: string; dueAt: string; approvalRef: string; sourceRef?: string }) {
    await this.on();
    if (!(RECALL_KINDS as readonly string[]).includes(i.kind) || i.kind === 'MISSED_VISIT') throw badRequest('KIND_INVALID', 'Use FOLLOW_UP, REPEAT_CARE or VACCINATION');
    const due = new Date(i.dueAt);
    if (Number.isNaN(due.getTime())) throw badRequest('DUE_INVALID', 'Use an ISO date');
    if (!/^[A-Za-z0-9:_-]{6,80}$/.test(i.approvalRef)) throw badRequest('APPROVAL_REQUIRED', 'A clinician approval reference is required');
    if (!(await this.profiles.exists(i.sub))) throw notFound('PATIENT_NOT_FOUND', 'Unknown patient');
    const sourceRef = i.sourceRef ?? i.approvalRef;
    const row = await this.prisma.recallItem.upsert({
      where: { sub_kind_sourceRef: { sub: i.sub, kind: i.kind, sourceRef } },
      create: { id: newId('kx_rc'), sub: i.sub, dependantId: i.dependantId ?? null, kind: i.kind, sourceRef, dueAt: due, providerApproved: true, approvalRef: i.approvalRef },
      update: {},
    });
    await this.prisma.auditLog.create({ data: { actor, action: 'continuity.recall_instruction', resource: 'RecallItem', resourceId: row.id, metadata: { kind: i.kind } } });
    return { id: row.id };
  }

  /**
   * Contracts 1.87.0 `RecallInstructionIssued` from the Clinic: the clinician approval the recall needs. The Clinic's opaque patient reference is resolved through the
   * identity link this Clinic already has (never by phone or name); an unlinked patient is acknowledged and ignored. Idempotent on the approval reference.
   */
  async onRecallInstruction(env: { data?: Record<string, unknown> }): Promise<'APPLIED' | 'IGNORED'> {
    const d = env.data ?? {};
    const clinicId = typeof d.clinicId === 'string' ? d.clinicId : '';
    const patientRef = typeof d.patientRef === 'string' ? d.patientRef : '';
    if (!clinicId || !patientRef || typeof d.approvalRef !== 'string' || typeof d.kind !== 'string' || typeof d.dueAt !== 'string') return 'IGNORED';
    // a malformed instruction can never succeed on a retry: acknowledge and ignore instead of failing the webhook
    if (!['FOLLOW_UP', 'REPEAT_CARE', 'VACCINATION'].includes(d.kind) || !/^[A-Za-z0-9:_-]{6,80}$/.test(d.approvalRef) || Number.isNaN(new Date(d.dueAt).getTime())) return 'IGNORED';
    const link = await this.providerOwned.kiorlyPatientLink.findFirst({ where: { clinicId, kiorlyPatientId: patientRef, status: 'LINKED' }, select: { sub: true, dependantId: true } });
    if (!link) return 'IGNORED';
    await this.instruct('webhook:clinic', { sub: link.sub, ...(link.dependantId ? { dependantId: link.dependantId } : {}), kind: d.kind, dueAt: d.dueAt, approvalRef: d.approvalRef });
    return 'APPLIED';
  }

  // ───────────── the run ─────────────

  /** Opens items from the records Kiorly holds: sent follow-ups nobody booked, and visits the patient missed. */
  private async sync(now: Date) {
    const p = this.prisma;
    for (const f of await p.followUpReminder.findMany({ where: { status: 'SENT', dueAt: { gt: new Date(now.getTime() - 60 * D), lt: now } }, take: 500 }))
      await p.recallItem.upsert({ where: { sub_kind_sourceRef: { sub: f.sub, kind: 'FOLLOW_UP', sourceRef: f.id } }, create: { id: newId('kx_rc'), sub: f.sub, kind: 'FOLLOW_UP', sourceRef: f.id, dueAt: f.dueAt, providerApproved: f.source === 'DOCTOR', attempts: 1, lastAttemptAt: f.dueAt }, update: {} });
    for (const b of await this.bookingReads.findMany({ where: { status: 'NO_SHOW', startsAt: { gt: new Date(now.getTime() - 30 * D), lt: now } }, take: 500 }))
      await p.recallItem.upsert({ where: { sub_kind_sourceRef: { sub: b.sub, kind: 'MISSED_VISIT', sourceRef: b.id } }, create: { id: newId('kx_rc'), sub: b.sub, dependantId: b.dependantId, kind: 'MISSED_VISIT', sourceRef: b.id, dueAt: b.startsAt }, update: {} });
  }

  /** A later booking at the same clinic closes the step: the reminder did its work (or the patient was ahead of it). */
  private async stepOf(r: { sub: string; kind: string; sourceRef: string; createdAt: Date; stepState: string }): Promise<StepState> {
    if (r.stepState !== 'OPEN') return r.stepState as StepState;
    let clinicId: string | null = null;
    if (r.kind === 'FOLLOW_UP') clinicId = (await this.prisma.followUpReminder.findUnique({ where: { id: r.sourceRef }, select: { clinicId: true, status: true } }))?.clinicId ?? null;
    if (r.kind === 'MISSED_VISIT') clinicId = (await this.bookingReads.findUnique({ where: { id: r.sourceRef }, select: { clinicId: true } }))?.clinicId ?? null;
    if (!clinicId) return 'OPEN';
    const later = await this.bookingReads.findFirst({ where: { sub: r.sub, clinicId, createdAt: { gt: r.createdAt }, status: { in: BOOKED_STATUSES } }, select: { id: true } });
    return later ? 'BOOKED' : 'OPEN';
  }

  async run(now = new Date()) {
    if (!(await this.flags.isEnabled(CONTINUITY_FLAG, { market: MARKET }))) return { skipped: true as const };
    const policy = await this.policy();
    await this.sync(now);
    const tally: Record<string, number> = { queued: 0 };
    const skip = (k: string) => { tally[k] = (tally[k] ?? 0) + 1; };
    const items = await this.prisma.recallItem.findMany({ where: { stepState: 'OPEN', dueAt: { lt: now } }, orderBy: { dueAt: 'asc' }, take: 500 });
    const optOuts = await this.prisma.recallOptOut.findMany({ where: { sub: { in: [...new Set(items.map((i) => i.sub))] } } });
    for (const it of items) {
      const step = await this.stepOf(it);
      if (step !== 'OPEN') { await this.prisma.recallItem.update({ where: { id: it.id }, data: { stepState: step } }); skip('RESOLVED'); continue; }
      const mine = optOuts.filter((o) => o.sub === it.sub).map((o) => o.kind);
      const d = decideRecall({ ref: it.id, sub: it.sub, kind: it.kind as RecallKind, dueAt: it.dueAt, providerApproved: it.providerApproved, stepState: step, attempts: it.attempts, lastAttemptAt: it.lastAttemptAt }, { optedOutAll: mine.includes('ALL'), optedOutKinds: mine.filter((k): k is RecallKind => k !== 'ALL') as RecallKind[] }, now, policy);
      if (!d.send) { skip(d.reason); continue; }
      // generic wording only: the template carries no condition, test, medicine or facility name
      await this.engagement.notify(it.sub, { kind: d.template, dedupeKey: d.dedupeKey, channels: ['WHATSAPP', 'PUSH'] });
      await this.prisma.recallItem.update({ where: { id: it.id }, data: { attempts: d.attempt, lastAttemptAt: now } });
      tally.queued++;
    }
    return tally;
  }
}
