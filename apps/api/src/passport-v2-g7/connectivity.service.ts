import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { decideOnReconnect, MAX_LOCAL_TTL_MS, NEVER_ASSUMED_NOTICE, NEVER_QUEUED, SAFE_ACTION_KINDS, STATE_LABELS, TRANSLATION_REVIEW } from './connectivity-core';
import { auditG7, seatsOf } from './passport-v2-g7-support';

const SHORT = /^[A-Za-z0-9_.:-]{1,80}$/;
const HASH = /^[a-f0-9]{64}$/;

@Injectable()
export class PassportV2ConnectivityService {
  constructor(private readonly prisma: PrismaService) {}

  policy() { return { safeKinds: SAFE_ACTION_KINDS, neverQueued: NEVER_QUEUED, maxLocalHours: MAX_LOCAL_TTL_MS / 3_600_000, labels: STATE_LABELS, neverAssumedNotice: NEVER_ASSUMED_NOTICE, translationReview: TRANSLATION_REVIEW, broadOfflineReplication: 'DEFERRED' }; }

  /** Called when the device is back online. The payload itself never reaches this service; only its hash does. */
  async admit(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    const kind = String(b.kind ?? ''), idempotencyKey = String(b.idempotencyKey ?? ''), contextRef = String(b.contextRef ?? ''), payloadHash = String(b.payloadHash ?? '');
    const assignmentRef = b.assignmentRef == null ? null : String(b.assignmentRef);
    if (!SHORT.test(idempotencyKey) || !SHORT.test(contextRef) || !HASH.test(payloadHash) || (assignmentRef !== null && !SHORT.test(assignmentRef))) throw badRequest('QUEUE_ITEM_INVALID', 'idempotencyKey, contextRef, assignmentRef and payloadHash have the wrong shape');
    if (!Number.isInteger(b.baseRevision) || (b.baseRevision as number) < 0) throw badRequest('QUEUE_ITEM_INVALID', 'baseRevision must be a non-negative integer');
    const clientCreatedAt = new Date(String(b.clientCreatedAt)), expiresAtRaw = new Date(String(b.expiresAt));
    if (Number.isNaN(clientCreatedAt.getTime()) || Number.isNaN(expiresAtRaw.getTime())) throw badRequest('QUEUE_ITEM_INVALID', 'clientCreatedAt and expiresAt must be ISO dates');
    // The server does not trust a longer local life than the policy allows.
    const expiresAt = new Date(Math.min(expiresAtRaw.getTime(), clientCreatedAt.getTime() + MAX_LOCAL_TTL_MS));
    const prior = await this.prisma.passportV2QueuedAction.findUnique({ where: { ownerSub_idempotencyKey: { ownerSub: u.sub, idempotencyKey } } });
    const t = await this.prisma.passportV2SyncTarget.findUnique({ where: { contextRef } });
    const seats = assignmentRef === null && !(u.assignments ?? []).length ? [{ role: 'self', effective: true }] : seatsOf(u, now);
    const d = decideOnReconnect({
      now, item: { kind, ownerSub: u.sub, assignmentRef, contextRef, baseRevision: b.baseRevision as number, expiresAt, idempotencyKey, payloadHash },
      session: { sub: u.sub, sessionLocked: b.sessionLocked === true }, seats,
      target: t ? { exists: true, revision: t.revision, closed: t.closed, branchRef: t.branchRef, orgRef: t.orgRef, consentRevoked: t.consentRevoked } : null,
      prior: prior ? { payloadHash: prior.payloadHash, state: prior.state as never, admissionRef: prior.admissionRef } : null,
    });
    if (d.decision === 'DUPLICATE') return { outcome: 'DUPLICATE', code: d.code, message: d.message, id: prior!.id, state: prior!.state, admissionRef: prior!.admissionRef, authorityRechecked: true };
    if (d.code === 'IDEMPOTENCY_KEY_REUSED') throw conflict(d.code, d.message);
    const state = d.decision === 'ADMIT' ? 'SYNCED' : d.decision === 'CONFLICT' ? 'CONFLICT' : d.decision === 'EXPIRE' ? 'EXPIRED' : 'REJECTED';
    try {
      const row = await this.prisma.passportV2QueuedAction.create({ data: { ownerSub: u.sub, kind, contextRef, assignmentRef, idempotencyKey, payloadHash, baseRevision: b.baseRevision as number, state, resultCode: d.code, expiresAt, clientCreatedAt, decidedAt: now, attempts: 1 } });
      const admissionRef = d.decision === 'ADMIT' ? row.id : null;
      if (admissionRef) await this.prisma.passportV2QueuedAction.update({ where: { id: row.id }, data: { admissionRef } });
      await auditG7(this.prisma, u.sub, `connectivity.${d.decision.toLowerCase()}`, 'queued-action', row.id, { kind, code: d.code, contextRef });
      return { outcome: d.decision, code: d.code, message: d.message, id: row.id, state, admissionRef, authorityRechecked: true, ...(d.decision === 'CONFLICT' ? { currentRevision: t?.revision } : {}) };
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
      const again = await this.prisma.passportV2QueuedAction.findUnique({ where: { ownerSub_idempotencyKey: { ownerSub: u.sub, idempotencyKey } } });
      if (again && again.payloadHash !== payloadHash) throw conflict('IDEMPOTENCY_KEY_REUSED', 'The same key arrived with different content');
      return { outcome: 'DUPLICATE', code: 'ALREADY_ADMITTED', message: 'Another request with this key won the race; its outcome stands', id: again?.id, state: again?.state, admissionRef: again?.admissionRef, authorityRechecked: true };
    }
  }

