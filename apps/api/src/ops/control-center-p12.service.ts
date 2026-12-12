import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { badRequest, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { isControlCenterBreakGlass } from './control-center-migration';
import { allowedMarketsForRoles, planJitRoles, simulateCommercial } from './control-center-p12';

const TICKET_STATUSES = new Set(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']);
const TICKET_PRIORITIES = new Set(['LOW', 'NORMAL', 'HIGH']);

@Injectable()
export class ControlCenterP12Service {
  constructor(private readonly prisma: PrismaService) {}

  private audit(u: AuthUser, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: { actor: u.sub, action, resource: 'control-center', resourceId: resourceId ?? undefined, metadata: metadata as object },
    });
  }

  marketsOf(u: AuthUser) {
    return { allowedMarkets: allowedMarketsForRoles(u.roles), defaultMarket: 'EG', depth: 'P2-shell' as const };
  }

  async listTickets(u: AuthUser, status?: string) {
    const where: { status?: string } = {};
    if (status && TICKET_STATUSES.has(status)) where.status = status;
    const rows = await this.prisma.controlCenterSupportTicket.findMany({
      where, orderBy: { updatedAt: 'desc' }, take: 50,
    });
    await this.audit(u, 'internal.support_tickets_listed', null, { count: rows.length, status: status ?? null });
    return rows;
  }

  async createTicket(u: AuthUser, body: Record<string, unknown>) {
    const subject = String(body?.subject ?? '').trim().slice(0, 200);
    if (subject.length < 3) throw badRequest('SUBJECT_REQUIRED', 'subject of at least 3 characters is required');
    const priority = String(body?.priority ?? 'NORMAL').toUpperCase();
    if (!TICKET_PRIORITIES.has(priority)) throw badRequest('PRIORITY_INVALID', 'priority must be LOW, NORMAL or HIGH');
    const markets = allowedMarketsForRoles(u.roles);
    const market = String(body?.market ?? 'EG').toUpperCase();
    if (!markets.includes(market)) throw forbidden('FORBIDDEN_COUNTRY', 'Market not allowed for this principal', { market, allowed: markets });
    const refRaw = typeof body?.ref === 'string' ? body.ref.trim() : '';
    const ref = refRaw || null;
    if (ref && !/^[A-Za-z0-9_-]{4,64}$/.test(ref)) throw badRequest('REF_INVALID', 'ref must be a masked lookup reference');
    const note = body?.note != null ? String(body.note).slice(0, 1000) : null;
    const row = await this.prisma.controlCenterSupportTicket.create({
      data: { subject, ref, priority, market, createdBy: u.sub, note },
    });
    await this.audit(u, 'internal.support_ticket_created', row.id, { market, priority, ref });
    return row;
  }

  async patchTicket(u: AuthUser, id: string, body: Record<string, unknown>) {
    const row = await this.prisma.controlCenterSupportTicket.findUnique({ where: { id } });
    if (!row) throw notFound('TICKET_NOT_FOUND', 'Not found');
    const data: { status?: string; note?: string | null; assigneeSub?: string | null; resolvedAt?: Date | null } = {};
    if (body?.status !== undefined) {
      const status = String(body.status).toUpperCase();
      if (!TICKET_STATUSES.has(status)) throw badRequest('STATUS_INVALID', 'status must be OPEN, IN_PROGRESS, RESOLVED or CLOSED');
      data.status = status;
      data.resolvedAt = status === 'RESOLVED' || status === 'CLOSED' ? new Date() : null;
    }
    if (body?.note !== undefined) data.note = body.note == null ? null : String(body.note).slice(0, 1000);
    if (body?.assigneeSub !== undefined) {
      data.assigneeSub = body.assigneeSub == null ? null : String(body.assigneeSub).trim() || null;
    }
    const out = await this.prisma.controlCenterSupportTicket.update({ where: { id }, data });
    await this.audit(u, 'internal.support_ticket_updated', id, { status: out.status });
    return out;
  }

  async activeJitRoles(sub: string): Promise<string[]> {
    const now = new Date();
    const rows = await this.prisma.controlCenterJitGrant.findMany({
      where: { granteeSub: sub, revokedAt: null, expiresAt: { gt: now } },
      select: { grantedRoles: true },
      take: 20,
    });
    return [...new Set(rows.flatMap((r) => r.grantedRoles))];
  }

  async listJit(u: AuthUser) {
    if (!isControlCenterBreakGlass(u.roles)) throw forbidden('FORBIDDEN', 'Only platform owner / legacy super admin lists JIT grants');
    const rows = await this.prisma.controlCenterJitGrant.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return rows;
  }

  async grantJit(u: AuthUser, body: Record<string, unknown>) {
    if (!isControlCenterBreakGlass(u.roles)) throw forbidden('FORBIDDEN', 'Only platform owner / legacy super admin grants JIT elevation');
    const granteeSub = String(body?.granteeSub ?? '').trim();
    if (!granteeSub) throw badRequest('GRANTEE_REQUIRED', 'granteeSub is required');
    if (granteeSub === u.sub) throw forbidden('SELF_JIT', 'You cannot JIT-elevate yourself');
    const rolesIn = Array.isArray(body?.roles) ? body.roles.map(String) : [];
    const plan = planJitRoles(rolesIn);
    if ('invalid' in plan) throw badRequest('ROLE_INVALID', 'JIT roles invalid', { invalid: plan.invalid });
    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 3 || reason.length > 300) throw badRequest('REASON_REQUIRED', 'reason of 3 to 300 characters is required');
    const ttl = Math.min(24 * 60, Math.max(5, Number(body?.ttlMinutes ?? 60) || 60));
    const expiresAt = new Date(Date.now() + ttl * 60_000);
    const row = await this.prisma.controlCenterJitGrant.create({
      data: { granteeSub, grantedRoles: plan.roles, reason, grantedBy: u.sub, expiresAt },
    });
    await this.audit(u, 'internal.jit_granted', row.id, { granteeSub, roles: plan.roles, ttlMinutes: ttl });
    return row;
  }

  async revokeJit(u: AuthUser, id: string, body: Record<string, unknown>) {
    if (!isControlCenterBreakGlass(u.roles)) throw forbidden('FORBIDDEN', 'Only platform owner / legacy super admin revokes JIT');
    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 3) throw badRequest('REASON_REQUIRED', 'reason required');
    const row = await this.prisma.controlCenterJitGrant.findUnique({ where: { id } });
    if (!row) throw notFound('JIT_NOT_FOUND', 'Not found');
    if (row.revokedAt) return row;
    const out = await this.prisma.controlCenterJitGrant.update({
      where: { id },
      data: { revokedAt: new Date(), revokedBy: u.sub },
    });
    await this.audit(u, 'internal.jit_revoked', id, { granteeSub: row.granteeSub, reason });
    return out;
  }

  commercialSimulate(u: AuthUser, body: Record<string, unknown>) {
    const out = simulateCommercial({
      currentMrrMinor: Number(body?.currentMrrMinor ?? 0),
      proposedMrrMinor: Number(body?.proposedMrrMinor ?? 0),
      commissionBps: Number(body?.commissionBps ?? 0),
      bookingsPerMonth: Number(body?.bookingsPerMonth ?? 0),
    });
    void this.audit(u, 'internal.commercial_simulate', null, out as unknown as Record<string, unknown>);
    return out;
  }
}
