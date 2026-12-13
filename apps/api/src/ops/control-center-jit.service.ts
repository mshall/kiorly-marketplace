import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { internalRole } from '../auth/auth-public';
import { isControlCenterBreakGlass } from './control-center-migration';
import {
  JIT_DECISION_WINDOW_MS, JIT_OPEN_STATUSES, JIT_STATUSES, JitGrantCache, type JitRequestContext,
  approvalDecision, brandOfJitRoles, effectiveJitStatus, grantAppliesTo, mayCarryJit, planJitRequest, requestDecision,
} from './control-center-jit';

type ActiveGrant = { id: string; grantedRoles: string[]; expiresAt: Date; scopeProduct: string | null; scopeMarket: string | null; scopeVertical: string | null; scopeOrgId: string | null };
type Row = Awaited<ReturnType<PrismaService['controlCenterJitGrant']['findUnique']>> & object;

const isInternal = (r: string) => !!internalRole(r);
const OPEN = [...JIT_OPEN_STATUSES];

/**
 * Control Center JIT as governed PAM: request → approve (second person) → activate (grantee, fresh MFA) → expire / revoke.
 * Every transition is a conditional update on the current status (no lost race) and writes an AuditLog row (sealed by audit-integrity).
 */
@Injectable()
export class ControlCenterJitService {
  readonly cache = new JitGrantCache<ActiveGrant>();

  constructor(private readonly prisma: PrismaService) {}

