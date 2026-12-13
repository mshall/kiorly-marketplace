import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { badRequest, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { canAccessWorkspace } from '../auth/auth-public';
import { assertControlCenterCapability } from './control-center-enablement-guard';
import { isControlCenterBreakGlass } from './control-center-migration';
import { allowedMarketsForRoles, assertNotSelfJitGrant, planJitRoles, simulateCommercial, type CommercialSimInput } from './control-center-p12';
import {
  assertTicketInScope,
  parseTicketProductScope,
  supportTicketFreeTextBlocked,
  supportTicketFreeTextWarnings,
  ticketScopeFor,
  ticketScopeWhere,
  type TicketProductScope,
} from './control-center-tickets';
import {
  CC_AUDIT_RESOURCES,
  eventVisibleToCaller,
  normalizeAuditCenterFilters,
  projectAuditEvent,
  type AuditCenterFilters,
} from './control-center-audit-center';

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

  /**
   * List support tickets scoped by the caller's product scopes + authorized markets.
   * Status / productScope query params only narrow within that scope — never expand it.
   */
  async listTickets(u: AuthUser, status?: string, productScopeQ?: string) {
    const scope = ticketScopeFor(u);
    const where: Record<string, unknown> = { ...ticketScopeWhere(scope) };
    if (status && TICKET_STATUSES.has(status)) where.status = status;
    if (productScopeQ) {
      const ps = parseTicketProductScope(productScopeQ, scope.productScopes);
      if (!ps) throw forbidden('FORBIDDEN_PRODUCT_SCOPE', 'Product scope not allowed for this principal', {
        productScope: productScopeQ,
        allowed: scope.productScopes,
      });
      where.productScope = ps;
    }
    const rows = await this.prisma.controlCenterSupportTicket.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    await this.audit(u, 'internal.support_tickets_listed', null, {
      count: rows.length,
      status: status ?? null,
      productScope: productScopeQ ?? null,
      productScopes: scope.productScopes,
      markets: scope.markets,
    });
    return rows;
  }

  /** Open/in-progress count for approvals inbox — same scope as listTickets. */
  async countOpenTickets(u: AuthUser): Promise<number> {
    const scope = ticketScopeFor(u);
    return this.prisma.controlCenterSupportTicket.count({
      where: {
        ...ticketScopeWhere(scope),
        status: { in: ['OPEN', 'IN_PROGRESS'] },
      },
    });
  }

  async createTicket(u: AuthUser, body: Record<string, unknown>) {
    assertControlCenterCapability('adminWrites');
    const scope = ticketScopeFor(u);
    if (!scope.productScopes.length) {
      throw forbidden('FORBIDDEN_PRODUCT_SCOPE', 'No support-ticket product scope for this principal', { allowed: [] });
    }
    const subject = String(body?.subject ?? '').trim().slice(0, 200);
    if (subject.length < 3) throw badRequest('SUBJECT_REQUIRED', 'subject of at least 3 characters is required');
    const priority = String(body?.priority ?? 'NORMAL').toUpperCase();
    if (!TICKET_PRIORITIES.has(priority)) throw badRequest('PRIORITY_INVALID', 'priority must be LOW, NORMAL or HIGH');
    const market = String(body?.market ?? 'EG').toUpperCase();
    if (!scope.markets.includes(market)) {
      throw forbidden('FORBIDDEN_COUNTRY', 'Market not allowed for this principal', { market, allowed: scope.markets });
    }
    let productScope: TicketProductScope;
    if (body?.productScope !== undefined && body?.productScope !== null && String(body.productScope).trim() !== '') {
      const parsed = parseTicketProductScope(body.productScope, scope.productScopes);
      if (!parsed) {
        throw forbidden('FORBIDDEN_PRODUCT_SCOPE', 'Product scope not allowed for this principal', {
          productScope: body.productScope,
          allowed: scope.productScopes,
        });
      }
      productScope = parsed;
    } else if (scope.productScopes.length === 1) {
      productScope = scope.productScopes[0]!;
    } else {
      throw badRequest('PRODUCT_SCOPE_REQUIRED', 'productScope is required when the principal holds more than one product scope', {
        allowed: scope.productScopes,
      });
    }
    const refRaw = typeof body?.ref === 'string' ? body.ref.trim() : '';
    const ref = refRaw || null;
    if (ref && !/^[A-Za-z0-9_-]{4,64}$/.test(ref)) throw badRequest('REF_INVALID', 'ref must be a masked lookup reference');
    const note = body?.note != null ? String(body.note).slice(0, 1000) : null;
    const organizationId =
      typeof body?.organizationId === 'string' && body.organizationId.trim()
        ? body.organizationId.trim().slice(0, 64)
        : null;
    const tenantId =
      typeof body?.tenantId === 'string' && body.tenantId.trim()
        ? body.tenantId.trim().slice(0, 64)
        : null;
    if (tenantId && productScope !== 'business') {
      throw badRequest('TENANT_SCOPE', 'tenantId is only valid for business productScope tickets');
    }
    // R-10: scope first, registry second. An org/tenant-restricted seat gets the same 403 for an out-of-scope id whether or not
    // it exists, so the registry lookup cannot be used as an existence oracle. Only ids inside the seat's own scope (or any id
    // for an unrestricted seat) reach the spoof check against MasterOrganization / Provider.tenantId.
    if (organizationId && scope.organizationIds?.length && !scope.organizationIds.includes(organizationId)) {
      throw forbidden('FORBIDDEN_ORGANIZATION', 'Organization not allowed for this principal', {
        organizationId,
        allowed: scope.organizationIds,
      });
    }
    if (tenantId && scope.tenantIds?.length && !scope.tenantIds.includes(tenantId)) {
      throw forbidden('FORBIDDEN_TENANT', 'Tenant not allowed for this principal', {
        tenantId,
        allowed: scope.tenantIds,
      });
    }
    if (organizationId) {
      const org = await this.prisma.masterOrganization.findUnique({
        where: { id: organizationId },
        select: { id: true },
      });
      if (!org) {
        throw badRequest('ORG_UNKNOWN', 'organizationId is not a known MasterOrganization', { organizationId });
      }
    }
    if (tenantId) {
      const listing = await this.prisma.provider.findFirst({
        where: { tenantId },
        select: { id: true },
      });
      if (!listing) {
        throw badRequest('TENANT_UNKNOWN', 'tenantId is not a known Provider.tenantId', { tenantId });
      }
    }
    const freeTextWarnings = supportTicketFreeTextWarnings(subject, note);
    if (supportTicketFreeTextBlocked(subject, note)) {
      await this.audit(u, 'internal.support_ticket_free_text_blocked', null, {
        market,
        productScope,
        freeTextWarnings,
      });
      throw badRequest('FREE_TEXT_SENSITIVE', 'Free text looks sensitive — use masked refs; do not paste phones, emails or clinical content', {
        freeTextWarnings,
      });
    }
    const row = await this.prisma.controlCenterSupportTicket.create({
      data: {
        subject,
        ref,
        priority,
        market,
        productScope,
        organizationId,
        tenantId,
        createdBy: u.sub,
        note,
      },
    });
    await this.audit(u, 'internal.support_ticket_created', row.id, {
      market,
      productScope,
      priority,
      ref,
      organizationId,
      tenantId,
      freeTextWarnings,
    });
    return { ...row, freeTextWarnings };
  }

  async patchTicket(u: AuthUser, id: string, body: Record<string, unknown>) {
    assertControlCenterCapability('adminWrites');
    const scope = ticketScopeFor(u);
    const row = await this.prisma.controlCenterSupportTicket.findUnique({ where: { id } });
    // Out-of-scope → 404 (do not leak existence across product/country/org/tenant boundaries).
    if (!row || !assertTicketInScope(scope, row)) {
      await this.audit(u, 'internal.support_ticket_denied', id.slice(0, 64), {
        productScopes: scope.productScopes,
        markets: scope.markets,
        organizationIds: scope.organizationIds ?? [],
        tenantIds: scope.tenantIds ?? [],
      });
      throw notFound('TICKET_NOT_FOUND', 'Not found');
    }
    // Ownership fields are immutable after create (prevents scope expansion via patch).
    if (body?.productScope !== undefined || body?.market !== undefined || body?.organizationId !== undefined || body?.tenantId !== undefined) {
      throw badRequest('SCOPE_IMMUTABLE', 'productScope, market, organizationId and tenantId cannot be changed after create');
    }
    const data: { status?: string; note?: string | null; assigneeSub?: string | null; resolvedAt?: Date | null } = {};
    if (body?.status !== undefined) {
      const status = String(body.status).toUpperCase();
      if (!TICKET_STATUSES.has(status)) throw badRequest('STATUS_INVALID', 'status must be OPEN, IN_PROGRESS, RESOLVED or CLOSED');
      data.status = status;
      data.resolvedAt = status === 'RESOLVED' || status === 'CLOSED' ? new Date() : null;
    }
    let freeTextWarnings: string[] = [];
    if (body?.note !== undefined) {
      data.note = body.note == null ? null : String(body.note).slice(0, 1000);
      freeTextWarnings = supportTicketFreeTextWarnings(row.subject, data.note);
      if (supportTicketFreeTextBlocked(row.subject, data.note)) {
        await this.audit(u, 'internal.support_ticket_free_text_blocked', id, {
          productScope: row.productScope,
          market: row.market,
          freeTextWarnings,
        });
        throw badRequest('FREE_TEXT_SENSITIVE', 'Free text looks sensitive — use masked refs; do not paste phones, emails or clinical content', {
          freeTextWarnings,
        });
      }
    }
    if (body?.assigneeSub !== undefined) {
      data.assigneeSub = body.assigneeSub == null ? null : String(body.assigneeSub).trim().slice(0, 128) || null;
      if (data.assigneeSub) await this.assertAssigneeInScope(u, row, data.assigneeSub);
    }
    const out = await this.prisma.controlCenterSupportTicket.update({ where: { id }, data });
    await this.audit(u, 'internal.support_ticket_updated', id, {
      status: out.status,
      productScope: out.productScope,
      market: out.market,
      freeTextWarnings,
    });
    return { ...out, freeTextWarnings };
  }

  /** The assignee's roles come from the staff directory / signed-in contacts (DB), never from the request. */
  private async assertAssigneeInScope(u: AuthUser, row: { productScope: string; market: string }, assigneeSub: string): Promise<void> {
    if (assigneeSub === u.sub) return;
    const staff = await this.prisma.internalStaffMember.findFirst({ where: { passportSub: assigneeSub, status: 'ACTIVE' }, select: { roles: true } });
    const contact = staff ? null : await this.prisma.opsStaffContact.findUnique({ where: { sub: assigneeSub }, select: { roles: true } });
    const roles = staff?.roles ?? contact?.roles ?? [];
    if (!roles.length || !assertTicketInScope(ticketScopeFor(roles), row)) {
      throw badRequest('ASSIGNEE_OUT_OF_SCOPE', 'The assignee does not hold a support role for this product and country', {
        productScope: row.productScope,
        market: row.market,
      });
    }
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
    assertControlCenterCapability('elevation');
    if (!isControlCenterBreakGlass(u.roles)) throw forbidden('FORBIDDEN', 'Only platform owner / legacy super admin grants JIT elevation');
    const granteeSub = String(body?.granteeSub ?? '').trim();
    if (!granteeSub) throw badRequest('GRANTEE_REQUIRED', 'granteeSub is required');
    const self = assertNotSelfJitGrant(u.sub, granteeSub);
    if (!self.ok) throw forbidden(self.code, self.message);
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
    // SIMULATED-only: does not require financialMutations (that switch freezes live writers only).
    // Nested saas / marketplace blocks preferred; legacy flat fields for older clients.
    // Never writes prices, commissions, subscriptions, or ledgers.
    const input: CommercialSimInput = {
      currency: typeof body?.currency === 'string' ? body.currency : undefined,
      currentMrrMinor: body?.currentMrrMinor != null ? Number(body.currentMrrMinor) : undefined,
      proposedMrrMinor: body?.proposedMrrMinor != null ? Number(body.proposedMrrMinor) : undefined,
      commissionBps: body?.commissionBps != null ? Number(body.commissionBps) : undefined,
      bookingsPerMonth: body?.bookingsPerMonth != null ? Number(body.bookingsPerMonth) : undefined,
      saas: body?.saas && typeof body.saas === 'object' && !Array.isArray(body.saas)
        ? (body.saas as CommercialSimInput['saas'])
        : undefined,
      marketplace: body?.marketplace && typeof body.marketplace === 'object' && !Array.isArray(body.marketplace)
        ? (body.marketplace as CommercialSimInput['marketplace'])
        : undefined,
    };
    const out = simulateCommercial(input);
    void this.audit(u, 'internal.commercial_simulate', null, {
      mode: out.mode,
      currency: out.currency,
      deltaMrrMinor: out.deltaMrrMinor,
      estimatedCommissionMinor: out.estimatedCommissionMinor,
    });
    return out;
  }

  /**
   * Gate for live Control Center financial writers (plans/pricing/commission mutations under CC).
   * Call before any non-simulate commercial write; commercialSimulate must not use this.
   */
  assertFinancialMutationsAllowed(): void {
    assertControlCenterCapability('financialMutations');
  }

  /**
   * R-13: gated stub for a future live commercial writer under `/control-center/commercial/*`.
   * Proves FINANCIAL_MUTATIONS kill switch without inventing ledger writes or touching Gate D.
   */
  commercialApplyStub(u: AuthUser) {
    this.assertFinancialMutationsAllowed();
    void this.audit(u, 'internal.commercial_apply_stub', null, { applied: false, mode: 'gated-stub' });
    return {
      applied: false as const,
      mode: 'gated-stub' as const,
      reason: 'No live Control Center commercial writer yet — financialMutations gate exercised only',
    };
  }

  /**
   * Unified Audit Center: list/search existing AuditLog rows that are Control Center-relevant.
   * Scoped by caller workspace + market; payloads are allow-list redacted (no PHI / clinical free text).
   */
  async searchAuditEvents(u: AuthUser, filters: AuditCenterFilters) {
    const f = normalizeAuditCenterFilters(filters);
    const workspaces = (['global', 'marketplace', 'business'] as const).filter((w) => canAccessWorkspace(u.roles, w));
    const markets = allowedMarketsForRoles(u.roles);

    const createdAt: { gte?: Date; lte?: Date } = {};
    if (f.from) createdAt.gte = f.from;
    if (f.to) createdAt.lte = f.to;

    const rows = await this.prisma.auditLog.findMany({
      where: {
        AND: [
          {
            OR: [
              { action: { startsWith: 'auth.denied.' } },
              { action: { startsWith: 'internal.' } },
              { action: { startsWith: 'audit.' } },
              { resource: { in: [...CC_AUDIT_RESOURCES] } },
            ],
          },
          ...(f.actionPrefix ? [{ action: { startsWith: f.actionPrefix } }] : []),
          ...(f.actor ? [{ actor: { contains: f.actor, mode: 'insensitive' as const } }] : []),
          ...(Object.keys(createdAt).length ? [{ createdAt }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      // Over-fetch then filter by scope so cross-product rows never leak.
      take: Math.min(500, f.take * 4),
    });

    const events = rows
      .filter((r) => eventVisibleToCaller(r, workspaces, markets))
      .slice(0, f.take)
      .map(projectAuditEvent);

    await this.audit(u, 'internal.audit_center_searched', null, {
      count: events.length,
      action: f.actionPrefix ?? null,
      actor: f.actor ?? null,
      markets,
      workspaces,
    });

    return {
      generatedAt: new Date().toISOString(),
      markets,
      workspaces,
      take: f.take,
      count: events.length,
      events,
      redacted: true as const,
    };
  }
}
