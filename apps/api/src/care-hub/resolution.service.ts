import { Injectable, OnModuleInit } from '@nestjs/common';
import { AuthUser } from '@kiorly/platform/common/auth';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { Category, classify, deadlines, Lane, lanesFor, OWNER_ROLE, RESOLUTION_FLAG, Severity } from './care-hub.core';

const MARKET = 'EG';
type Row = NonNullable<Awaited<ReturnType<PrismaService['resolutionCase']['findUnique']>>>;
type Tx = Parameters<Parameters<PrismaService['$transaction']>[0] extends (t: infer T) => unknown ? (t: T) => unknown : never>[0];
const dec = (v: string | null) => (v ? decryptField(v) : null);
const CLOSED = ['RESOLVED', 'VERIFIED'];

export interface OpenCaseInput { category: Category; summary: string; subjectKind?: string; subjectRef?: string; requestKey?: string }

/**
 * Customer Resolution Center. Every transition is a compare-and-set on (id, version) inside a transaction that also writes the append-only event,
 * so two people can never both move a case and no change is without a trail. Ordinary support is kept apart from safety, privacy, security, identity and money lanes.
 */
@Injectable()
export class ResolutionService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly patients: PatientService) {}

  onModuleInit() {
    this.patients.registerExport('resolutionCases', async (sub) => (await this.prisma.resolutionCase.findMany({ where: { sub } })).map((r) => this.patientView(r)));
  }

  private on() { return this.flags.assertEnabled(RESOLUTION_FLAG, { market: MARKET }); }

  private patientView(r: Row) {
    return {
      id: r.id, lane: r.lane, severity: r.severity, category: r.category, status: r.status, summary: dec(r.summaryEnc), createdAt: r.createdAt,
      ackDueAt: r.ackDueAt, resolveDueAt: r.resolveDueAt, acknowledgedAt: r.acknowledgedAt, overdue: !CLOSED.includes(r.status) && r.resolveDueAt < new Date(),
      // the outcome is shown only once it stands (a proposal awaiting approval is internal)
      outcome: CLOSED.includes(r.status) ? dec(r.outcomeEnc) : null, resolvedAt: r.resolvedAt, verifiedAt: r.verifiedAt, version: r.version,
    };
  }
  private staffView(r: Row) {
    return { ...this.patientView(r), patientRef: r.sub, ownerRole: r.ownerRole, ownerSub: r.ownerSub, escalatedAt: r.escalatedAt, proposedBy: r.proposedBy, approvedBy: r.approvedBy, outcome: dec(r.outcomeEnc), subjectKind: r.subjectKind, subjectRef: r.subjectRef, reopenCount: r.reopenCount };
  }

  private event(tx: Tx | PrismaService, caseId: string, type: string, actorKind: 'PATIENT' | 'STAFF' | 'SYSTEM', actorSub: string | null, o: { note?: string; patientVisible?: boolean } = {}) {
    return (tx as PrismaService).resolutionCaseEvent.create({ data: { id: newId('kx_rce'), caseId, type, actorKind, actorSub, noteEnc: o.note ? encryptField(o.note) : null, patientVisible: o.patientVisible ?? false } });
  }

  /** CAS write plus its event, atomically. */
  private async move(r: Row, data: Record<string, unknown>, type: string, actor: { kind: 'PATIENT' | 'STAFF' | 'SYSTEM'; sub: string | null }, o: { note?: string; patientVisible?: boolean; expect?: number } = {}) {
    return this.prisma.$transaction(async (tx) => {
      const n = await tx.resolutionCase.updateMany({ where: { id: r.id, version: o.expect ?? r.version }, data: { ...data, version: { increment: 1 } } });
      if (n.count !== 1) throw conflict('CASE_CHANGED', 'The case changed since you opened it: reload and try again');
      await this.event(tx as never, r.id, type, actor.kind, actor.sub, o);
      return tx.resolutionCase.findUniqueOrThrow({ where: { id: r.id } });
    });
  }

  // ── patient ──
  async open(sub: string, i: OpenCaseInput) {
    await this.on();
    const summary = i.summary.trim();
    if (summary.length < 10) throw badRequest('SUMMARY_TOO_SHORT', 'Describe what happened in at least 10 characters');
    const { lane, severity, emergency } = classify(i.category, summary);
    const row = await this.create({ sub, lane, severity, category: i.category, summary, subjectKind: i.subjectKind, subjectRef: i.subjectRef, sourceKey: i.requestKey ? `req:${sub}:${i.requestKey}` : undefined, actorKind: 'PATIENT', actorSub: sub });
    return { ...this.patientView(row), emergency };
  }

  /** Also used by the care-loop detector (system escalation). Idempotent on sourceKey. */
  async create(i: { sub: string; lane: Lane; severity: Severity; category: string; summary: string; subjectKind?: string; subjectRef?: string; sourceKey?: string; actorKind: 'PATIENT' | 'SYSTEM'; actorSub: string | null }) {
    if (i.sourceKey) {
      const prior = await this.prisma.resolutionCase.findUnique({ where: { sourceKey: i.sourceKey } });
      if (prior) return prior;
    }
    const id = newId('kx_rc');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.resolutionCase.create({ data: { id, sub: i.sub, lane: i.lane, severity: i.severity, category: i.category, summaryEnc: encryptField(i.summary), subjectKind: i.subjectKind, subjectRef: i.subjectRef, ownerRole: OWNER_ROLE[i.lane], sourceKey: i.sourceKey, ...deadlines(i.severity, new Date()) } });
        await this.event(tx as never, id, 'OPENED', i.actorKind, i.actorSub, { patientVisible: true });
        return row;
      });
    } catch (e) {
      const prior = (e as { code?: string }).code === 'P2002' && i.sourceKey ? await this.prisma.resolutionCase.findUnique({ where: { sourceKey: i.sourceKey } }) : null;
      if (prior) return prior;
      throw e;
    }
  }

  async mine(sub: string) {
    await this.on();
    return (await this.prisma.resolutionCase.findMany({ where: { sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((r) => this.patientView(r));
  }

  private async own(sub: string, id: string) {
    const r = await this.prisma.resolutionCase.findFirst({ where: { id, sub } });
    if (!r) throw notFound('CASE_NOT_FOUND', 'No such case');
    return r;
  }

  async mineOne(sub: string, id: string) {
    await this.on();
    const r = await this.own(sub, id);
    const events = await this.prisma.resolutionCaseEvent.findMany({ where: { caseId: id, patientVisible: true }, orderBy: { createdAt: 'asc' } });
    const evidence = await this.prisma.resolutionEvidence.findMany({ where: { caseId: id, addedKind: 'PATIENT' }, orderBy: { createdAt: 'asc' } });
    return { ...this.patientView(r), events: events.map((e) => ({ type: e.type, actorKind: e.actorKind, note: dec(e.noteEnc), at: e.createdAt })), evidence: evidence.map((v) => ({ kind: v.kind, ref: v.ref, at: v.createdAt })) };
  }

  async comment(sub: string, id: string, note: string) {
    await this.on();
    const r = await this.own(sub, id);
    if (r.status === 'VERIFIED') throw conflict('CASE_CLOSED', 'This case is closed: open a new one');
    await this.event(this.prisma, id, 'PATIENT_COMMENT', 'PATIENT', sub, { note: note.trim(), patientVisible: true });
    return { ok: true };
  }

  /** The patient says whether the outcome actually happened. A "no" reopens the case and clears the proposal and the approval. */
  async verify(sub: string, id: string, i: { confirmed: boolean; note?: string }) {
    await this.on();
    const r = await this.own(sub, id);
    if (r.status !== 'RESOLVED') throw conflict('CASE_NOT_RESOLVED', 'Only a resolved case can be confirmed');
    const actor = { kind: 'PATIENT' as const, sub };
    const next = i.confirmed
      ? await this.move(r, { status: 'VERIFIED', verifiedAt: new Date() }, 'OUTCOME_CONFIRMED', actor, { note: i.note, patientVisible: true })
      : await this.move(r, { status: 'OPEN', outcomeEnc: null, proposedBy: null, approvedBy: null, approvedAt: null, resolvedAt: null, reopenCount: { increment: 1 }, ...deadlines(r.severity as Severity, new Date()) }, 'REOPENED', actor, { note: i.note, patientVisible: true });
    return this.patientView(next);
  }

  // ── console ──
  private lanes(u: AuthUser) {
    const l = lanesFor(u.roles);
    if (!l.length) throw forbidden('FORBIDDEN', 'No resolution lane for this role');
    return l;
  }
  /** 404 (not 403) for a lane the role may not see, so ids of sensitive cases are not confirmed. */
  private async visible(u: AuthUser, id: string) {
    const r = await this.prisma.resolutionCase.findFirst({ where: { id, lane: { in: this.lanes(u) } } });
    if (!r) throw notFound('CASE_NOT_FOUND', 'No such case');
    if (r.sub === u.sub) throw forbidden('OWN_CASE', 'You cannot work your own case');
    return r;
  }
  private audit(actor: string, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action, resource: 'ResolutionCase', resourceId: id, metadata: metadata as object } });
  }

  async queue(u: AuthUser, q: { status?: string; lane?: string }) {
    await this.on();
    const lanes = this.lanes(u).filter((l) => !q.lane || l === q.lane);
    const rows = await this.prisma.resolutionCase.findMany({ where: { lane: { in: lanes }, status: q.status ? q.status : { notIn: ['VERIFIED'] } }, orderBy: { resolveDueAt: 'asc' }, take: 200 });
    return rows.map((r) => ({ ...this.staffView(r), summary: undefined, outcome: undefined }));
  }

  async detail(u: AuthUser, id: string) {
    await this.on();
    const r = await this.visible(u, id);
    const events = await this.prisma.resolutionCaseEvent.findMany({ where: { caseId: id }, orderBy: { createdAt: 'asc' } });
    const evidence = await this.prisma.resolutionEvidence.findMany({ where: { caseId: id }, orderBy: { createdAt: 'asc' } });
    await this.audit(u.sub, 'resolution.view', id, { lane: r.lane });
    return { ...this.staffView(r), events: events.map((e) => ({ type: e.type, actorKind: e.actorKind, actorSub: e.actorSub, note: dec(e.noteEnc), patientVisible: e.patientVisible, at: e.createdAt })), evidence };
  }

  async take(u: AuthUser, id: string, version: number) {
    await this.on();
    const r = await this.visible(u, id);
    if (r.status !== 'OPEN' && r.status !== 'IN_PROGRESS') throw conflict('CASE_STATE', `Case is ${r.status}`);
    return this.staffView(await this.move(r, { status: 'IN_PROGRESS', ownerSub: u.sub, acknowledgedAt: r.acknowledgedAt ?? new Date() }, 'TAKEN', { kind: 'STAFF', sub: u.sub }, { patientVisible: true, expect: version }));
  }

  async note(u: AuthUser, id: string, i: { note: string; patientVisible?: boolean }) {
    await this.on();
    const r = await this.visible(u, id);
    await this.event(this.prisma, r.id, i.patientVisible ? 'REPLY' : 'INTERNAL_NOTE', 'STAFF', u.sub, { note: i.note.trim(), patientVisible: !!i.patientVisible });
    return { ok: true };
  }

  async addEvidence(u: AuthUser, id: string, i: { kind: string; ref: string; sha256?: string }) {
    await this.on();
    const r = await this.visible(u, id);
    if (CLOSED.includes(r.status) || r.status === 'AWAITING_APPROVAL') throw conflict('CASE_STATE', `Case is ${r.status}: evidence is fixed`);
    const v = await this.prisma.resolutionEvidence.create({ data: { id: newId('kx_rev'), caseId: id, kind: i.kind, ref: i.ref, sha256: i.sha256, addedBy: u.sub, addedKind: 'STAFF' } });
    await this.event(this.prisma, id, 'EVIDENCE_ADDED', 'STAFF', u.sub);
    return { id: v.id };
  }

  /** Ordinary cases resolve here. Every other lane needs evidence now and a second person's approval next. */
  async propose(u: AuthUser, id: string, i: { outcome: string; version: number }) {
    await this.on();
    const r = await this.visible(u, id);
    if (r.status !== 'IN_PROGRESS' || r.ownerSub !== u.sub) throw conflict('CASE_STATE', 'Take the case before proposing an outcome');
    const sensitive = r.lane !== 'ORDINARY';
    if (sensitive && !(await this.prisma.resolutionEvidence.count({ where: { caseId: id, addedKind: 'STAFF' } }))) throw conflict('EVIDENCE_REQUIRED', 'Add evidence before proposing an outcome in this lane');
    const data = { outcomeEnc: encryptField(i.outcome.trim()), proposedBy: u.sub, ...(sensitive ? { status: 'AWAITING_APPROVAL' } : { status: 'RESOLVED', resolvedAt: new Date() }) };
    return this.staffView(await this.move(r, data, sensitive ? 'OUTCOME_PROPOSED' : 'RESOLVED', { kind: 'STAFF', sub: u.sub }, { patientVisible: !sensitive, expect: i.version }));
  }

  async decide(u: AuthUser, id: string, i: { decision: 'APPROVE' | 'REJECT'; version: number; note?: string }) {
    await this.on();
    const r = await this.visible(u, id);
    if (r.status !== 'AWAITING_APPROVAL') throw conflict('CASE_STATE', `Case is ${r.status}`);
    if (r.proposedBy === u.sub) throw forbidden('MAKER_CHECKER', 'A different person must approve this outcome');
    const approve = i.decision === 'APPROVE';
    const next = await this.move(r, approve ? { status: 'RESOLVED', approvedBy: u.sub, approvedAt: new Date(), resolvedAt: new Date() } : { status: 'IN_PROGRESS', outcomeEnc: null, proposedBy: null }, approve ? 'RESOLVED' : 'OUTCOME_REJECTED', { kind: 'STAFF', sub: u.sub }, { note: i.note, patientVisible: approve, expect: i.version });
    await this.audit(u.sub, 'resolution.decide', id, { decision: i.decision, lane: r.lane });
    return this.staffView(next);
  }

  /** Marks every case past its resolve deadline once, with an event. No message is sent to anyone. */
  async escalateOverdue(now = new Date()) {
    const rows = await this.prisma.resolutionCase.findMany({ where: { status: { notIn: CLOSED }, escalatedAt: null, resolveDueAt: { lt: now } }, take: 500 });
    let n = 0;
    for (const r of rows) {
      try { await this.move(r, { escalatedAt: now }, 'ESCALATED_OVERDUE', { kind: 'SYSTEM', sub: null }); n++; } catch { /* someone moved it first: the next pass sees it */ }
    }
    return n;
  }
}
