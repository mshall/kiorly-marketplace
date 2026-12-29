import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { CommsMessageReads } from '../common/ports/comms-message-reads';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { CONTINUITY_FLAG } from './continuity.service';
import { trackChain, type Party } from './handoff-tracking.core';
import { completionByStep, DEFAULT_HANDOFF_CONFIG, evaluateHandoff, STAGES, type HandoffConfig, type HandoffEvent, type Stage } from './handoff.core';

const MARKET = 'EG';
const D = 86_400_000;
export const MAX_REPLAYS = 5;
export const REF_RE = /^(lab|img):[A-Za-z0-9_-]{3,80}$/;
const CONFIG_KEY = 'continuity.handoff.config';
const REQUIRED: Record<'lab' | 'img', readonly Stage[]> = { lab: ['ISSUED', 'SCHEDULED', 'RELEASED', 'DOCTOR_REVIEWED'], img: ['ISSUED', 'SCHEDULED', 'RELEASED', 'DOCTOR_REVIEWED'] };
const RESOLUTIONS = ['SOURCE_RECOVERED', 'REPLAYED', 'MANUAL_REVIEW_RECORDED', 'NOT_NEEDED'] as const;

/**
 * Depth Master 06.07. Builds the referral chain of every lab order and imaging referral from the rows Kiorly holds plus the events nothing else carries,
 * evaluates it with the pure rules and keeps the exception queue. A message being sent never closes a review exception.
 */
