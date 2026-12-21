import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { CARE_HUB_FLAG, Lane, RESOLUTION_FLAG, Severity } from './care-hub.core';
import { ResolutionService } from './resolution.service';

const MARKET = 'EG';
const H = 3_600_000;
const D = 24 * H;

export type Owner = 'PATIENT' | 'PROVIDER' | 'KIORLY_OPS';
export interface Candidate { sub: string; dependantId?: string | null; kind: string; sourceId: string; owner: Owner; dueAt: Date; escalateAt?: Date | null }

/** What escalates, and into which lane. A step the patient owns is never turned into a case: it is theirs to do or ignore. */
export const ESCALATION: Record<string, { lane: Lane; severity: Severity; summary: string }> = {
  RESULT_DELAYED: { lane: 'CLINICAL_SAFETY', severity: 'HIGH', summary: 'Automatic: a laboratory result is overdue for a booking made through Kiorly.' },
  RESULT_HELD: { lane: 'CLINICAL_SAFETY', severity: 'HIGH', summary: 'Automatic: a laboratory result is held for an account check and has not been delivered.' },
  IMAGING_REPORT_DELAYED: { lane: 'CLINICAL_SAFETY', severity: 'HIGH', summary: 'Automatic: an imaging report is overdue for a booking made through Kiorly.' },
  HANDOFF_FAILED: { lane: 'ORDINARY', severity: 'MEDIUM', summary: 'Automatic: a paid order has not reached the provider.' },
};

/**
 * Closed-loop detection over records Kiorly actually holds. Consent: a loop is only ever about the account's own records and is shown to that account.
 * It never sends a message and is never used for marketing. A loop closes itself when its source no longer qualifies.
 * Not detected here (no data in this platform): unacknowledged critical findings and nursing/surgical plan steps owned by the products.
 */
