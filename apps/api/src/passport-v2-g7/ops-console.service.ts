import { Injectable } from '@nestjs/common';
import { isFreshStepUp, type AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  ACTIONS, canSee, decideExceptional, EVIDENCE_REF, grantActive, isSuper, NEXT_STEPS, priorityOf, QUEUES, queuesFor, REASON_CODES, requiresSecondReview, sanitizeNote, sanitizeSummary, slaDueAt, slaState, transition,
  validateExceptional, type CaseAction, type CaseFacts, type Queue,
} from './ops-console-core';
import { actorOf, auditG7 } from './passport-v2-g7-support';

type Row = Awaited<ReturnType<PrismaService['passportV2OpsCase']['findUniqueOrThrow']>>;
const PRI = { P1: 1, P2: 2, P3: 3 } as Record<string, number>;
const safe = (c: Row, now: Date) => ({
  id: c.id, queue: c.queue, state: c.state, priority: c.priority, owner: c.ownerSub, reason: c.reason, subjectRef: c.subjectRef, market: c.market, orgRef: c.orgRef, branchRef: c.branchRef, summary: c.summary, evidenceRefs: c.evidenceRefs,
  nextStep: c.nextStep, slaDueAt: c.slaDueAt, sla: slaState(c.slaDueAt, now, c.state as never, c.priority as never), awaitingSecondReview: c.state === 'CLAIMED' && !!c.resolvedBy, reopenCount: c.reopenCount, version: c.version, openedAt: c.openedAt, resolvedAt: c.resolvedAt, resolution: c.resolution, synthetic: c.synthetic,
});

@Injectable()
export class PassportV2OpsConsoleService {
  constructor(private readonly prisma: PrismaService) {}

  meta(u: AuthUser) { return { queues: queuesFor(actorOf(u)), allQueues: QUEUES, actions: ACTIONS, reasons: REASON_CODES, nextSteps: NEXT_STEPS, clinicalAccess: 'NONE: cases hold coded summaries and opaque evidence references only' }; }

  async open(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    const queue = String(b.queue ?? '') as Queue, reason = String(b.reason ?? ''), nextStep = String(b.nextStep ?? 'REVIEW_EVIDENCE');
    const actor = actorOf(u);
    if (!(QUEUES as readonly string[]).includes(queue)) throw badRequest('QUEUE_INVALID', 'Unknown queue');
    if (!queuesFor(actor).includes(queue)) throw forbidden('QUEUE_FORBIDDEN', 'Your seat does not cover this queue');
    if (!(REASON_CODES as readonly string[]).includes(reason)) throw badRequest('REASON_INVALID', 'Use a listed reason code');
    if (!(NEXT_STEPS as readonly string[]).includes(nextStep)) throw badRequest('NEXT_STEP_INVALID', 'Use a listed next step');
    const sourceRef = String(b.sourceRef ?? ''), subjectRef = String(b.subjectRef ?? ''), market = String(b.market ?? '').toUpperCase();
    if (!EVIDENCE_REF.test(sourceRef) || !EVIDENCE_REF.test(subjectRef) || !/^[A-Z]{2}$/.test(market)) throw badRequest('CASE_INVALID', 'sourceRef and subjectRef must be opaque references and market a 2 letter code');
    const summary = sanitizeSummary((b.summary as Record<string, unknown>) ?? {}); if (!summary.ok) throw badRequest(summary.code, summary.message);
    const evidence = Array.isArray(b.evidenceRefs) ? (b.evidenceRefs as unknown[]).map(String) : [];
    if (evidence.length > 20 || evidence.some((e) => !EVIDENCE_REF.test(e))) throw badRequest('EVIDENCE_INVALID', 'Evidence must be up to 20 opaque references');
    const orgRef = b.orgRef == null ? null : String(b.orgRef), branchRef = b.branchRef == null ? null : String(b.branchRef);
    if (!canSee(actor, { queue, market, orgRef, branchRef })) throw forbidden('OUTSIDE_SCOPE', 'The case is outside your market, organization or branch');
    const priority = priorityOf(queue, reason);
    const existing = await this.prisma.passportV2OpsCase.findUnique({ where: { queue_sourceRef: { queue, sourceRef } } });
    if (existing) return { created: false, case: safe(existing, now) };
    const c = await this.prisma.passportV2OpsCase.create({ data: { queue, priority, reason, subjectRef, market, orgRef, branchRef, sourceRef, summary: summary.value as never, evidenceRefs: evidence as never, nextStep, slaDueAt: slaDueAt(now, priority), synthetic: b.synthetic === true } });
    await this.prisma.passportV2OpsCaseEvent.create({ data: { caseId: c.id, seq: 1, actor: u.sub, action: 'OPEN', fromState: 'NONE', toState: 'OPEN' } });
    await auditG7(this.prisma, u.sub, 'ops.case.open', 'ops-case', c.id, { queue, reason, priority });
    return { created: true, case: safe(c, now) };
  }

