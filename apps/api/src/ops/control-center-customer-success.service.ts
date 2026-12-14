import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { ApiError, badRequest, forbidden, notFound } from '../common/errors';
import { newId } from '../common/ids';
import { PrismaService } from '../prisma/prisma.service';
import { healthScore } from '../provider-success/provider-success-public';
import { assignmentsFromLegacyRoles } from '../auth/assignments-public';
import { assertControlCenterCapability } from './control-center-enablement-guard';
import { allowedMarketsForAssignmentsEnv } from './ops-public';
import { assertTicketInScope, ownershipIdsFromAssignments, supportTicketFreeTextBlocked, supportTicketFreeTextWarnings, ticketScopeFor } from './control-center-tickets';
import {
  CS_OPEN_STATUSES, CS_REPORT_KINDS, CS_TASK_WRITE_ROLES, CS_THRESHOLDS, INDICATOR_CATALOGUE, MILESTONES, ORG_REF_RE,
  adoptionOf, buildReport, csCapabilities, customerSuccessDenial, filterRows, indicatorsFor, isOverdue, milestonesFor, onboardingProgress,
  orgRow, overallHealth, parseAccountPatch, parseNewTask, planTaskPatch, portfolioSummary, renewalsOf, sortRows, taskCounters, toCsv,
  type CsCapabilities, type CsOrgFacts, type CsReportKind, type RowFilter,
} from './control-center-customer-success';

const DAY = 86_400_000;
const ACTIVE_BOOKING = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'];
const EXCLUDED_APP = ['REJECTED', 'WITHDRAWN', 'EXPIRED'];
const OPEN_TICKET = ['OPEN', 'IN_PROGRESS'];
const CONNECTION_RANK: Record<string, number> = { LIVE: 0, APPROVED: 1, AWAITING_APPROVAL: 2, IN_REVIEW: 3, CHANGES_REQUESTED: 4, SUBMITTED: 5, PAUSED: 6 };
const MAX_ORGS = 2000;

type Scope = { markets: string[]; organizationIds: string[]; tenantIds: string[] };
type AppRecord = {
  verticals?: string[]; status?: string; lastActivityAt?: string; createdAt?: string;
  tasks?: Record<string, { mandatory?: boolean; status?: string }>;
  facts?: NonNullable<CsOrgFacts['application']>['facts'];
  history?: Array<{ at?: string; kind?: string; to?: string }>;
};

const stepsOf = (readiness: unknown): Array<{ key: string; status: string }> => {
  const s = (readiness as { steps?: unknown } | null)?.steps;
  return Array.isArray(s) ? s.filter((x): x is { key: string; status: string } => !!x && typeof x.key === 'string' && typeof x.status === 'string').slice(0, 60) : [];
};
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * Kiorly for Business Customer Success Center. Reads the existing systems of record (provider applications, partner connections, listings, bookings,
 * provider-success signals, support tickets, identity mappings) and keeps only Customer Success's own state (ownership, CS-recorded dates, tasks and
 * escalations). Every route is OFF until CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED=true; writes also honour the Control Center admin-writes kill switch.
 * Scope: Business product family, the caller's authorized markets and, when Passport sends structured assignments, their organisations / tenants.
 */
@Injectable()
export class ControlCenterCustomerSuccessService {
  constructor(private readonly prisma: PrismaService) {}