@Injectable()
export class CareLoopService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('care-loop');
  private timer?: NodeJS.Timeout;
  /** Rows read per kind in one pass. */
  scanLimit = 2000;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly cases: ResolutionService, private readonly patients: PatientService) {}

  onModuleInit() {
    this.patients.registerAnonymizer('careLoops', async (sub) => { await this.prisma.patientCareLoop.deleteMany({ where: { sub } }); });
    if (process.env.JOBS_ENABLED !== 'false') {
      this.timer = setInterval(() => void this.scanAll().catch((e) => this.log.error(`scan failed: ${(e as Error).name}`)), H);
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Every step open right now for these accounts (all accounts when `sub` is undefined). */
  async candidates(sub: string | undefined, now: Date, take = this.scanLimit): Promise<{ found: Candidate[]; truncated: boolean }> {
    const p = this.prisma;
    const who = sub ? { sub } : {};
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const at = (d: Date, ms: number) => new Date(d.getTime() + ms);
    const out: Candidate[] = [];
    let truncated = false;
    const capped = <T>(rows: T[]) => { if (rows.length >= take) truncated = true; return rows; };

    for (const o of capped(await p.labOrder.findMany({ where: { ...who, status: 'ISSUED', issuedAt: { lt: ago(7 * D) }, OR: [{ validUntil: null }, { validUntil: { gt: now } }] }, take }))) {
      const booked = o.labBookingId ? await p.labBooking.findFirst({ where: { id: o.labBookingId, status: { notIn: ['REJECTED', 'CANCELLED'] } }, select: { id: true } }) : null;
      if (!booked) out.push({ sub: o.sub, dependantId: o.dependantId, kind: 'LAB_ORDER_UNSCHEDULED', sourceId: o.labOrderId, owner: 'PATIENT', dueAt: at(o.issuedAt, 7 * D) });
    }
    for (const r of capped(await p.imagingReferral.findMany({ where: { ...who, status: 'ISSUED', bookingId: null, issuedAt: { lt: ago(7 * D) }, validUntil: { gt: now } }, take })))
      out.push({ sub: r.sub, kind: 'IMAGING_REFERRAL_UNSCHEDULED', sourceId: r.referralId, owner: 'PATIENT', dueAt: at(r.issuedAt, 7 * D) });

    for (const b of capped(await p.labBooking.findMany({ where: { ...who, status: { in: ['SUBMITTED', 'COLLECTED'] }, resultRecordId: null, slotEndsAt: { lt: ago(3 * D) } }, take })))
      out.push({ sub: b.sub, kind: 'RESULT_DELAYED', sourceId: b.id, owner: 'KIORLY_OPS', dueAt: at(b.slotEndsAt, 3 * D), escalateAt: at(b.slotEndsAt, 5 * D) });
    for (const b of capped(await p.imagingBooking.findMany({ where: { ...who, status: 'CONFIRMED', reportId: null, slotEndsAt: { lt: ago(3 * D) } }, take })))
      out.push({ sub: b.sub, kind: 'IMAGING_REPORT_DELAYED', sourceId: b.id, owner: 'KIORLY_OPS', dueAt: at(b.slotEndsAt, 3 * D), escalateAt: at(b.slotEndsAt, 5 * D) });
    // Cancelled by someone other than the patient and not replaced: shown to the patient only, who decides whether to book again.
    for (const b of capped(await p.bookingIntent.findMany({ where: { ...who, status: 'CANCELLED', cancelledBy: { not: 'PATIENT' }, startsAt: { gt: ago(30 * D) } }, take }))) {
      const again = await p.bookingIntent.findFirst({ where: { sub: b.sub, dependantId: b.dependantId, clinicId: b.clinicId, createdAt: { gt: b.createdAt }, status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED'] } }, select: { id: true } });
      if (!again) out.push({ sub: b.sub, dependantId: b.dependantId, kind: 'APPOINTMENT_CANCELLED', sourceId: b.id, owner: 'PATIENT', dueAt: b.startsAt });
    }
    for (const h of capped(await p.labResultHold.findMany({ where: { ...(sub ? { ownerSub: sub } : {}), status: 'HELD', createdAt: { lt: ago(D) } }, take })))
      out.push({ sub: h.ownerSub, kind: 'RESULT_HELD', sourceId: h.id, owner: 'KIORLY_OPS', dueAt: at(h.createdAt, D), escalateAt: at(h.createdAt, D) });

    for (const b of capped(await p.labBooking.findMany({ where: { ...who, status: 'PAID', updatedAt: { lt: ago(D) } }, take })))
      out.push({ sub: b.sub, kind: 'HANDOFF_FAILED', sourceId: b.id, owner: 'KIORLY_OPS', dueAt: at(b.updatedAt, D), escalateAt: at(b.updatedAt, D) });
    for (const o of capped(await p.pharmacyOrder.findMany({ where: { ...who, status: 'PAID', updatedAt: { lt: ago(D) } }, take })))
      out.push({ sub: o.sub, kind: 'HANDOFF_FAILED', sourceId: o.id, owner: 'KIORLY_OPS', dueAt: at(o.updatedAt, D), escalateAt: at(o.updatedAt, D) });

    for (const r of capped(await p.sharedRecord.findMany({ where: { ...who, kind: 'PRESCRIPTION', status: 'ACTIVE', rxState: null, withdrawnAt: null, createdAt: { lt: ago(7 * D), gt: ago(30 * D) } }, take }))) {
      const ordered = await p.pharmacyOrder.findFirst({ where: { prescriptionRecordId: r.id, status: { notIn: ['REJECTED', 'CANCELLED'] } }, select: { id: true } });
      if (!ordered) out.push({ sub: r.sub, dependantId: r.dependantId, kind: 'PRESCRIPTION_NOT_ORDERED', sourceId: r.id, owner: 'PATIENT', dueAt: at(r.createdAt, 7 * D) });
    }
    for (const f of capped(await p.followUpReminder.findMany({ where: { ...who, status: { not: 'CANCELLED' }, dueAt: { lt: ago(2 * D), gt: ago(30 * D) } }, take }))) {
      const booked = f.clinicId ? await p.bookingIntent.findFirst({ where: { sub: f.sub, clinicId: f.clinicId, createdAt: { gt: f.createdAt }, status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED'] } }, select: { id: true } }) : null;
      if (!booked) out.push({ sub: f.sub, kind: 'FOLLOWUP_MISSED', sourceId: f.id, owner: 'PATIENT', dueAt: at(f.dueAt, 2 * D) });
    }
    for (const a of capped(await p.passportApproval.findMany({ where: { ...(sub ? { subjectSub: sub } : {}), status: 'PENDING', expiresAt: { gt: now } }, take })))
      out.push({ sub: a.subjectSub, dependantId: a.dependantId, kind: 'APPROVAL_PENDING', sourceId: a.id, owner: 'PATIENT', dueAt: a.expiresAt });
    for (const c of capped(await p.carePlanBooking.findMany({ where: { ...who, status: 'REQUESTED', createdAt: { lt: ago(3 * D) } }, take })))
      out.push({ sub: c.sub, kind: 'CARE_PLAN_UNCONFIRMED', sourceId: c.id, owner: 'PROVIDER', dueAt: at(c.createdAt, 3 * D) });
    return { found: out, truncated };
  }

  /** Reconciles stored loops with the candidates: open new ones, close the ones whose source moved on, escalate the overdue safety and handoff ones. */
  async detect(sub: string | undefined, now = new Date()) {
    const { found, truncated } = await this.candidates(sub, now);
    const key = (x: { sub: string; kind: string; sourceId: string }) => `${x.sub}|${x.kind}|${x.sourceId}`;
    const stored = await this.prisma.patientCareLoop.findMany({ where: sub ? { sub } : {} });
    const byKey = new Map(stored.map((s) => [key(s), s]));
    const live = new Set(found.map(key));
    let opened = 0, closed = 0, escalated = 0;

    for (const c of found) {
      const prior = byKey.get(key(c));
      const row = await this.prisma.patientCareLoop.upsert({
        where: { sub_kind_sourceId: { sub: c.sub, kind: c.kind, sourceId: c.sourceId } },
        create: { id: newId('kx_cl'), sub: c.sub, dependantId: c.dependantId ?? null, kind: c.kind, sourceId: c.sourceId, owner: c.owner, dueAt: c.dueAt, escalateAt: c.escalateAt ?? null, lastSeenAt: now },
        update: { lastSeenAt: now, dueAt: c.dueAt, ...(prior?.status === 'CLOSED' ? { status: prior.caseId ? 'ESCALATED' : 'OPEN', closedAt: null, closedReason: null } : {}) },
      });
      if (!prior) opened++;
      const rule = ESCALATION[c.kind];
      if (rule && !row.caseId && row.status === 'OPEN' && row.escalateAt && row.escalateAt <= now && (await this.flags.isEnabled(RESOLUTION_FLAG, { market: MARKET }))) {
        const kase = await this.cases.create({ sub: row.sub, lane: rule.lane, severity: rule.severity, category: c.kind, summary: rule.summary, subjectKind: c.kind, subjectRef: c.sourceId, sourceKey: `loop:${row.id}`, actorKind: 'SYSTEM', actorSub: null });
        await this.prisma.patientCareLoop.update({ where: { id: row.id }, data: { status: 'ESCALATED', caseId: kase.id } });
        escalated++;
      }
    }
    // a capped read does not show every open step, so absence proves nothing: close only from a complete read (each patient's own view still closes theirs)
    for (const s of truncated ? [] : stored) {
      if (s.status === 'CLOSED' || live.has(key(s))) continue;
      await this.prisma.patientCareLoop.update({ where: { id: s.id }, data: { status: 'CLOSED', closedAt: now, closedReason: 'SOURCE_RESOLVED' } });
      closed++;
    }
    return { opened, closed, escalated, open: found.length };
  }

  async scanAll(now = new Date()) {
    if (!(await this.flags.isEnabled(CARE_HUB_FLAG, { market: MARKET }))) return { skipped: true as const };
    const r = await this.detect(undefined, now);
    const overdue = await this.cases.escalateOverdue(now);
    return { ...r, overdueCases: overdue };
  }

  async mine(sub: string) {
    await this.flags.assertEnabled(CARE_HUB_FLAG, { market: MARKET });
    await this.detect(sub);
    const rows = await this.prisma.patientCareLoop.findMany({ where: { sub, status: { not: 'CLOSED' } }, orderBy: { dueAt: 'asc' } });
    const now = new Date();
    return rows.map((r) => ({ id: r.id, kind: r.kind, owner: r.owner, dueAt: r.dueAt, overdue: r.dueAt < now, status: r.status, caseId: r.caseId, dependantId: r.dependantId }));
  }

  /** Console view: kinds, owners and ages only; no clinical content and no patient name. */
  async opsOpen() {
    await this.flags.assertEnabled(CARE_HUB_FLAG, { market: MARKET });
    const rows = await this.prisma.patientCareLoop.findMany({ where: { status: { not: 'CLOSED' }, owner: { not: 'PATIENT' } }, orderBy: { dueAt: 'asc' }, take: 200 });
    return rows.map((r) => ({ id: r.id, kind: r.kind, owner: r.owner, status: r.status, dueAt: r.dueAt, caseId: r.caseId }));
  }
}