  async list(u: AuthUser, q: { queue?: string; state?: string; mine?: string }, now = new Date()) {
    const actor = actorOf(u); const queues = q.queue ? queuesFor(actor).filter((x) => x === q.queue) : queuesFor(actor);
    if (!queues.length) return { items: [], queues: [] };
    const rows = await this.prisma.passportV2OpsCase.findMany({ where: { queue: { in: queues }, ...(q.state ? { state: q.state } : { state: { not: 'RESOLVED' } }), ...(q.mine === 'true' ? { ownerSub: u.sub } : {}) }, take: 500 });
    const visible = rows.filter((c) => canSee(actor, { queue: c.queue as Queue, market: c.market, orgRef: c.orgRef, branchRef: c.branchRef }));
    visible.sort((a, b) => (PRI[a.priority]! - PRI[b.priority]!) || a.slaDueAt.getTime() - b.slaDueAt.getTime());
    return { items: visible.map((c) => safe(c, now)), queues };
  }
  async summary(u: AuthUser, now = new Date()) {
    const { items } = await this.list(u, { state: undefined }, now); const by: Record<string, { open: number; breached: number; atRisk: number }> = {};
    for (const c of items) { const x = (by[c.queue] ??= { open: 0, breached: 0, atRisk: 0 }); x.open += 1; if (c.sla === 'BREACHED') x.breached += 1; if (c.sla === 'AT_RISK') x.atRisk += 1; }
    return { byQueue: by };
  }

  private async load(u: AuthUser, id: string): Promise<Row> {
    const c = await this.prisma.passportV2OpsCase.findUnique({ where: { id } });
    if (!c || !canSee(actorOf(u), { queue: c.queue as Queue, market: c.market, orgRef: c.orgRef, branchRef: c.branchRef })) throw notFound('NOT_FOUND', 'Case not found'); // never reveals out-of-scope cases
    return c;
  }
  async get(u: AuthUser, id: string, now = new Date()) {
    const c = await this.load(u, id);
    const events = await this.prisma.passportV2OpsCaseEvent.findMany({ where: { caseId: id }, orderBy: { seq: 'asc' } });
    const access = await this.prisma.passportV2ExceptionalAccess.findMany({ where: { caseId: id }, orderBy: { createdAt: 'asc' } });
    return { case: safe(c, now), events: events.map((e) => ({ seq: e.seq, actor: e.actor, action: e.action, from: e.fromState, to: e.toState, note: e.note, at: e.at })), exceptionalAccess: access.map((a) => ({ id: a.id, purpose: a.purpose, status: a.status, requester: a.requester, reviewer: a.reviewer, expiresAt: a.expiresAt, active: grantActive(a, now) })) };
  }

  /** One writer wins: every change is a compare-and-set on the case version, so two operators acting at once cannot both succeed. */
  async act(u: AuthUser, id: string, action: string, b: Record<string, unknown>, now = new Date()) {
    if (!(ACTIONS as readonly string[]).includes(action)) throw badRequest('ACTION_INVALID', 'Unknown action');
    const c = await this.load(u, id);
    const expected = b.expectedVersion === undefined ? c.version : Number(b.expectedVersion);
    if (!Number.isInteger(expected)) throw badRequest('VERSION_INVALID', 'expectedVersion must be an integer');
    const facts: CaseFacts = { state: c.state as never, ownerSub: c.ownerSub, queue: c.queue as Queue, reason: c.reason, priority: c.priority as never, needsSecondReview: requiresSecondReview(c.queue as Queue, c.reason), secondReviewerSub: null, resolvedBy: c.resolvedBy, reopenCount: c.reopenCount };
    const t = transition(facts, action as CaseAction, u.sub, { escalateToRole: b.escalateToRole ? String(b.escalateToRole) : undefined });
    if (!t.ok) throw conflict(t.code, t.message);
    const note = sanitizeNote(b.note);
    const resolution = action === 'RESOLVE' || action === 'APPROVE_RESOLUTION' ? sanitizeNote(b.resolution ?? note) : undefined;
    if ((action === 'RESOLVE') && !resolution) throw badRequest('RESOLUTION_REQUIRED', 'A short resolution is required');
    let evidenceAdd: string[] = [];
    if (action === 'EVIDENCE_RECEIVED' || action === 'REQUEST_EVIDENCE') { evidenceAdd = Array.isArray(b.evidenceRefs) ? (b.evidenceRefs as unknown[]).map(String) : []; if (evidenceAdd.some((e) => !EVIDENCE_REF.test(e))) throw badRequest('EVIDENCE_INVALID', 'Evidence must be opaque references'); }
    const proposing = t.needsSecondReview === true;
    const data = {
      state: t.to, ownerSub: t.owner, version: { increment: 1 },
      ...(proposing ? { resolvedBy: u.sub, resolution } : {}),
      ...(action === 'APPROVE_RESOLUTION' ? { resolvedAt: now } : {}),
      ...(action === 'RESOLVE' && !proposing ? { resolvedBy: u.sub, resolution, resolvedAt: now } : {}),
      ...(action === 'REOPEN' ? { reopenCount: { increment: 1 }, resolvedAt: null, resolvedBy: null, resolution: null, slaDueAt: slaDueAt(now, priorityOf(c.queue as Queue, c.reason, 24)) } : {}),
      ...(evidenceAdd.length ? { evidenceRefs: [...new Set([...(c.evidenceRefs as string[]), ...evidenceAdd])].slice(0, 40) as never } : {}),
    };
    const won = await this.prisma.passportV2OpsCase.updateMany({ where: { id, version: expected, state: c.state }, data: data as never });
    if (won.count !== 1) throw conflict('CASE_CHANGED', 'Another operator changed this case first; reload and decide again');
    await this.prisma.passportV2OpsCaseEvent.create({ data: { caseId: id, seq: expected + 1, actor: u.sub, action: proposing ? 'RESOLVE_PROPOSED' : action, fromState: c.state, toState: t.to, note } });
    await auditG7(this.prisma, u.sub, `ops.case.${action.toLowerCase()}`, 'ops-case', id, { queue: c.queue, from: c.state, to: t.to, proposed: proposing, ...(action === 'ESCALATE' ? { to_role: String(b.escalateToRole) } : {}) });
    return this.get(u, id, now);
  }