  private assertEnabled() {
    const d = customerSuccessDenial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  private caps(u: AuthUser, need: keyof CsCapabilities): CsCapabilities {
    const c = csCapabilities(u.roles);
    if (!c[need]) throw forbidden('FORBIDDEN_ROLE', 'Insufficient role for this Customer Success action', { capability: need });
    return c;
  }

  /**
   * SEC-03: markets from assignment-preserving helpers only — never
   * `allowedMarketsForRoles` (legacy flat-role market derivation / Cartesian risk).
   * Customer Success is Business-workspace only → product=business.
   */
  private scopeOf(u: AuthUser): Scope {
    const assignments = u.assignments ?? [];
    const own = ownershipIdsFromAssignments(assignments);
    return {
      markets: allowedMarketsForAssignmentsEnv(assignments, { product: 'business' }),
      organizationIds: own.organizationIds,
      tenantIds: own.tenantIds,
    };
  }

  private audit(u: AuthUser, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({ data: { actor: u.sub, action, resource: 'customer-success', resourceId: resourceId ?? undefined, metadata: metadata as object } });
  }

  /** Facts per in-scope organisation. With `only`, the result is that one organisation or empty (unknown or out of scope look the same). */
  private async loadFacts(scope: Scope, now: Date, only?: string): Promise<CsOrgFacts[]> {
    const byOrg = only ? { orgRef: only } : {};
    const [apps, conns, accounts] = await Promise.all([
      this.prisma.providerApplication.findMany({ where: byOrg, select: { id: true, orgRef: true, countryCode: true, status: true, createdAt: true, record: true }, orderBy: { createdAt: 'desc' }, take: 5000 }),
      this.prisma.partnerConnection.findMany({ where: byOrg, select: { id: true, kind: true, orgRef: true, name: true, nameAr: true, market: true, status: true, approvedAt: true, liveAt: true, readiness: true, updatedAt: true } }),
      this.prisma.customerSuccessAccount.findMany({ where: byOrg }),
    ]);
    const appOf = new Map<string, (typeof apps)[number]>();
    for (const a of apps) if (!appOf.has(a.orgRef)) appOf.set(a.orgRef, a);
    const connOf = new Map<string, (typeof conns)[number]>();
    for (const c of conns) {
      if (c.status === 'REJECTED') continue;
      const cur = connOf.get(c.orgRef);
      if (!cur || (CONNECTION_RANK[c.status] ?? 9) < (CONNECTION_RANK[cur.status] ?? 9)) connOf.set(c.orgRef, c);
    }
    const accountOf = new Map(accounts.map((a) => [a.orgRef, a]));
    const universe = new Set<string>([...[...appOf.values()].filter((a) => !EXCLUDED_APP.includes(a.status)).map((a) => a.orgRef), ...connOf.keys(), ...accountOf.keys()]);
    const marketOf = (o: string) => (connOf.get(o)?.market ?? appOf.get(o)?.countryCode ?? accountOf.get(o)?.market ?? 'EG').toUpperCase();
    let orgRefs = [...universe].filter((o) => scope.markets.includes(marketOf(o)));
    if (scope.tenantIds.length) orgRefs = orgRefs.filter((o) => scope.tenantIds.includes(o));
    const mappings = orgRefs.length ? await this.prisma.identityMapping.findMany({ where: { entityType: 'ORGANIZATION', status: 'ACTIVE', localId: { in: orgRefs } }, select: { localId: true, canonicalId: true } }) : [];
    const canonicalOf = new Map<string, string>();
    for (const m of mappings) if (!canonicalOf.has(m.localId)) canonicalOf.set(m.localId, m.canonicalId);
    if (scope.organizationIds.length) orgRefs = orgRefs.filter((o) => scope.organizationIds.includes(canonicalOf.get(o) ?? ''));
    orgRefs = orgRefs.sort().slice(0, MAX_ORGS);
    if (!orgRefs.length) return [];

    const canonicalIds = [...new Set(orgRefs.map((o) => canonicalOf.get(o)).filter((x): x is string => !!x))];
    const since = new Date(now.getTime() - CS_THRESHOLDS.adoptionWindowDays * DAY);
    const [listings, bookings, firstBookings, signals, evaluated, tickets, tasks, orgs] = await Promise.all([
      this.prisma.provider.groupBy({ by: ['tenantId', 'status'], where: { tenantId: { in: orgRefs }, status: { in: ['LIVE', 'PAUSED'] } }, _count: { _all: true } }),
      this.prisma.bookingIntent.groupBy({ by: ['tenantId'], where: { tenantId: { in: orgRefs }, status: { in: ACTIVE_BOOKING }, createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.bookingIntent.groupBy({ by: ['tenantId'], where: { tenantId: { in: orgRefs }, status: { in: ACTIVE_BOOKING } }, _min: { createdAt: true } }),
      this.prisma.providerSuccessSignal.findMany({ where: { orgRef: { in: orgRefs }, resolvedAt: null }, select: { orgRef: true, signal: true } }),
      this.prisma.auditLog.findFirst({ where: { action: 'provider_success.evaluate' }, select: { id: true } }),
      this.prisma.controlCenterSupportTicket.findMany({
        where: { productScope: 'business', status: { in: OPEN_TICKET }, OR: [{ tenantId: { in: orgRefs } }, ...(canonicalIds.length ? [{ organizationId: { in: canonicalIds } }] : [])] },
        select: { tenantId: true, organizationId: true, priority: true },
      }),
      this.prisma.customerSuccessTask.findMany({ where: { orgRef: { in: orgRefs }, status: { in: [...CS_OPEN_STATUSES] } }, select: { orgRef: true, kind: true, status: true, priority: true, dueAt: true } }),
      canonicalIds.length ? this.prisma.masterOrganization.findMany({ where: { id: { in: canonicalIds } }, select: { id: true, legalName: true, legalNameAr: true } }) : Promise.resolve([]),
    ]);
    const orgName = new Map(orgs.map((o) => [o.id, o]));
    const listingOf = (o: string) => ({
      live: listings.filter((l) => l.tenantId === o && l.status === 'LIVE').reduce((s, l) => s + l._count._all, 0),
      paused: listings.filter((l) => l.tenantId === o && l.status === 'PAUSED').reduce((s, l) => s + l._count._all, 0),
    });
    const bookingsOf = new Map(bookings.map((b) => [b.tenantId, b._count._all]));
    const firstOf = new Map(firstBookings.map((b) => [b.tenantId, b._min.createdAt]));

    return orgRefs.map((orgRef): CsOrgFacts => {
      const a = appOf.get(orgRef); const c = connOf.get(orgRef); const acc = accountOf.get(orgRef); const canonical = canonicalOf.get(orgRef) ?? null;
      const rec = (a?.record ?? {}) as AppRecord;
      const mandatory = Object.values(rec.tasks ?? {}).filter((t) => t && t.mandatory);
      const hist = Array.isArray(rec.history) ? rec.history : [];
      const firstTo = (to: string) => hist.find((h) => h?.kind === 'APPLICATION' && h.to === to)?.at ?? null;
      const steps = stepsOf(c?.readiness);
      const open = signals.filter((s) => s.orgRef === orgRef).map((s) => s.signal);
      const mine = tickets.filter((t) => t.tenantId === orgRef || (!!canonical && t.organizationId === canonical));
      const legal = canonical ? orgName.get(canonical) : undefined;
      return {
        orgRef, market: marketOf(orgRef), product: c?.kind ?? rec.verticals?.[0] ?? null,
        name: c?.name ?? legal?.legalName ?? null, nameAr: c?.nameAr ?? legal?.legalNameAr ?? null, canonicalOrgId: canonical,
        application: a ? {
          id: a.id, status: a.status, createdAt: a.createdAt.toISOString(), lastActivityAt: rec.lastActivityAt ?? null,
          mandatoryTotal: mandatory.length, mandatoryVerified: mandatory.filter((t) => t.status === 'VERIFIED').length,
          facts: rec.facts ?? {}, submittedAt: firstTo('SUBMITTED'), activatedAt: firstTo('ACTIVATED'),
        } : null,
        connection: c ? { id: c.id, kind: c.kind, status: c.status, approvedAt: iso(c.approvedAt), liveAt: iso(c.liveAt), stepsDone: steps.filter((s) => ['done', 'DONE', 'skipped'].includes(s.status)).length, stepsTotal: steps.length } : null,
        listings: listingOf(orgRef),
        bookingsInWindow: bookingsOf.get(orgRef) ?? 0,
        firstBookingAt: iso(firstOf.get(orgRef) ?? null),
        openSignals: [...new Set(open)],
        activationScore: evaluated ? healthScore(open.map((signal) => ({ signal }))) : null,
        support: { open: mine.length, high: mine.filter((t) => t.priority === 'HIGH').length },
        tasks: taskCounters(tasks.filter((t) => t.orgRef === orgRef), now),
        account: acc ? { ownerSub: acc.ownerSub, renewalDueAt: iso(acc.renewalDueAt), trialEndsAt: iso(acc.trialEndsAt), revision: acc.revision } : null,
      };
    });
  }

  private async factsForOrg(u: AuthUser, orgRef: string, now: Date): Promise<CsOrgFacts> {
    if (!ORG_REF_RE.test(orgRef)) throw badRequest('ORG_REF_INVALID', 'orgRef is invalid');
    const [f] = await this.loadFacts(this.scopeOf(u), now, orgRef);
    if (!f) {
      await this.audit(u, 'customer_success.access_denied', orgRef, { reason: 'ORG_NOT_IN_SCOPE' });
      throw notFound('ORG_NOT_FOUND', 'No Business organisation with this reference in your scope');
    }
    return f;
  }

  /** The assignee / owner must be the caller or a staff member whose directory roles can work CS tasks in the organisation's market. */
  private async assertCsStaff(u: AuthUser, sub: string, market: string, code: 'ASSIGNEE_OUT_OF_SCOPE' | 'OWNER_OUT_OF_SCOPE') {
    if (sub === u.sub) return;
    const staff = await this.prisma.internalStaffMember.findFirst({ where: { passportSub: sub, status: 'ACTIVE' }, select: { roles: true } });
    const contact = staff ? null : await this.prisma.opsStaffContact.findUnique({ where: { sub }, select: { roles: true } });
    const roles = staff?.roles ?? contact?.roles ?? [];
    const markets = allowedMarketsForAssignmentsEnv(assignmentsFromLegacyRoles(roles), { product: 'business' });
    if (!roles.some((r) => CS_TASK_WRITE_ROLES.includes(r)) || !markets.includes(market)) {
      throw badRequest(code, 'This person does not hold a Customer Success role for this organisation\'s market', { sub });
    }
  }

  async overview(u: AuthUser, q: RowFilter & { limit?: string }, now = new Date()) {
    this.assertEnabled();
    const caps = this.caps(u, 'read');
    const all = (await this.loadFacts(this.scopeOf(u), now)).map((f) => orgRow(f, now));
    const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 500);
    const filtered = sortRows(filterRows(all, q, u.sub));
    await this.audit(u, 'customer_success.overview_viewed', null, { organisations: all.length, filtered: filtered.length, filters: { health: q.health ?? null, owner: q.owner ?? null, product: q.product ?? null, q: q.q ? true : null } });
    return {
      enabled: true, generatedAt: now.toISOString(), capabilities: caps,
      catalogue: INDICATOR_CATALOGUE, milestones: MILESTONES, thresholds: CS_THRESHOLDS, healthRule: 'worst status among applicable indicators; UNKNOWN and NOT_APPLICABLE are ignored; no weights',
      summary: portfolioSummary(all, u.sub),
      organisations: filtered.slice(0, limit), truncated: filtered.length > limit,
    };
  }

  async org(u: AuthUser, orgRef: string, now = new Date()) {
    this.assertEnabled();
    const caps = this.caps(u, 'read');
    const f = await this.factsForOrg(u, orgRef, now);
    const indicators = indicatorsFor(f, now);
    const tasks = await this.prisma.customerSuccessTask.findMany({ where: { orgRef: f.orgRef }, orderBy: [{ updatedAt: 'desc' }], take: 100 });
    await this.audit(u, 'customer_success.org_viewed', f.orgRef, { market: f.market });
    return {
      generatedAt: now.toISOString(), capabilities: caps,
      organisation: { orgRef: f.orgRef, name: f.name, nameAr: f.nameAr, product: f.product, market: f.market, canonicalOrgId: f.canonicalOrgId, applicationId: f.application?.id ?? null, partnerConnectionId: f.connection?.id ?? null },
      health: overallHealth(indicators), indicators,
      onboarding: onboardingProgress(f, now), milestones: milestonesFor(f), adoption: adoptionOf(f), renewals: renewalsOf(f, now),
      support: f.support,
      account: { ownerSub: f.account?.ownerSub ?? null, revision: f.account?.revision ?? null },
      tasks: tasks.map((t) => ({ ...t, overdue: isOverdue(t, now) })),
    };
  }

  async listTasks(u: AuthUser, q: { status?: string; kind?: string; assignee?: string; orgRef?: string }, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'read');
    const scope = this.scopeOf(u);
    const restricted = scope.organizationIds.length > 0 || scope.tenantIds.length > 0;
    const visible = restricted ? (await this.loadFacts(scope, now)).map((f) => f.orgRef) : null;
    const status = q.status === 'open' || !q.status ? { in: [...CS_OPEN_STATUSES] } : q.status === 'all' ? undefined : q.status.toUpperCase();
    const rows = await this.prisma.customerSuccessTask.findMany({
      where: {
        market: { in: scope.markets }, ...(visible ? { orgRef: { in: visible } } : {}),
        ...(q.orgRef ? { orgRef: q.orgRef } : {}), ...(status ? { status } : {}), ...(q.kind ? { kind: q.kind.toUpperCase() } : {}),
        ...(q.assignee === 'me' ? { assigneeSub: u.sub } : q.assignee === 'unassigned' ? { assigneeSub: null } : q.assignee ? { assigneeSub: q.assignee } : {}),
      },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }], take: 500,
    });
    return rows.map((t) => ({ ...t, overdue: isOverdue(t, now) }));
  }