  async list(u: AuthUser) {
    const rows = await this.prisma.passportV2QueuedAction.findMany({ where: { ownerSub: u.sub }, orderBy: { createdAt: 'desc' }, take: 100 });
    return { items: rows.map((r) => ({ id: r.id, kind: r.kind, contextRef: r.contextRef, state: r.state, resultCode: r.resultCode, admissionRef: r.admissionRef, expiresAt: r.expiresAt, decidedAt: r.decidedAt })) };
  }
  async cancel(u: AuthUser, id: string) {
    const r = await this.prisma.passportV2QueuedAction.findFirst({ where: { id, ownerSub: u.sub } });
    if (!r) throw notFound('NOT_FOUND', 'Queued action not found');
    if (r.state !== 'CONFLICT' && r.state !== 'PENDING') throw conflict('NOT_CANCELABLE', 'Only a conflicted or pending item can be canceled');
    await this.prisma.passportV2QueuedAction.update({ where: { id }, data: { state: 'CANCELED' } });
    return { id, state: 'CANCELED' };
  }
  /** Owning products call this when the thing a queued action refers to changes, closes or loses consent. */
  async touchTarget(u: AuthUser, contextRef: string, p: { orgRef?: string | null; branchRef?: string | null; closed?: boolean; consentRevoked?: boolean; bump?: boolean }) {
    if (!SHORT.test(contextRef)) throw badRequest('CONTEXT_INVALID', 'contextRef has the wrong shape');
    const row = await this.prisma.passportV2SyncTarget.upsert({ where: { contextRef }, create: { contextRef, orgRef: p.orgRef ?? null, branchRef: p.branchRef ?? null, closed: p.closed ?? false, consentRevoked: p.consentRevoked ?? false }, update: { ...(p.orgRef !== undefined ? { orgRef: p.orgRef } : {}), ...(p.branchRef !== undefined ? { branchRef: p.branchRef } : {}), ...(p.closed !== undefined ? { closed: p.closed } : {}), ...(p.consentRevoked !== undefined ? { consentRevoked: p.consentRevoked } : {}), ...(p.bump !== false ? { revision: { increment: 1 } } : {}) } });
    await auditG7(this.prisma, u.sub, 'connectivity.target', 'sync-target', contextRef, { revision: row.revision, closed: row.closed, consentRevoked: row.consentRevoked });
    return { contextRef, revision: row.revision, closed: row.closed, consentRevoked: row.consentRevoked };
  }
}