  private audit(actor: string, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: { actor, action, resource: 'control-center', resourceId: resourceId ?? undefined, metadata: metadata as object },
    });
  }

  private view(row: Row, now = new Date()) {
    return { ...row, effectiveStatus: effectiveJitStatus(row, now) };
  }

  private async load(id: string): Promise<Row> {
    const row = await this.prisma.controlCenterJitGrant.findUnique({ where: { id } });
    if (!row) throw notFound('JIT_NOT_FOUND', 'Not found');
    return row;
  }

  /** Workforce verification: the grantee is an ACTIVE directory member of the brand that owns the roles. */
  private async verifiedStaff(granteeSub: string, brand: string) {
    const staff = await this.prisma.internalStaffMember.findFirst({
      where: { passportSub: granteeSub, status: 'ACTIVE', brand },
      select: { id: true, roles: true, brand: true },
    });
    if (!staff) throw forbidden('WORKFORCE_UNVERIFIED', 'The grantee is not an active member of the internal staff directory for this brand', { brand });
    return staff;
  }

  /** Marks open rows past their window as EXPIRED. Safe to call often; the auth guard already ignores them via expiresAt. */
  async sweepExpired(now = new Date()): Promise<number> {
    const r = await this.prisma.controlCenterJitGrant.updateMany({
      where: { status: { in: OPEN }, revokedAt: null, expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    if (r.count) await this.audit('system', 'internal.jit_expired', null, { count: r.count });
    return r.count;
  }

  async list(u: AuthUser, status?: string) {
    await this.sweepExpired();
    const where: Record<string, unknown> = {};
    if (status && (JIT_STATUSES as readonly string[]).includes(status)) where.status = status;
    if (!isControlCenterBreakGlass(u.roles)) where.OR = [{ granteeSub: u.sub }, { requestedBy: u.sub }];
    const rows = await this.prisma.controlCenterJitGrant.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 });
    const now = new Date();
    return rows.map((r) => this.view(r, now));
  }

  async request(u: AuthUser, body: Record<string, unknown>) {
    const granteeSub = String(body?.granteeSub ?? u.sub).trim();
    const who = requestDecision(u, granteeSub);
    if (!who.ok) throw forbidden(who.code, who.message);
    const p = planJitRequest(body);
    if (!p.ok) throw p.error.code === 'FORBIDDEN_COUNTRY' ? forbidden(p.error.code, p.error.message, p.error.details) : badRequest(p.error.code, p.error.message, p.error.details);
    const { plan } = p;
    const staff = await this.verifiedStaff(granteeSub, plan.brand);
    const now = new Date();
    const open = await this.prisma.controlCenterJitGrant.findFirst({
      where: { granteeSub, status: { in: OPEN }, revokedAt: null, expiresAt: { gt: now }, requestedRoles: { hasSome: plan.roles } },
      select: { id: true, status: true },
    });
    if (open) throw conflict('JIT_DUPLICATE', 'An open JIT request or grant already covers one of these roles', { id: open.id, status: open.status });
    const row = await this.prisma.controlCenterJitGrant.create({
      data: {
        granteeSub, grantedRoles: [], requestedRoles: plan.roles, reason: plan.reason, grantedBy: u.sub, requestedBy: u.sub,
        status: 'PENDING_APPROVAL', expiresAt: new Date(now.getTime() + JIT_DECISION_WINDOW_MS), ttlMinutes: plan.ttlMinutes,
        scopeProduct: plan.scope.product, scopeMarket: plan.scope.market, scopeVertical: plan.scope.vertical, scopeOrgId: plan.scope.orgId,
        staffMemberId: staff.id, ticketRef: plan.ticketRef,
      },
    });
    await this.audit(u.sub, 'internal.jit_requested', row.id, { granteeSub, roles: plan.roles, scope: plan.scope, ttlMinutes: plan.ttlMinutes, ticketRef: plan.ticketRef });
    return this.view(row, now);
  }

  async approve(u: AuthUser, id: string, body: Record<string, unknown>) {
    const row = await this.load(id);
    const now = new Date();
    if (effectiveJitStatus(row, now) !== 'PENDING_APPROVAL') throw conflict('JIT_NOT_PENDING', 'Only a pending request can be approved', { status: effectiveJitStatus(row, now) });
    const d = approvalDecision(u, row);
    if (!d.ok) throw forbidden(d.code, d.message);
    await this.verifiedStaff(row.granteeSub, brandOfJitRoles(row.requestedRoles));
    const note = body?.note != null ? String(body.note).trim().slice(0, 300) || null : null;
    const r = await this.prisma.controlCenterJitGrant.updateMany({
      where: { id, status: 'PENDING_APPROVAL', revokedAt: null, expiresAt: { gt: now } },
      data: { status: 'APPROVED', approvedBy: u.sub, approvedAt: now, grantedBy: u.sub, decisionNote: note, expiresAt: new Date(now.getTime() + JIT_DECISION_WINDOW_MS) },
    });
    if (!r.count) throw conflict('JIT_NOT_PENDING', 'The request changed meanwhile');
    await this.audit(u.sub, 'internal.jit_approved', id, { granteeSub: row.granteeSub, requestedBy: row.requestedBy, roles: row.requestedRoles });
    return this.view(await this.load(id));
  }

  async reject(u: AuthUser, id: string, body: Record<string, unknown>) {
    if (!isControlCenterBreakGlass(u.roles)) throw forbidden('FORBIDDEN', 'Only a platform owner rejects JIT requests');
    const note = String(body?.note ?? body?.reason ?? '').trim().slice(0, 300);
    if (note.length < 3) throw badRequest('REASON_REQUIRED', 'A note of at least 3 characters is required');
    const row = await this.load(id);
    if (u.sub === (row.requestedBy ?? row.grantedBy)) throw forbidden('USE_CANCEL', 'Withdraw your own request with cancel');
    const now = new Date();
    const r = await this.prisma.controlCenterJitGrant.updateMany({
      where: { id, status: 'PENDING_APPROVAL', revokedAt: null },
      data: { status: 'REJECTED', rejectedBy: u.sub, rejectedAt: now, decisionNote: note, revokedAt: now, revokedBy: u.sub },
    });
    if (!r.count) throw conflict('JIT_NOT_PENDING', 'Only a pending request can be rejected', { status: effectiveJitStatus(row, now) });
    await this.audit(u.sub, 'internal.jit_rejected', id, { granteeSub: row.granteeSub, requestedBy: row.requestedBy, roles: row.requestedRoles });
    return this.view(await this.load(id));
  }

  async cancel(u: AuthUser, id: string) {
    const row = await this.load(id);
    if (u.sub !== row.granteeSub && u.sub !== row.requestedBy) throw forbidden('FORBIDDEN', 'Only the requester or the grantee cancels a request');
    const now = new Date();
    const r = await this.prisma.controlCenterJitGrant.updateMany({
      where: { id, status: { in: ['PENDING_APPROVAL', 'APPROVED'] }, revokedAt: null },
      data: { status: 'CANCELLED', revokedAt: now, revokedBy: u.sub },
    });
    if (!r.count) throw conflict('JIT_NOT_CANCELLABLE', 'Only a pending or approved request can be cancelled; revoke an active grant', { status: effectiveJitStatus(row, now) });
    await this.audit(u.sub, 'internal.jit_cancelled', id, { granteeSub: row.granteeSub, roles: row.requestedRoles });
    return this.view(await this.load(id));
  }

  /** The grantee turns an approval into a live, time-boxed elevation (route requires a fresh MFA step-up). */
  async activate(u: AuthUser, id: string) {
    const row = await this.load(id);
    if (u.sub !== row.granteeSub) throw forbidden('FORBIDDEN', 'Only the grantee activates an approved elevation');
    const now = new Date();
    if (effectiveJitStatus(row, now) !== 'APPROVED') throw conflict('JIT_NOT_APPROVED', 'Only an approved, unexpired request can be activated', { status: effectiveJitStatus(row, now) });
    if (!mayCarryJit(u.roles, isInternal)) throw forbidden('JIT_NOT_CARRIABLE', 'This sign-in holds no internal role, so it cannot carry an elevation');
    await this.verifiedStaff(row.granteeSub, brandOfJitRoles(row.requestedRoles));
    const ttl = row.ttlMinutes ?? 60;
    const expiresAt = new Date(now.getTime() + ttl * 60_000);
    const r = await this.prisma.controlCenterJitGrant.updateMany({
      where: { id, status: 'APPROVED', revokedAt: null, expiresAt: { gt: now } },
      data: { status: 'ACTIVE', grantedRoles: row.requestedRoles, activatedAt: now, expiresAt },
    });
    if (!r.count) throw conflict('JIT_NOT_APPROVED', 'The request changed meanwhile');
    this.cache.invalidate(row.granteeSub);
    await this.audit(u.sub, 'internal.jit_activated', id, { roles: row.requestedRoles, ttlMinutes: ttl, approvedBy: row.approvedBy, expiresAt: expiresAt.toISOString() });
    return this.view(await this.load(id));
  }

  /** Break-glass revokes any open grant; a grantee may always give up their own elevation. Idempotent on closed rows. */
  async revoke(u: AuthUser, id: string, body: Record<string, unknown>) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 3) throw badRequest('REASON_REQUIRED', 'reason required');
    const row = await this.load(id);
    if (!isControlCenterBreakGlass(u.roles) && u.sub !== row.granteeSub) throw forbidden('FORBIDDEN', 'Only a platform owner or the grantee revokes an elevation');
    const now = new Date();
    if (!(JIT_OPEN_STATUSES as readonly string[]).includes(effectiveJitStatus(row, now))) return this.view(row, now);
    await this.prisma.controlCenterJitGrant.updateMany({
      where: { id, status: { in: OPEN }, revokedAt: null },
      data: { status: 'REVOKED', revokedAt: now, revokedBy: u.sub, revokeReason: reason },
    });
    this.cache.invalidate(row.granteeSub);
    await this.audit(u.sub, 'internal.jit_revoked', id, { granteeSub: row.granteeSub, reason, previousStatus: row.status });
    return this.view(await this.load(id));
  }

  /** Offboarding / seat reassignment: closes every open request and grant of a person. Returns how many rows were closed. */
  async revokeAllForGrantee(actor: string, granteeSub: string, reason: string): Promise<number> {
    if (!granteeSub) return 0;
    const now = new Date();
    const r = await this.prisma.controlCenterJitGrant.updateMany({
      where: { granteeSub, status: { in: OPEN }, revokedAt: null },
      data: { status: 'REVOKED', revokedAt: now, revokedBy: actor, revokeReason: reason.slice(0, 300) },
    });
    this.cache.invalidate(granteeSub);
    if (r.count) await this.audit(actor, 'internal.jit_revoked_all', null, { granteeSub, count: r.count, reason: reason.slice(0, 300) });
    return r.count;
  }

  /**
   * Effective JIT roles for one authenticated request. Admin principals only (patients and clinicians never reach the table),
   * ACTIVE rows only, filtered by scope, cached for at most `cache.ttlMs`. Fails closed (no JIT) when the table is unreachable.
   */
  async resolveJitRoles(sub: string, tokenRoles: readonly string[], ctx: JitRequestContext = {}): Promise<string[]> {
    if (!sub || !mayCarryJit(tokenRoles, isInternal)) return [];
    let rows = this.cache.get(sub);
    if (!rows) {
      try {
        rows = await this.prisma.controlCenterJitGrant.findMany({
          where: { granteeSub: sub, status: 'ACTIVE', revokedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true, grantedRoles: true, expiresAt: true, scopeProduct: true, scopeMarket: true, scopeVertical: true, scopeOrgId: true },
          take: 20,
        });
      } catch {
        return [];
      }
      this.cache.set(sub, rows);
    }
    return [...new Set(rows.filter((g) => grantAppliesTo(g, ctx)).flatMap((g) => g.grantedRoles))];
  }
}