@Injectable()
export class HandoffService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('continuity-handoff');
  private timer?: NodeJS.Timeout;
  scanLimit = 500;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly engagement: EngagementService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, private readonly messages: CommsMessageReads) {}

  onModuleInit() {
    if (process.env.JOBS_ENABLED !== 'false') {
      this.timer = setInterval(() => void this.scan().catch((e) => this.log.error(`scan failed: ${(e as Error).name}`)), 3_600_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private on() { return this.flags.assertEnabled(CONTINUITY_FLAG, { market: MARKET }); }

  /** Operator-set targets (KvState) merged over the defaults: configuration, not code. */
  async config(): Promise<HandoffConfig> {
    const row = await this.prisma.kvState.findUnique({ where: { key: CONFIG_KEY } });
    const v = (row?.value ?? {}) as Partial<HandoffConfig>;
    return { ...DEFAULT_HANDOFF_CONFIG, ...(v.reviewWithinHours ? { reviewWithinHours: Number(v.reviewWithinHours) } : {}), ...(v.missingGraceHours ? { missingGraceHours: Number(v.missingGraceHours) } : {}), maxHoursToNext: { ...DEFAULT_HANDOFF_CONFIG.maxHoursToNext, ...(v.maxHoursToNext ?? {}) } };
  }

  private async notified(recordId: string, version: number, sub: string): Promise<HandoffEvent[]> {
    // W1 slice 3: the lab-result notification evidence comes from the comms owner port (messageStatus, allow-listed prefix), scoped to the order's subject.
    const msgs = await this.messages.byPrefix(sub, `LAB_RESULT_RELEASED:${recordId}:${version}:`, 20);
    if (!msgs.length) return [];
    const at = (v: string | null | undefined) => { const t = v ? Date.parse(v) : NaN; return Number.isNaN(t) ? 0 : t; };
    const sent = msgs.filter((m) => m.status === 'SENT').sort((a, b) => at(a.sentAt) - at(b.sentAt))[0];
    if (sent) return [{ eventId: `notify:${recordId}:${version}`, stage: 'PATIENT_NOTIFIED', at: new Date(sent.sentAt ?? sent.createdAt), version }];
    return msgs.filter((m) => m.status === 'FAILED').slice(0, 1).map((m) => ({ eventId: `notify-failed:${m.id}`, stage: 'PATIENT_NOTIFIED' as const, at: new Date(m.createdAt), version, failed: true }));
  }

  private async logged(ref: string): Promise<HandoffEvent[]> {
    return (await this.prisma.handoffEventLog.findMany({ where: { ref }, orderBy: { at: 'asc' } })).map((e) => ({ eventId: e.eventId, stage: e.stage as Stage, at: e.at, version: e.version ?? undefined, failed: e.failed, partnerUnavailable: e.partnerUnavailable }));
  }

  /** Lab orders: the order, its booking, its released report and the notification of it. Imaging: the referral, its booking and report. */
  async chains(now: Date): Promise<Array<{ ref: string; kind: 'lab' | 'img'; events: HandoffEvent[]; sub: string; sender: Party; recipient: Party }>> {
    const since = new Date(now.getTime() - 120 * D);
    const out: Array<{ ref: string; kind: 'lab' | 'img'; events: HandoffEvent[]; sub: string; sender: Party; recipient: Party }> = [];
    const orders = await this.providerOwned.labOrder.findMany({ where: { issuedAt: { gt: since }, status: { in: ['ISSUED', 'FULFILLED'] }, supersededBy: null }, orderBy: { issuedAt: 'desc' }, take: this.scanLimit });
    for (const o of orders) {
      const ref = `lab:${o.labOrderId}`;
      const ev: HandoffEvent[] = [{ eventId: `issued:${o.labOrderId}`, stage: 'ISSUED', at: o.issuedAt, version: o.version }];
      const b = o.labBookingId ? await this.providerOwned.labBooking.findUnique({ where: { id: o.labBookingId } }) : null;
      if (b && !['REJECTED', 'CANCELLED'].includes(b.status)) {
        ev.push({ eventId: `scheduled:${b.id}`, stage: 'SCHEDULED', at: b.createdAt });
        if (b.status === 'COLLECTED' || b.status === 'RESULT_RELEASED') ev.push({ eventId: `attended:${b.id}`, stage: 'ATTENDED', at: b.updatedAt });
        if (b.resultRecordId) {
          const rec = await this.prisma.sharedRecord.findUnique({ where: { id: b.resultRecordId } });
          if (rec && rec.status === 'ACTIVE' && rec.verifyStatus !== 'WITHDRAWN') {
            const v = rec.reportVersion ?? 1;
            ev.push({ eventId: `released:${rec.id}:${v}`, stage: 'RELEASED', at: rec.signedAt ?? rec.updatedAt, version: v });
            ev.push(...(await this.notified(rec.id, v, o.sub)));
          }
        }
      }
      out.push({ ref, kind: 'lab', sub: o.sub, sender: { type: 'FACILITY', id: o.clinicId }, recipient: b ? { type: 'FACILITY', id: b.labId } : null, events: [...ev, ...(await this.logged(ref))] });
    }
    const refs = await this.providerOwned.imagingReferral.findMany({ where: { issuedAt: { gt: since }, status: { in: ['ISSUED', 'FULFILLED'] }, supersededBy: null }, orderBy: { issuedAt: 'desc' }, take: this.scanLimit });
    for (const r of refs) {
      const ref = `img:${r.referralId}`;
      const ev: HandoffEvent[] = [{ eventId: `issued:${r.referralId}`, stage: 'ISSUED', at: r.issuedAt, version: r.version }];
      const b = await this.providerOwned.imagingBooking.findFirst({ where: { referralId: r.referralId, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' } });
      if (b) {
        ev.push({ eventId: `scheduled:${b.id}`, stage: 'SCHEDULED', at: b.createdAt });
        if (b.status === 'REPORT_RELEASED' && b.reportId) ev.push({ eventId: `released:${b.id}`, stage: 'RELEASED', at: b.updatedAt, version: 1 });
      }
      out.push({ ref, kind: 'img', sub: r.sub, sender: { type: 'FACILITY', id: r.clinicId }, recipient: b ? { type: 'FACILITY', id: b.facilityId } : null, events: [...ev, ...(await this.logged(ref))] });
    }
    return out;
  }

  /** Re-evaluates every chain, opens new exceptions, keeps open ones fresh and closes those whose cause is gone. Safe to run any number of times. */
  async scan(now = new Date()) {
    if (!(await this.flags.isEnabled(CONTINUITY_FLAG, { market: MARKET }))) return { skipped: true as const };
    const cfg = await this.config();
    let opened = 0, closed = 0, open = 0;
    const chains = await this.chains(now);
    for (const c of chains) {
      const { exceptions } = evaluateHandoff(c.ref, c.events, now, { ...cfg, required: REQUIRED[c.kind] });
      const keys = new Set(exceptions.map((e) => e.key));
      for (const e of exceptions) {
        const prior = await this.prisma.continuityException.findUnique({ where: { key: e.key } });
        if (!prior) { await this.prisma.continuityException.create({ data: { id: newId('kx_cx'), key: e.key, ref: c.ref, kind: e.kind, ownerRole: e.ownerRole, severity: e.severity, stage: e.stage, version: e.version, dueAt: e.dueAt } }); opened++; }
        else await this.prisma.continuityException.update({ where: { key: e.key }, data: { lastSeenAt: now, ...(prior.status === 'RESOLVED' ? { status: 'OPEN', resolvedAt: null, resolvedBy: null, resolution: null } : {}) } });
        open++;
      }
      const stale = await this.prisma.continuityException.findMany({ where: { ref: c.ref, status: { not: 'RESOLVED' }, key: { notIn: [...keys] } } });
      for (const s of stale) { await this.prisma.continuityException.update({ where: { id: s.id }, data: { status: 'RESOLVED', resolvedAt: now, resolvedBy: 'system', resolution: 'SOURCE_RECOVERED' } }); closed++; }
    }
    return { chains: chains.length, opened, closed, open };
  }

  async recordEvent(actor: string, ref: string, i: { stage: string; version?: number; eventId?: string; failed?: boolean; partnerUnavailable?: boolean; at?: string }) {
    await this.on();
    if (!REF_RE.test(ref)) throw badRequest('REF_INVALID', 'Use lab:<id> or img:<id>');
    if (!(STAGES as readonly string[]).includes(i.stage)) throw badRequest('STAGE_INVALID', 'Unknown stage');
    const at = i.at ? new Date(i.at) : new Date();
    if (Number.isNaN(at.getTime())) throw badRequest('AT_INVALID', 'Use an ISO time');
    const eventId = i.eventId ?? `ops:${i.stage}:${i.version ?? 1}`; // a repeat of the same stage and version is the same event
    const exists = await this.prisma.handoffEventLog.findUnique({ where: { ref_eventId: { ref, eventId } } });
    if (exists) return { id: exists.id, duplicate: true };
    const row = await this.prisma.handoffEventLog.create({ data: { id: newId('kx_he'), ref, eventId, stage: i.stage, version: i.version ?? null, at, failed: !!i.failed, partnerUnavailable: !!i.partnerUnavailable, source: 'OPS', recordedBy: actor } });
    await this.prisma.auditLog.create({ data: { actor, action: 'continuity.handoff_event', resource: 'HandoffEventLog', resourceId: row.id, metadata: { ref, stage: i.stage, version: i.version ?? null } } });
    return { id: row.id, duplicate: false };
  }

  /**
   * Contracts 1.87.0 `ResultReviewed` from the ordering Clinic (or, when it exists, the Lab). Only a referral that THIS clinic issued can be marked: an order of another
   * clinic, an unknown order or a non-referral reference is acknowledged and ignored. A repeat of the same event id is a no-op. Returns whether a review was recorded.
   */
  async onResultReviewed(env: { eventId?: unknown; data?: Record<string, unknown> }): Promise<'APPLIED' | 'IGNORED'> {
    const d = env.data ?? {};
    const ref = typeof d.referralRef === 'string' ? d.referralRef : '';
    const clinicId = typeof d.clinicId === 'string' ? d.clinicId : '';
    const version = typeof d.version === 'number' && Number.isInteger(d.version) && d.version >= 1 ? d.version : null;
    const at = typeof d.reviewedAt === 'string' ? d.reviewedAt : undefined;
    if (!REF_RE.test(ref) || !clinicId || !version || typeof env.eventId !== 'string' || !env.eventId) return 'IGNORED';
    const owned = ref.startsWith('lab:')
      ? await this.providerOwned.labOrder.findFirst({ where: { labOrderId: ref.slice(4), clinicId }, select: { labOrderId: true } })
      : await this.providerOwned.imagingReferral.findFirst({ where: { referralId: ref.slice(4), clinicId }, select: { referralId: true } });
    if (!owned) return 'IGNORED';
    const r = await this.recordEvent('webhook:clinic', ref, { stage: 'DOCTOR_REVIEWED', version, eventId: env.eventId, at });
    return r.duplicate ? 'IGNORED' : 'APPLIED';
  }

  // ───────────── queue ─────────────

  async queue(f: { status?: string; ownerRole?: string }) {
    await this.on();
    const rows = await this.prisma.continuityException.findMany({ where: { status: f.status ?? { not: 'RESOLVED' }, ...(f.ownerRole ? { ownerRole: f.ownerRole } : {}) }, orderBy: [{ severity: 'asc' }, { dueAt: 'asc' }], take: 200 });
    return rows.map((r) => ({ id: r.id, ref: r.ref, kind: r.kind, ownerRole: r.ownerRole, severity: r.severity, stage: r.stage, version: r.version, status: r.status, dueAt: r.dueAt.toISOString(), claimedBy: r.claimedBy, replays: r.replays, resolution: r.resolution }));
  }

  async claim(actor: string, id: string) {
    await this.on();
    const r = await this.prisma.continuityException.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CLAIMED', claimedBy: actor } });
    if (!r.count) throw conflict('NOT_OPEN', 'Another person already took it, or it is closed');
    return { id, status: 'CLAIMED' };
  }

  async resolve(actor: string, id: string, resolution: string) {
    await this.on();
    if (!(RESOLUTIONS as readonly string[]).includes(resolution)) throw badRequest('RESOLUTION_INVALID', 'Unknown resolution');
    const x = await this.prisma.continuityException.findUnique({ where: { id } });
    if (!x) throw notFound('EXCEPTION_NOT_FOUND', 'Unknown exception');
    // review exceptions close only through the evidence (a DOCTOR_REVIEWED event) or an explicit NOT_NEEDED decision, never by sending another message
    if ((x.kind === 'UNREVIEWED_RESULT' || x.kind === 'AMENDED_RESULT_UNACKNOWLEDGED') && !['MANUAL_REVIEW_RECORDED', 'NOT_NEEDED', 'SOURCE_RECOVERED'].includes(resolution)) throw badRequest('RESOLUTION_INVALID', 'A review is closed by a recorded review');
    const r = await this.prisma.continuityException.updateMany({ where: { id, status: { not: 'RESOLVED' } }, data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: actor, resolution } });
    if (!r.count) throw conflict('ALREADY_RESOLVED', 'Already closed');
    await this.prisma.auditLog.create({ data: { actor, action: 'continuity.exception_resolved', resource: 'ContinuityException', resourceId: id, metadata: { resolution, kind: x.kind } } });
    return { id, status: 'RESOLVED', resolution };
  }

  /**
   * Safe replay of a failed patient notification: the SAME message row is rescheduled (same dedupe key, so nothing is sent twice), at most MAX_REPLAYS times.
   * Consent, quiet hours and channel rules are applied again by the single messaging path.
   */
  async replay(actor: string, id: string) {
    await this.on();
    const x = await this.prisma.continuityException.findUnique({ where: { id } });
    if (!x || x.status === 'RESOLVED') throw notFound('EXCEPTION_NOT_FOUND', 'Unknown or closed exception');
    if (x.kind !== 'NOTIFICATION_FAILED') throw badRequest('NOT_REPLAYABLE', 'Only a failed notification can be replayed');
    if (x.replays >= MAX_REPLAYS) throw conflict('REPLAY_CAP', 'Replay limit reached: contact the patient another way and resolve it');
    const claimed = await this.prisma.continuityException.updateMany({ where: { id, replays: x.replays }, data: { replays: { increment: 1 } } });
    if (!claimed.count) throw conflict('REPLAY_RACE', 'Another replay is running');
    const labOrderId = x.ref.startsWith('lab:') ? x.ref.slice(4) : null;
    const order = labOrderId ? await this.providerOwned.labOrder.findFirst({ where: { labOrderId }, orderBy: { version: 'desc' } }) : null;
    const booking = order?.labBookingId ? await this.providerOwned.labBooking.findUnique({ where: { id: order.labBookingId } }) : null;
    if (!order || !booking?.resultRecordId || x.version == null) throw notFound('NOTHING_TO_REPLAY', 'No released result for this exception');
    // W1 slice 3: FAILED → SCHEDULED → deliver through the comms owner (requeueFailed), subject-scoped and allow-listed;
    // loop while a call moves the owner's 5-row cap so no failed row of this result version is dropped.
    const replayPrefix = `LAB_RESULT_RELEASED:${booking.resultRecordId}:${x.version}:`;
    let retried = 0; let delivered = 0;
    for (let round = 0; round < 20; round++) {
      const r = await this.messages.requeueFailed(order.sub, replayPrefix);
      retried += r.retried; delivered += r.delivered;
      if (r.retried < 5) break;
    }
    await this.prisma.auditLog.create({ data: { actor, action: 'continuity.exception_replay', resource: 'ContinuityException', resourceId: id, metadata: { attempt: x.replays + 1, retried, delivered } } });
    return { id, retried, delivered };
  }

  /**
   * 12.2 handoff tracking: sender, recipient, state, accountable owner, elapsed time, last confirmed update and safe corrective actions for every open chain.
   * Read only; ids and codes only (no patient identifiers, no clinical text). Optional filters keep the page small.
   */
  async tracking(f: { health?: string; kind?: 'lab' | 'img'; limit?: number }) {
    await this.on();
    const now = new Date();
    const cfg = await this.config();
    const claims = new Map((await this.prisma.continuityException.findMany({ where: { status: 'CLAIMED' }, select: { ref: true, claimedBy: true } })).map((c) => [c.ref, c.claimedBy]));
    const rows = (await this.chains(now))
      .filter((c) => !f.kind || c.kind === f.kind)
      .map((c) => trackChain({ ref: c.ref, sender: c.sender, recipient: c.recipient, events: c.events, claimedBy: claims.get(c.ref) ?? null }, now, { ...cfg, required: REQUIRED[c.kind] }))
      .filter((t) => t.state !== 'COMPLETED' && (!f.health || t.health === f.health))
      .sort((a, b) => b.elapsedMinutes - a.elapsedMinutes)
      .slice(0, Math.min(200, Math.max(1, f.limit ?? 100)));
    return rows.map((t) => ({ ...t, sentAt: t.sentAt.toISOString(), lastConfirmedAt: t.lastConfirmedAt?.toISOString() ?? null }));
  }

  async completion() {
    await this.on();
    const chains = await this.chains(new Date());
    const out: Record<string, ReturnType<typeof completionByStep>> = {};
    for (const kind of ['lab', 'img'] as const) out[kind] = completionByStep(chains.filter((c) => c.kind === kind).map((c) => evaluateHandoff(c.ref, c.events, new Date()).state));
    return out;
  }
}