  // ───────────── exceptional access: a recorded, reviewed, expiring decision; nothing here opens content ─────────────
  async requestAccess(u: AuthUser, caseId: string, b: Record<string, unknown>, now = new Date()) {
    await this.load(u, caseId);
    const v = validateExceptional({ purpose: String(b.purpose ?? ''), ttlMinutes: Number(b.ttlMinutes), scopeRef: String(b.scopeRef ?? '') }, isFreshStepUp(u));
    if (!v.ok) throw (v.code === 'STEP_UP_REQUIRED' ? forbidden : badRequest)(v.code, v.message);
    const row = await this.prisma.passportV2ExceptionalAccess.create({ data: { caseId, requester: u.sub, purpose: String(b.purpose), scopeRef: String(b.scopeRef), expiresAt: new Date(now.getTime() + v.ttlMs) } });
    await auditG7(this.prisma, u.sub, 'ops.access.request', 'ops-case', caseId, { accessId: row.id, purpose: row.purpose, expiresAt: row.expiresAt });
    return { id: row.id, status: row.status, expiresAt: row.expiresAt };
  }
  async decideAccess(u: AuthUser, accessId: string, decision: string, now = new Date()) {
    const a = await this.prisma.passportV2ExceptionalAccess.findUnique({ where: { id: accessId } });
    if (!a) throw notFound('NOT_FOUND', 'Request not found');
    await this.load(u, a.caseId);
    if (!isSuper(actorOf(u)) && !u.roles.includes('passport_ops_privacy')) throw forbidden('REVIEWER_SEAT_REQUIRED', 'Only privacy or super seats review exceptional access');
    if (!isFreshStepUp(u)) throw forbidden('STEP_UP_REQUIRED', 'Fresh MFA is required to review exceptional access');
    if (a.status !== 'PENDING') throw conflict('ALREADY_DECIDED', 'This request was already decided');
    const d = decideExceptional(a.requester, u.sub, now, a.expiresAt, decision === 'APPROVE' ? 'APPROVE' : decision === 'REJECT' ? 'REJECT' : ('X' as never));
    if (!d.ok) { if (d.code === 'EXPIRED') await this.prisma.passportV2ExceptionalAccess.updateMany({ where: { id: accessId, status: 'PENDING' }, data: { status: 'EXPIRED' } }); throw conflict(d.code, d.message); }
    const won = await this.prisma.passportV2ExceptionalAccess.updateMany({ where: { id: accessId, status: 'PENDING' }, data: { status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', reviewer: u.sub, decidedAt: now } });
    if (won.count !== 1) throw conflict('ALREADY_DECIDED', 'This request was already decided');
    await auditG7(this.prisma, u.sub, `ops.access.${decision.toLowerCase()}`, 'ops-case', a.caseId, { accessId, requester: a.requester });
    return { id: accessId, status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', note: 'This is a recorded decision. No clinical content is served by the Passport operations console.' };
  }
}
