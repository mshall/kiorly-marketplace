import { Inject, Injectable } from '@nestjs/common';
import { AuthUser } from '../common/auth';
import { badRequest, forbidden, notFound } from '../common/errors';
import { newId } from '../common/ids';
import { PrismaService } from '../prisma/prisma.service';
import { loginOptsFromActivitySignal } from './activity-signal-contract';
import { ACTIVITY_SIGNAL_PORT, type ActivitySignalPort } from './activity-signal.port';
import { ControlCenterCustomerSuccessService } from './control-center-customer-success.service';
import {
  CS_THRESHOLDS,
  adoptionOf,
  indicatorsFor,
  milestonesFor,
  onboardingProgress,
  renewalsOf,
  type CsOrgFacts,
} from './control-center-customer-success';
import { csOrgRowInScope, csScopeFor } from './control-center-customer-success-scope';
import {
  ORG_REF_RE,
  PROV_SAVED_VIEW_DOMAIN,
  activityOf,
  allowedProvTabs,
  assertProvBulkAction,
  filterProvRows,
  paginateProvRows,
  parseProvListQuery,
  parseSavedViewBody,
  provCapabilities,
  provider360Denial,
  registryRowOf,
  sortProvRows,
  statusDimensionsOf,
  provHealthScore,
  type ProvActivityOpts,
  type ProvCapabilities,
  type ProvListFilter,
} from './control-center-provider-360';

const MAX_SAVED = 25;

/**
 * Provider 360° Management Center — Business workspace operational registry.
 * Reuses CS fact loading + Passport IdentityMapping org identity. No clinical payloads.
 *
 * R10-02: activity timestamps come from injectable ActivitySignalPort (default UNAVAILABLE
 * → ACTIVITY_UNKNOWN). Never invent login history; live Passport enablement is BLOCKED_FOUNDER (FA-18).
 */