  async createTask(u: AuthUser, body: Record<string, unknown>, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'writeTasks');
    assertControlCenterCapability('adminWrites');
    const parsed = parseNewTask(body ?? {}, now);
    if ('code' in parsed) throw badRequest(parsed.code, parsed.message);
    if (supportTicketFreeTextBlocked(parsed.title, null)) {
      const freeTextWarnings = supportTicketFreeTextWarnings(parsed.title, null);
      await this.audit(u, 'customer_success.free_text_blocked', parsed.orgRef, { freeTextWarnings });
      throw badRequest('FREE_TEXT_SENSITIVE', 'The title looks sensitive — do not paste phones, emails or clinical content', { freeTextWarnings });
    }
    const f = await this.factsForOrg(u, parsed.orgRef, now);
    if (parsed.supportTicketId) {
      const t = await this.prisma.controlCenterSupportTicket.findUnique({ where: { id: parsed.supportTicketId }, select: { productScope: true, market: true, organizationId: true, tenantId: true } });
      if (!t || t.productScope !== 'business' || !assertTicketInScope(ticketScopeFor(u), t)) throw badRequest('SUPPORT_TICKET_UNKNOWN', 'No Business support ticket with this id in your scope');
    }
    if (parsed.assigneeSub) await this.assertCsStaff(u, parsed.assigneeSub, f.market, 'ASSIGNEE_OUT_OF_SCOPE');
    const row = await this.prisma.customerSuccessTask.create({
      data: {
        id: newId('kx_cst'), orgRef: f.orgRef, market: f.market, kind: parsed.kind, category: parsed.category, title: parsed.title, priority: parsed.priority,
        escalationLevel: parsed.escalationLevel, escalationReason: parsed.escalationReason, supportTicketId: parsed.supportTicketId, assigneeSub: parsed.assigneeSub,
        dueAt: parsed.dueAt, createdBy: u.sub, updatedBy: u.sub,
      },
    });
    await this.audit(u, parsed.kind === 'ESCALATION' ? 'customer_success.escalation_created' : 'customer_success.task_created', row.id, {
      orgRef: row.orgRef, market: row.market, category: row.category, priority: row.priority, escalationLevel: row.escalationLevel, escalationReason: row.escalationReason, assigned: !!row.assigneeSub,
    });
    return { ...row, overdue: isOverdue(row, now) };
  }

  async patchTask(u: AuthUser, id: string, body: Record<string, unknown>, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'writeTasks');
    assertControlCenterCapability('adminWrites');
    const row = await this.prisma.customerSuccessTask.findUnique({ where: { id } });
    const scope = this.scopeOf(u);
    const inScope = !!row && scope.markets.includes(row.market) && (!(scope.organizationIds.length || scope.tenantIds.length) || (await this.loadFacts(scope, now, row.orgRef)).length > 0);
    if (!row || !inScope) {
      await this.audit(u, 'customer_success.access_denied', id, { reason: 'TASK_NOT_IN_SCOPE' });
      throw notFound('TASK_NOT_FOUND', 'No Customer Success task with this id in your scope');
    }
    const plan = planTaskPatch(row, body ?? {}, now);
    if ('code' in plan) throw new ApiError(plan.status ?? 400, plan.code, plan.message, { revision: row.revision });
    if (plan.patch.assigneeSub) await this.assertCsStaff(u, plan.patch.assigneeSub, row.market, 'ASSIGNEE_OUT_OF_SCOPE');
    const res = await this.prisma.customerSuccessTask.updateMany({ where: { id, revision: row.revision }, data: { ...plan.patch, updatedBy: u.sub, revision: { increment: 1 } } });
    if (res.count !== 1) throw new ApiError(409, 'REVISION_CONFLICT', 'The task changed since you loaded it; reload and retry');
    const out = await this.prisma.customerSuccessTask.findUniqueOrThrow({ where: { id } });
    await this.audit(u, plan.patch.escalationLevel ? 'customer_success.task_escalated' : 'customer_success.task_updated', id, { orgRef: out.orgRef, events: plan.events, status: out.status, escalationLevel: out.escalationLevel });
    return { ...out, overdue: isOverdue(out, now) };
  }

  async updateAccount(u: AuthUser, orgRef: string, body: Record<string, unknown>, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'manageAccounts');
    assertControlCenterCapability('adminWrites');
    const f = await this.factsForOrg(u, orgRef, now);
    const current = await this.prisma.customerSuccessAccount.findUnique({ where: { orgRef: f.orgRef } });
    const parsed = parseAccountPatch(body ?? {}, current ? current.revision : null);
    if ('code' in parsed) throw new ApiError(parsed.status ?? 400, parsed.code, parsed.message, { revision: current?.revision ?? null });
    const p = parsed.patch;
    if (p.ownerSub) await this.assertCsStaff(u, p.ownerSub, f.market, 'OWNER_OUT_OF_SCOPE');
    const ownerChange = p.ownerSub !== undefined && p.ownerSub !== (current?.ownerSub ?? null)
      ? { ownerSub: p.ownerSub, ownerAssignedBy: p.ownerSub ? u.sub : null, ownerAssignedAt: p.ownerSub ? now : null } : {};
    const dates = { ...(p.renewalDueAt !== undefined ? { renewalDueAt: p.renewalDueAt } : {}), ...(p.trialEndsAt !== undefined ? { trialEndsAt: p.trialEndsAt } : {}) };
    let saved;
    if (!current) {
      saved = await this.prisma.customerSuccessAccount.create({ data: { orgRef: f.orgRef, market: f.market, ...ownerChange, ...dates, updatedBy: u.sub } });
    } else {
      const res = await this.prisma.customerSuccessAccount.updateMany({ where: { orgRef: f.orgRef, revision: current.revision }, data: { ...ownerChange, ...dates, updatedBy: u.sub, revision: { increment: 1 } } });
      if (res.count !== 1) throw new ApiError(409, 'REVISION_CONFLICT', 'The account changed since you loaded it; reload and retry');
      saved = await this.prisma.customerSuccessAccount.findUniqueOrThrow({ where: { orgRef: f.orgRef } });
    }
    await this.audit(u, 'customer_success.account_updated', f.orgRef, {
      market: f.market,
      before: { ownerSub: current?.ownerSub ?? null, renewalDueAt: iso(current?.renewalDueAt), trialEndsAt: iso(current?.trialEndsAt) },
      after: { ownerSub: saved.ownerSub, renewalDueAt: iso(saved.renewalDueAt), trialEndsAt: iso(saved.trialEndsAt) },
    });
    return { orgRef: saved.orgRef, ownerSub: saved.ownerSub, ownerAssignedBy: saved.ownerAssignedBy, ownerAssignedAt: saved.ownerAssignedAt, renewalDueAt: saved.renewalDueAt, trialEndsAt: saved.trialEndsAt, revision: saved.revision, datesSource: 'CS_RECORDED' as const };
  }

  private async reportData(u: AuthUser, kind: string, now: Date) {
    if (!(CS_REPORT_KINDS as readonly string[]).includes(kind)) throw badRequest('REPORT_UNKNOWN', `report must be one of ${CS_REPORT_KINDS.join(', ')}`);
    const scope = this.scopeOf(u);
    const facts = await this.loadFacts(scope, now);
    const rows = sortRows(facts.map((f) => orgRow(f, now)));
    const tasks = kind === 'escalations' && facts.length
      ? await this.prisma.customerSuccessTask.findMany({ where: { orgRef: { in: facts.map((f) => f.orgRef) }, kind: 'ESCALATION', status: { in: [...CS_OPEN_STATUSES] } } })
      : [];
    return buildReport(kind as CsReportKind, { rows, facts, tasks, now, callerSub: u.sub });
  }

  async report(u: AuthUser, kind: string, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'reports');
    const r = await this.reportData(u, kind, now);
    await this.audit(u, 'customer_success.report_generated', kind, { kind, format: 'json', rows: r.rows.length });
    return { generatedAt: now.toISOString(), ...r };
  }

  async reportCsv(u: AuthUser, kind: string, now = new Date()): Promise<string> {
    this.assertEnabled();
    this.caps(u, 'exportCsv');
    const r = await this.reportData(u, kind, now);
    await this.audit(u, 'customer_success.report_generated', kind, { kind, format: 'csv', rows: r.rows.length });
    return toCsv(r.columns, r.rows as Array<Record<string, unknown>>);
  }
}