@Injectable()
export class ControlCenterProvider360Service {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cs: ControlCenterCustomerSuccessService,
    @Inject(ACTIVITY_SIGNAL_PORT) private readonly activitySignals: ActivitySignalPort,
  ) {}

  private assertEnabled() {
    const d = provider360Denial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  private caps(u: AuthUser, need: keyof ProvCapabilities): ProvCapabilities {
    const c = provCapabilities(u.roles);
    if (!c[need]) throw forbidden('FORBIDDEN_ROLE', 'Insufficient role for this Provider 360 action', { capability: need });
    return c;
  }

  private audit(u: AuthUser, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: {
        actor: u.sub,
        action,
        resource: 'provider-360',
        resourceId: resourceId ?? undefined,
        metadata: metadata as object,
      },
    });
  }

  /** Resolve privacy-minimized activity opts from ActivitySignalPort (fail closed). */
  private async activityOptsFor(f: CsOrgFacts): Promise<ProvActivityOpts> {
    const avail = await this.activitySignals.getOrgActivitySignal({
      orgRef: f.orgRef,
      productKey: f.product,
      canonicalOrgId: f.canonicalOrgId,
    });
    return loginOptsFromActivitySignal(avail);
  }

  private async activityOptsBatch(facts: readonly CsOrgFacts[]): Promise<Map<string, ProvActivityOpts>> {
    const entries = await Promise.all(
      facts.map(async (f) => [f.orgRef, await this.activityOptsFor(f)] as const),
    );
    return new Map(entries);
  }

  private async factsForOrg(u: AuthUser, orgRef: string, now: Date): Promise<CsOrgFacts> {
    if (!ORG_REF_RE.test(orgRef)) throw badRequest('ORG_REF_INVALID', 'orgRef is invalid');
    const { facts: [f] } = await this.cs.packageScopedFacts(u, now, orgRef);
    if (!f) {
      await this.audit(u, 'provider_360.access_denied', orgRef, { reason: 'ORG_NOT_IN_SCOPE' });
      throw notFound('ORG_NOT_FOUND', 'No Business organisation with this reference in your scope');
    }
    // Defence in depth: re-check tuple match.
    const scope = csScopeFor(u);
    if (!csOrgRowInScope(scope, { orgRef: f.orgRef, market: f.market, canonicalOrgId: f.canonicalOrgId })) {
      await this.audit(u, 'provider_360.access_denied', orgRef, { reason: 'ORG_NOT_IN_SCOPE' });
      throw notFound('ORG_NOT_FOUND', 'No Business organisation with this reference in your scope');
    }
    return f;
  }

  async list(u: AuthUser, raw: Record<string, string>, now = new Date()) {
    this.assertEnabled();
    const caps = this.caps(u, 'read');
    const filter = parseProvListQuery(raw);
    const { facts, portfolioScope } = await this.cs.packageScopedFacts(u, now);
    const optsByOrg = await this.activityOptsBatch(facts);
    const all = sortProvRows(facts.map((f) => registryRowOf(f, optsByOrg.get(f.orgRef) ?? { loginSourceAvailable: false }, now)));
    const filtered = filterProvRows(all, filter, u.sub);
    const page = paginateProvRows(filtered, filter.page, filter.pageSize);
    await this.audit(u, 'provider_360.registry_listed', null, {
      total: all.length,
      filtered: filtered.length,
      page: page.page,
      pageSize: page.pageSize,
      filters: {
        q: filter.q ? true : null,
        market: filter.market ?? null,
        product: filter.product ?? null,
        activity: filter.activity ?? null,
        acquisition: filter.acquisition ?? null,
      },
    });
    return {
      enabled: true,
      generatedAt: now.toISOString(),
      capabilities: caps,
      tabs: allowedProvTabs(u.roles),
      statusDimensions: ['acquisition', 'onboarding', 'commercial', 'activity', 'marketplace', 'compliance'],
      activityRule:
        'R10-02 ActivitySignalPort → lastSuccessfulAuthAt / lastInteractiveSessionAt / lastMeaningfulUsageAt; ACTIVITY_UNKNOWN when UNAVAILABLE; refresh/health/poll/M2M excluded from meaningful; no PHI; live Passport FA-18 BLOCKED_FOUNDER',
      healthRule: 'OB-36 activation score from CS signals; null until evaluator has run; no AI',
      thresholds: { staleActivityDays: CS_THRESHOLDS.staleActivityDays, activationScoreRedBelow: CS_THRESHOLDS.activationScoreRedBelow },
      portfolioScope,
      pagination: { page: page.page, pageSize: page.pageSize, total: page.total, totalPages: page.totalPages },
      organisations: page.items,
    };
  }

  async profile(u: AuthUser, orgRef: string, now = new Date()) {
    this.assertEnabled();
    const caps = this.caps(u, 'read');
    const f = await this.factsForOrg(u, orgRef, now);
    const login = await this.activityOptsFor(f);
    const activity = activityOf(f, login, now);
    const statuses = statusDimensionsOf(f, activity, now);
    const health = provHealthScore(f);
    const tabs = allowedProvTabs(u.roles);
    const tabPayload: Record<string, unknown> = {
      overview: {
        organisation: {
          orgRef: f.orgRef,
          name: f.name,
          nameAr: f.nameAr,
          product: f.product,
          market: f.market,
          canonicalOrgId: f.canonicalOrgId,
          applicationId: f.application?.id ?? null,
          partnerConnectionId: f.connection?.id ?? null,
        },
        statuses,
        health,
        activitySummary: {
          activityStatus: activity.activityStatus,
          lastLoginAt: activity.lastLogin.at,
          lastMeaningfulUsageAt: activity.lastMeaningfulUsage.at,
        },
      },
    };
    if (tabs.includes('onboarding')) {
      tabPayload.onboarding = { progress: onboardingProgress(f, now), milestones: milestonesFor(f), applicationStatus: f.application?.status ?? null };
    }
    if (tabs.includes('acquisition') && caps.crm) {
      tabPayload.acquisition = {
        connectionStatus: f.connection?.status ?? null,
        connectionKind: f.connection?.kind ?? null,
        acquisitionStatus: statuses.acquisition,
        ownerSub: f.account?.ownerSub ?? null,
      };
    }
    if (tabs.includes('commercial') && caps.commercial) {
      tabPayload.commercial = {
        ...renewalsOf(f, now),
        commercialStatus: statuses.commercial,
        subscriptionReady: f.application?.facts.subscriptionReady ?? null,
        payReady: f.application?.facts.payReady ?? null,
        note: 'Billing remains in product SoR (needs_domain_api); no high-risk financial mutation from Provider 360',
      };
    }
    if (tabs.includes('activity')) {
      tabPayload.activity = activity;
    }
    if (tabs.includes('marketplace')) {
      tabPayload.marketplace = {
        status: statuses.marketplace,
        listings: f.listings,
        connectionStatus: f.connection?.status ?? null,
      };
    }
    if (tabs.includes('compliance') && caps.compliance) {
      tabPayload.compliance = {
        status: statuses.compliance,
        openSignals: [...f.openSignals].sort(),
        activationScore: f.activationScore,
        support: f.support,
      };
    }
    if (tabs.includes('adoption')) {
      tabPayload.adoption = adoptionOf(f);
    }
    if (tabs.includes('support')) {
      const tasks = await this.prisma.customerSuccessTask.findMany({
        where: { orgRef: f.orgRef },
        orderBy: [{ updatedAt: 'desc' }],
        take: 50,
        select: {
          id: true, kind: true, category: true, title: true, status: true, priority: true,
          escalationLevel: true, assigneeSub: true, dueAt: true, revision: true, updatedAt: true,
        },
      });
      tabPayload.support = { open: f.support, tasks, openTasks: f.tasks.openTasks, openEscalations: f.tasks.openEscalations };
    }

    // Indicators always available on overview for health explainability (operational metadata).
    tabPayload.overview = {
      ...(tabPayload.overview as object),
      indicators: indicatorsFor(f, now),
    };

    await this.audit(u, 'provider_360.profile_viewed', f.orgRef, { market: f.market, tabs: tabs.length });
    return {
      generatedAt: now.toISOString(),
      capabilities: caps,
      allowedTabs: tabs,
      privacy: 'OPERATIONAL_METADATA_ONLY' as const,
      clinical: 'DENIED' as const,
      ...tabPayload,
    };
  }

  async listSavedViews(u: AuthUser) {
    this.assertEnabled();
    this.caps(u, 'read');
    const rows = await this.prisma.controlCenterSavedReport.findMany({
      where: { ownerSub: u.sub, domain: PROV_SAVED_VIEW_DOMAIN },
      orderBy: { updatedAt: 'desc' },
      take: MAX_SAVED,
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      filters: r.filters,
      columns: r.columns,
      revision: r.revision,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async saveView(u: AuthUser, body: Record<string, unknown>) {
    this.assertEnabled();
    this.caps(u, 'read');
    let parsed: ReturnType<typeof parseSavedViewBody>;
    try {
      parsed = parseSavedViewBody(body);
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'SAVED_NAME_INVALID';
      throw badRequest(code, 'Invalid saved view');
    }
    const count = await this.prisma.controlCenterSavedReport.count({
      where: { ownerSub: u.sub, domain: PROV_SAVED_VIEW_DOMAIN },
    });
    if (count >= MAX_SAVED) throw badRequest('SAVED_LIMIT', `At most ${MAX_SAVED} saved views per operator`);
    const id = newId('kx_srv');
    const row = await this.prisma.controlCenterSavedReport.create({
      data: {
        id,
        ownerSub: u.sub,
        name: parsed.name,
        domain: PROV_SAVED_VIEW_DOMAIN,
        filters: parsed.filters as object,
        columns: parsed.columns,
      },
    });
    await this.audit(u, 'provider_360.saved_view_created', id, { name: parsed.name });
    return { id: row.id, name: row.name, filters: row.filters, columns: row.columns, revision: row.revision };
  }

  async deleteSavedView(u: AuthUser, id: string) {
    this.assertEnabled();
    this.caps(u, 'read');
    const row = await this.prisma.controlCenterSavedReport.findFirst({
      where: { id, ownerSub: u.sub, domain: PROV_SAVED_VIEW_DOMAIN },
    });
    if (!row) throw notFound('SAVED_VIEW_NOT_FOUND', 'Saved view not found');
    await this.prisma.controlCenterSavedReport.delete({ where: { id } });
    await this.audit(u, 'provider_360.saved_view_deleted', id, {});
    return { ok: true };
  }

  /** Governed bulk ops — assignment-preserving; never auto high-risk financial changes. */
  async bulk(u: AuthUser, body: Record<string, unknown>, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'bulk');
    const actionRaw = typeof body.action === 'string' ? body.action : '';
    let action: ReturnType<typeof assertProvBulkAction>;
    try {
      action = assertProvBulkAction(actionRaw);
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'BULK_ACTION_FORBIDDEN';
      throw badRequest(code, 'Bulk action not allowed (financial auto-changes are forbidden)');
    }
    const orgRefs = Array.isArray(body.orgRefs)
      ? body.orgRefs.filter((x): x is string => typeof x === 'string' && ORG_REF_RE.test(x)).slice(0, 100)
      : [];
    if (!orgRefs.length) throw badRequest('ORG_REFS_REQUIRED', 'Provide orgRefs (max 100)');

    const { facts } = await this.cs.packageScopedFacts(u, now);
    const visible = new Set(facts.map((f) => f.orgRef));
    const inScope = orgRefs.filter((o) => visible.has(o));
    const denied = orgRefs.filter((o) => !visible.has(o));
    if (denied.length) {
      await this.audit(u, 'provider_360.bulk_denied', null, { action, denied: denied.length });
    }

    if (action === 'EXPORT_SELECTION') {
      const scoped = facts.filter((f) => inScope.includes(f.orgRef));
      const optsByOrg = await this.activityOptsBatch(scoped);
      const rows = sortProvRows(
        scoped.map((f) => registryRowOf(f, optsByOrg.get(f.orgRef) ?? { loginSourceAvailable: false }, now)),
      );
      await this.audit(u, 'provider_360.bulk_export', null, { count: rows.length });
      return { action, processed: rows.length, denied: denied.length, organisations: rows };
    }

    if (action === 'ASSIGN_OWNER') {
      const ownerSub = typeof body.ownerSub === 'string' ? body.ownerSub.trim() : '';
      if (!ownerSub) throw badRequest('OWNER_REQUIRED', 'ownerSub is required for ASSIGN_OWNER');
      let updated = 0;
      for (const orgRef of inScope) {
        const f = facts.find((x) => x.orgRef === orgRef)!;
        const existing = await this.prisma.customerSuccessAccount.findUnique({ where: { orgRef } });
        if (existing) {
          await this.prisma.customerSuccessAccount.update({
            where: { orgRef },
            data: {
              ownerSub,
              ownerAssignedBy: u.sub,
              ownerAssignedAt: now,
              revision: existing.revision + 1,
              updatedBy: u.sub,
            },
          });
        } else {
          await this.prisma.customerSuccessAccount.create({
            data: {
              orgRef,
              market: f.market,
              ownerSub,
              ownerAssignedBy: u.sub,
              ownerAssignedAt: now,
              revision: 0,
              updatedBy: u.sub,
            },
          });
        }
        updated++;
      }
      await this.audit(u, 'provider_360.bulk_assign_owner', null, { updated, ownerSub: true });
      return { action, processed: updated, denied: denied.length };
    }

    // ADD_CS_TAG — operational tag via audit metadata only (no second task SoR; no duplicate CS tasks).
    const tag = typeof body.tag === 'string' ? body.tag.trim().slice(0, 40) : '';
    if (!tag || !/^[A-Z0-9_]{2,40}$/.test(tag)) throw badRequest('TAG_INVALID', 'tag must be UPPER_SNAKE (2–40)');
    await this.audit(u, 'provider_360.bulk_tag', null, { tag, orgRefs: inScope.length });
    return { action, processed: inScope.length, denied: denied.length, tag };
  }

  /** Lightweight analytics over scoped registry (no PHI). */
  async analytics(u: AuthUser, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'reports');
    const { facts, portfolioScope } = await this.cs.packageScopedFacts(u, now);
    const optsByOrg = await this.activityOptsBatch(facts);
    const rows = facts.map((f) => registryRowOf(f, optsByOrg.get(f.orgRef) ?? { loginSourceAvailable: false }, now));
    const byDim = (key: keyof typeof rows[0]['statuses']) => {
      const m: Record<string, number> = {};
      for (const r of rows) {
        const v = r.statuses[key];
        m[v] = (m[v] ?? 0) + 1;
      }
      return m;
    };
    const activityUnknown = rows.filter((r) => r.activityStatus === 'ACTIVITY_UNKNOWN').length;
    await this.audit(u, 'provider_360.analytics_viewed', null, { organisations: rows.length });
    return {
      generatedAt: now.toISOString(),
      portfolioScope,
      total: rows.length,
      byHealth: rows.reduce((acc, r) => { acc[r.health] = (acc[r.health] ?? 0) + 1; return acc; }, {} as Record<string, number>),
      byAcquisition: byDim('acquisition'),
      byOnboarding: byDim('onboarding'),
      byCommercial: byDim('commercial'),
      byActivity: byDim('activity'),
      byMarketplace: byDim('marketplace'),
      byCompliance: byDim('compliance'),
      activityUnknown,
      healthScoreKnown: rows.filter((r) => r.healthScore != null).length,
      healthScoreUnknown: rows.filter((r) => r.healthScore == null).length,
      privacy: 'OPERATIONAL_METADATA_ONLY' as const,
    };
  }

  /** Apply a saved view filter server-side (same list path). */
  async listFromSavedView(u: AuthUser, viewId: string, raw: Record<string, string>, now = new Date()) {
    this.assertEnabled();
    this.caps(u, 'read');
    const view = await this.prisma.controlCenterSavedReport.findFirst({
      where: { id: viewId, ownerSub: u.sub, domain: PROV_SAVED_VIEW_DOMAIN },
    });
    if (!view) throw notFound('SAVED_VIEW_NOT_FOUND', 'Saved view not found');
    const saved = (view.filters ?? {}) as ProvListFilter;
    const merged: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(saved).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]),
      ),
      ...raw,
    };
    return this.list(u, merged, now);
  }
}
