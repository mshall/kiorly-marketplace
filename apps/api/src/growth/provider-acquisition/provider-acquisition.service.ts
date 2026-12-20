/**
 * R10-17 — Provider acquisition CRM write lifecycle (Growth SoR).
 * R11-02 — assignment-preserving Business × market × vertical ABAC on list/get/write.
 * R11-11 — conversion links existing org identity; 360 reads CRM timeline via this SoR.
 */
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { Injectable, Inject } from '@nestjs/common';
import { AuthUser } from '@kiorly/platform/common/auth';
import { ApiError, badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { looksPersonal } from '../corporate/corporate-privacy';
import { GROWTH_DEFAULT_MARKET } from '../growth-flags';
import {
  PAC_LINKED_STAGES,
  allowedActionsFor,
  lifecyclePhaseOf,
  normalizeDisplayName,
  planCreate,
  planPatch,
  providerAcquisitionCrmDenial,
  providerAcquisitionCrmEnabled,
  rankDuplicateCandidates,
  type PacDupCandidate,
  type PacStage,
} from './provider-acquisition';
import {
  assertPacResourceAccess,
  pacProspectScopeWhere,
  pacScopeFor,
  resolvePacMarkets,
  type PacAction,
} from './provider-acquisition-scope';

const CLINICALISH = /تشخيص|مريض|prescription|diagnos|patient\b|phi\b/i;

@Injectable()
export class ProviderAcquisitionService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  private assertEnabled() {
    const d = providerAcquisitionCrmDenial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  /** Coarse role + assignment-preserving ABAC. Flat `roles.some` is not authority on its own. */
  private assertScope(
    u: AuthUser,
    action: PacAction,
    opts: { market?: string | null; vertical?: string | null; resourceId?: string } = {},
  ) {
    const decision = assertPacResourceAccess({
      principal: u,
      action,
      market: opts.market,
      vertical: opts.vertical,
      resourceId: opts.resourceId,
    });
    if (!decision.ok) {
      throw forbidden(
        decision.reason === 'FORBIDDEN_ROLE' ? 'FORBIDDEN_ROLE' : 'FORBIDDEN_SCOPE',
        decision.detail,
        { reason: decision.reason, markets: decision.markets, capability: action },
      );
    }
    return decision;
  }

  private assertNoPhi(...texts: Array<string | null | undefined>) {
    for (const t of texts) {
      if (!t) continue;
      if (looksPersonal(t) || CLINICALISH.test(t)) {
        throw badRequest('FREE_TEXT_SENSITIVE', 'CRM fields refuse phones, emails, national ids, or clinical content');
      }
    }
  }

  private audit(u: AuthUser, action: string, resourceId: string | null, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: {
        actor: u.sub,
        action,
        resource: 'provider-acquisition-crm',
        resourceId: resourceId ?? undefined,
        metadata: metadata as object,
      },
    });
  }

  private view(row: {
    id: string;
    market: string;
    vertical: string;
    displayName: string;
    stage: string;
    source: string;
    sourceDetail: string | null;
    contactPrefChannel: string | null;
    contactOutcome: string | null;
    ownerSub: string | null;
    demoAt: Date | null;
    proposalRef: string | null;
    offerRef: string | null;
    migrationAssessmentStatus: string;
    linkedOrgRef: string | null;
    registrationState: string;
    lostReason: string | null;
    duplicateOfId: string | null;
    duplicateInvestigationStatus: string;
    followUpAt: Date | null;
    notes: string;
    importBatchRef: string | null;
    createdBy: string;
    updatedBy: string;
    revision: number;
    createdAt: Date;
    updatedAt: Date;
    convertedAt: Date | null;
    lostAt: Date | null;
    reEngagedAt: Date | null;
    onboardingHandoffAt: Date | null;
  }) {
    return {
      id: row.id,
      market: row.market,
      vertical: row.vertical,
      displayName: row.displayName,
      stage: row.stage,
      source: row.source,
      sourceDetail: row.sourceDetail,
      contactPrefChannel: row.contactPrefChannel,
      contactOutcome: row.contactOutcome,
      ownerSub: row.ownerSub,
      demoAt: row.demoAt?.toISOString() ?? null,
      proposalRef: row.proposalRef,
      offerRef: row.offerRef,
      migrationAssessmentStatus: row.migrationAssessmentStatus,
      linkedOrgRef: row.linkedOrgRef,
      registrationState: row.registrationState,
      /** Explicit honesty: unregistered prospect is never treated as verified provider. */
      isVerifiedProvider: row.registrationState === 'VERIFIED_PROVIDER',
      lostReason: row.lostReason,
      duplicateOfId: row.duplicateOfId,
      duplicateInvestigationStatus: row.duplicateInvestigationStatus,
      followUpAt: row.followUpAt?.toISOString() ?? null,
      notes: row.notes,
      importBatchRef: row.importBatchRef,
      createdBy: row.createdBy,
      updatedBy: row.updatedBy,
      revision: row.revision,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      convertedAt: row.convertedAt?.toISOString() ?? null,
      lostAt: row.lostAt?.toISOString() ?? null,
      reEngagedAt: row.reEngagedAt?.toISOString() ?? null,
      onboardingHandoffAt: row.onboardingHandoffAt?.toISOString() ?? null,
      lifecyclePhase: lifecyclePhaseOf(row.stage),
      allowedActions: allowedActionsFor(row.stage),
    };
  }

  async list(u: AuthUser, q: Record<string, string> = {}) {
    this.assertEnabled();
    this.assertScope(u, 'read');
    const scope = pacScopeFor(u, { action: 'read' });
    const markets = resolvePacMarkets({
      principal: u,
      action: 'read',
      requestedMarket: q.market,
    });
    if (!markets.length || !scope.tuples.length) {
      await this.audit(u, 'provider_acquisition.list', null, { take: 0, emptyScope: true });
      return {
        enabled: true,
        items: [],
        pipeline: {},
        markets: scope.markets,
        honesty: {
          unregisteredProspectIsNotVerifiedProvider: true,
          sor: 'growth.provider-acquisition',
          noCompetingCrm: true,
        },
      };
    }
    const scopeWhere = pacProspectScopeWhere(scope, {
      markets,
      vertical: q.vertical ? q.vertical.toUpperCase() : undefined,
    });
    const and: Record<string, unknown>[] = [scopeWhere];
    if (q.stage) and.push({ stage: q.stage.toUpperCase() });
    if (q.source) and.push({ source: q.source.toUpperCase() });
    if (q.ownerSub) and.push({ ownerSub: q.ownerSub });
    if (q.registrationState) and.push({ registrationState: q.registrationState.toUpperCase() });
    const where = { AND: and };
    const take = Math.min(Math.max(Number(q.take ?? 100) || 100, 1), 200);
    const rows = await this.prisma.growthProviderProspect.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take,
    });
    // Pipeline counts stay assignment-scoped (never deployment-wide).
    const grouped = await this.prisma.growthProviderProspect.groupBy({
      by: ['stage'],
      where: scopeWhere,
      _count: { _all: true },
    });
    await this.audit(u, 'provider_acquisition.list', null, { take, markets, filters: Object.keys(q) });
    return {
      enabled: true,
      items: rows.map((r) => this.view(r)),
      pipeline: Object.fromEntries(grouped.map((g) => [g.stage, g._count._all])),
      markets,
      honesty: {
        unregisteredProspectIsNotVerifiedProvider: true,
        sor: 'growth.provider-acquisition',
        noCompetingCrm: true,
      },
    };
  }

  async get(u: AuthUser, id: string) {
    this.assertEnabled();
    this.assertScope(u, 'read');
    const row = await this.prisma.growthProviderProspect.findUnique({
      where: { id },
      include: { history: { orderBy: { at: 'asc' } } },
    });
    if (!row) throw notFound('PROSPECT_NOT_FOUND', 'Prospect not found');
    this.assertScope(u, 'read', { market: row.market, vertical: row.vertical, resourceId: id });
    return {
      ...this.view(row),
      history: row.history.map((h) => ({
        from: h.fromStage,
        to: h.toStage,
        actor: h.actor,
        note: h.note,
        at: h.at.toISOString(),
      })),
    };
  }

  async create(u: AuthUser, body: Record<string, unknown>) {
    this.assertEnabled();
    this.assertScope(u, 'write');
    const planned = planCreate({
      displayName: String(body.displayName ?? ''),
      market: typeof body.market === 'string' && body.market.trim() ? body.market : GROWTH_DEFAULT_MARKET,
      vertical: typeof body.vertical === 'string' ? body.vertical : undefined,
      source: typeof body.source === 'string' ? body.source : undefined,
      sourceDetail: typeof body.sourceDetail === 'string' ? body.sourceDetail : undefined,
      contactPrefChannel: typeof body.contactPrefChannel === 'string' ? body.contactPrefChannel : null,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      ownerSub: typeof body.ownerSub === 'string' ? body.ownerSub : u.sub,
      importBatchRef: typeof body.importBatchRef === 'string' ? body.importBatchRef : null,
      stage: typeof body.stage === 'string' ? (body.stage.toUpperCase() as PacStage) : undefined,
    });
    if (!planned.ok) throw badRequest(planned.code, planned.message);
    this.assertScope(u, 'write', { market: planned.row.market, vertical: planned.row.vertical });
    this.assertNoPhi(planned.row.displayName, planned.row.sourceDetail, planned.row.notes);

    const dupes = await this.findDuplicateCandidates({
      displayName: planned.row.displayName,
      market: planned.row.market,
    });
    const stage = dupes.length ? 'DUPLICATE_INVESTIGATION' : planned.row.stage;
    const id = newId('kx_gpp');
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.growthProviderProspect.create({
        data: {
          id,
          ...planned.row,
          stage,
          duplicateInvestigationStatus: dupes.length ? 'OPEN' : 'CLEARED',
          duplicateOfId: dupes[0]?.id ?? null,
          createdBy: u.sub,
          updatedBy: u.sub,
        },
      });
      await tx.growthProviderProspectHistory.create({
        data: {
          prospectId: id,
          toStage: stage,
          actor: u.sub,
          note: dupes.length ? `Possible duplicate of ${dupes.map((d) => d.id).join(',')}` : null,
        },
      });
      return created;
    });
    await this.audit(u, 'provider_acquisition.created', id, {
      stage: row.stage,
      source: row.source,
      registrationState: row.registrationState,
      duplicateCandidates: dupes.map((d) => d.id),
    });
    return { ...this.view(row), duplicateCandidates: dupes };
  }

  /** Authorized lead import (batch). Creates LEAD_IMPORTED rows; never auto-verifies providers. */
  async importLeads(u: AuthUser, body: Record<string, unknown>) {
    this.assertEnabled();
    this.assertScope(u, 'import');
    const batchRef = typeof body.importBatchRef === 'string' && body.importBatchRef.trim()
      ? body.importBatchRef.trim().slice(0, 80)
      : newId('kx_gpi');
    const rowsIn = Array.isArray(body.rows) ? body.rows : [];
    if (!rowsIn.length || rowsIn.length > 500) {
      throw badRequest('IMPORT_ROWS_INVALID', 'rows must contain 1..500 lead objects');
    }
    const created: string[] = [];
    const skipped: Array<{ index: number; code: string }> = [];
    for (let i = 0; i < rowsIn.length; i++) {
      const raw = rowsIn[i];
      if (!raw || typeof raw !== 'object') {
        skipped.push({ index: i, code: 'ROW_INVALID' });
        continue;
      }
      const r = raw as Record<string, unknown>;
      try {
        // Per-row market ABAC runs inside create(); out-of-scope rows land in skipped.
        const out = await this.create(u, {
          ...r,
          source: typeof r.source === 'string' ? r.source : 'IMPORT',
          stage: 'LEAD_IMPORTED',
          importBatchRef: batchRef,
        });
        created.push(out.id);
      } catch (e) {
        const code = e instanceof ApiError ? e.code : 'ROW_REJECTED';
        skipped.push({ index: i, code });
      }
    }
    await this.audit(u, 'provider_acquisition.import', batchRef, {
      created: created.length,
      skipped: skipped.length,
    });
    return { importBatchRef: batchRef, created, skipped };
  }

  async patch(u: AuthUser, id: string, body: Record<string, unknown>, now = new Date()) {
    this.assertEnabled();
    this.assertScope(u, 'write');
    const current = await this.prisma.growthProviderProspect.findUnique({ where: { id } });
    if (!current) throw notFound('PROSPECT_NOT_FOUND', 'Prospect not found');
    this.assertScope(u, 'write', { market: current.market, vertical: current.vertical, resourceId: id });
    const planned = planPatch(current, body ?? {});
    if (!planned.ok) {
      if (planned.status === 409) throw conflict(planned.code, planned.message);
      throw badRequest(planned.code, planned.message);
    }
    this.assertNoPhi(
      typeof planned.patch.notes === 'string' ? planned.patch.notes : null,
      typeof planned.patch.lostReason === 'string' ? planned.patch.lostReason : null,
      planned.note,
      typeof body.displayName === 'string' ? body.displayName : null,
    );

    const linking =
      typeof planned.patch.linkedOrgRef === 'string'
        ? planned.patch.linkedOrgRef
        : planned.historyTo && (PAC_LINKED_STAGES as readonly string[]).includes(planned.historyTo)
          ? current.linkedOrgRef
          : undefined;
    if (typeof linking === 'string' && linking) {
      const identity = await this.assertExistingOrgIdentity(linking, current.market, u);
      planned.patch.linkedOrgRef = identity.orgRef;
      await this.assertOrgNotAlreadyLinked(identity, id);
    }

    const data: Record<string, unknown> = { ...planned.patch, updatedBy: u.sub, revision: { increment: 1 } };
    for (const k of ['lostAt', 'convertedAt', 'reEngagedAt', 'onboardingHandoffAt'] as const) {
      if (data[k] === true) data[k] = now;
    }
    for (const k of ['demoAt', 'followUpAt'] as const) {
      if (typeof data[k] === 'string') data[k] = new Date(String(data[k]));
      if (data[k] === null) data[k] = null;
    }
    if (typeof body.displayName === 'string') {
      const name = body.displayName.trim();
      if (name.length < 2 || name.length > 160) throw badRequest('DISPLAY_NAME_INVALID', 'displayName must be 2..160 characters');
      data.displayName = name;
    }
    if (typeof body.ownerSub === 'string' && body.ownerSub.trim() && current.stage === 'QUALIFIED' && !planned.historyTo) {
      data.stage = 'OWNER_ASSIGNED';
      planned.historyTo = 'OWNER_ASSIGNED';
    }

    const res = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.growthProviderProspect.updateMany({
        where: { id, revision: current.revision },
        data,
      });
      if (updated.count !== 1) throw conflict('REVISION_CONFLICT', 'Prospect changed since you loaded it');
      if (planned.historyTo) {
        await tx.growthProviderProspectHistory.create({
          data: {
            prospectId: id,
            fromStage: current.stage,
            toStage: planned.historyTo,
            actor: u.sub,
            note: planned.note ?? null,
          },
        });
      }
      return tx.growthProviderProspect.findUniqueOrThrow({ where: { id } });
    });
    await this.audit(u, 'provider_acquisition.updated', id, {
      fromStage: current.stage,
      toStage: res.stage,
      registrationState: res.registrationState,
    });
    return this.view(res);
  }

  async investigateDuplicates(u: AuthUser, id: string) {
    this.assertEnabled();
    this.assertScope(u, 'read');
    const row = await this.prisma.growthProviderProspect.findUnique({ where: { id } });
    if (!row) throw notFound('PROSPECT_NOT_FOUND', 'Prospect not found');
    this.assertScope(u, 'read', { market: row.market, vertical: row.vertical, resourceId: id });
    const canonicalOrgId = row.linkedOrgRef
      ? (await this.lookupOrgIdentity(row.linkedOrgRef))?.canonicalOrgId ?? null
      : null;
    const candidates = await this.findDuplicateCandidates({
      displayName: row.displayName,
      market: row.market,
      excludeId: id,
      linkedOrgRef: row.linkedOrgRef,
      canonicalOrgId,
      includeLinkedStages: true,
    });
    const orgCandidates = await this.findOrgInvestigationCandidates(row.displayName, row.market);
    await this.audit(u, 'provider_acquisition.duplicate_investigated', id, {
      candidates: candidates.length,
      orgCandidates: orgCandidates.length,
      merged: false,
    });
    return {
      prospectId: id,
      displayName: row.displayName,
      registrationState: row.registrationState,
      candidates,
      orgCandidates,
      merged: false,
      note: 'Duplicate investigation returns candidates and reason codes only — never merges on name, phone, email, or org identity',
    };
  }

  /**
   * R11-11 public read for Provider 360 acquisition tab.
   * Flag OFF / unlinked / ABAC deny stay explicit — never invent a CRM timeline.
   */
  async readForProvider360(
    u: AuthUser,
    input: {
      orgRef: string;
      canonicalOrgId?: string | null;
      market: string;
      vertical?: string | null;
      applicationId?: string | null;
    },
  ) {
    const navigation = this.navigationFor(input);
    if (!providerAcquisitionCrmEnabled()) {
      return {
        crmEnabled: false,
        availability: 'CRM_DISABLED' as const,
        linkStatus: 'UNAVAILABLE' as const,
        prospect: null,
        timeline: [] as Array<Record<string, unknown>>,
        actions: [] as string[],
        navigation,
        honesty: this.crmHonesty(),
      };
    }

    const access = assertPacResourceAccess({
      principal: u,
      action: 'read',
      market: input.market,
      vertical: input.vertical ?? undefined,
      resourceId: input.orgRef,
    });
    if (!access.ok) {
      return {
        crmEnabled: true,
        availability: 'FORBIDDEN_SCOPE' as const,
        linkStatus: 'UNAVAILABLE' as const,
        prospect: null,
        timeline: [],
        actions: [],
        navigation,
        honesty: this.crmHonesty(),
      };
    }

    const refs = [...new Set([input.orgRef, input.canonicalOrgId].filter((x): x is string => !!x && !!x.trim()))];
    const prospect = refs.length
      ? await this.prisma.growthProviderProspect.findFirst({
          where: { linkedOrgRef: { in: refs }, market: input.market.toUpperCase() },
          include: { history: { orderBy: { at: 'asc' } } },
          orderBy: { updatedAt: 'desc' },
        })
      : null;

    if (!prospect) {
      return {
        crmEnabled: true,
        availability: 'AVAILABLE' as const,
        linkStatus: 'UNLINKED' as const,
        prospect: null,
        timeline: [],
        actions: [],
        navigation,
        honesty: this.crmHonesty(),
      };
    }

    return {
      crmEnabled: true,
      availability: 'AVAILABLE' as const,
      linkStatus: 'LINKED' as const,
      prospect: this.view(prospect),
      timeline: prospect.history.map((h) => ({
        from: h.fromStage,
        to: h.toStage,
        actor: h.actor,
        note: h.note,
        at: h.at.toISOString(),
      })),
      actions: allowedActionsFor(prospect.stage),
      navigation: {
        ...navigation,
        prospectId: prospect.id,
        crmPath: `/control-center/provider-acquisition`,
      },
      honesty: this.crmHonesty(),
    };
  }

  private crmHonesty() {
    return {
      historyPreservedAfterConversion: true,
      unregisteredProspectIsNotVerifiedProvider: true,
      noSilentMerge: true,
      sor: 'growth.provider-acquisition',
    };
  }

  private navigationFor(input: { orgRef: string; applicationId?: string | null }) {
    return {
      prospectId: null as string | null,
      crmPath: '/control-center/provider-acquisition',
      commercial: {
        surface: 'commercial-management',
        opsPath: '/control-center/commercial-management',
        simulatePath: '/control-center/commercial',
        orgRef: input.orgRef,
      },
      onboarding: {
        surface: 'partner-onboarding',
        opsPath: input.applicationId
          ? `/partner-onboarding/${encodeURIComponent(input.applicationId)}`
          : '/partner-onboarding',
        applicationId: input.applicationId ?? null,
        orgRef: input.orgRef,
      },
    };
  }

  private async findDuplicateCandidates(opts: {
    displayName: string;
    market: string;
    excludeId?: string;
    linkedOrgRef?: string | null;
    canonicalOrgId?: string | null;
    includeLinkedStages?: boolean;
  }): Promise<PacDupCandidate[]> {
    const rows = await this.prisma.growthProviderProspect.findMany({
      where: {
        market: opts.market,
        ...(opts.includeLinkedStages
          ? { stage: { not: 'LOST' } }
          : { stage: { notIn: ['LOST', ...PAC_LINKED_STAGES] } }),
        ...(opts.excludeId ? { id: { not: opts.excludeId } } : {}),
      },
      select: { id: true, displayName: true, stage: true, registrationState: true, linkedOrgRef: true },
      take: 500,
    });
    return rankDuplicateCandidates({
      displayName: opts.displayName,
      linkedOrgRef: opts.linkedOrgRef,
      canonicalOrgId: opts.canonicalOrgId,
      rows,
    });
  }

  private async findOrgInvestigationCandidates(displayName: string, market: string) {
    const norm = normalizeDisplayName(displayName);
    if (!norm) return [];
    const conns = await this.providerOwned.partnerConnection.findMany({
      where: { market },
      select: { orgRef: true, name: true, status: true, market: true },
      take: 200,
    });
    return conns
      .filter((c) => normalizeDisplayName(c.name) === norm)
      .map((c) => ({
        orgRef: c.orgRef,
        displayName: c.name,
        market: c.market,
        status: c.status,
        reasonCodes: ['NAME_NORMALIZED_MATCH'] as const,
        merge: false,
      }));
  }

  private async lookupOrgIdentity(ref: string): Promise<{
    orgRef: string;
    market: string;
    canonicalOrgId: string | null;
  } | null> {
    const maps = await this.prisma.identityMapping.findMany({
      where: {
        entityType: 'ORGANIZATION',
        status: 'ACTIVE',
        OR: [{ localId: ref }, { canonicalId: ref }],
      },
      select: { localId: true, canonicalId: true },
    });
    const asCanonical = maps.filter((m) => m.canonicalId === ref);
    const uniqueLocals = [...new Set(asCanonical.map((m) => m.localId))];
    if (asCanonical.length && uniqueLocals.length > 1 && !maps.some((m) => m.localId === ref)) {
      throw conflict('AMBIGUOUS_ORG_IDENTITY', 'Canonical org maps to more than one local orgRef — link an explicit org identity', {
        localIds: uniqueLocals,
      });
    }
    const orgRef = maps.some((m) => m.localId === ref) ? ref : uniqueLocals[0] ?? ref;
    const canonicalOrgId =
      maps.find((m) => m.localId === orgRef)?.canonicalId ?? (asCanonical[0]?.canonicalId ?? null);

    const [conn, app, cs] = await Promise.all([
      this.providerOwned.partnerConnection.findFirst({
        where: { orgRef },
        select: { orgRef: true, market: true },
      }),
      this.providerOwned.providerApplication.findFirst({
        where: { orgRef },
        select: { orgRef: true, countryCode: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.customerSuccessAccount.findUnique({
        where: { orgRef },
        select: { orgRef: true, market: true },
      }),
    ]);
    if (!conn && !app && !cs) return null;
    const market = (conn?.market ?? app?.countryCode ?? cs?.market ?? '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(market)) return null;
    return { orgRef, market, canonicalOrgId };
  }

  private async assertExistingOrgIdentity(ref: string, prospectMarket: string, u: AuthUser) {
    const identity = await this.lookupOrgIdentity(ref);
    if (!identity) {
      throw badRequest(
        'LINKED_ORG_NOT_FOUND',
        'linkedOrgRef must be an existing provider organisation identity — conversion never creates an organisation',
      );
    }
    if (identity.market !== prospectMarket.toUpperCase()) {
      throw forbidden('FORBIDDEN_SCOPE', 'Linked organisation market is outside this prospect market', {
        reason: 'COUNTRY_MISMATCH',
        markets: [prospectMarket],
      });
    }
    this.assertScope(u, 'write', { market: identity.market, resourceId: identity.orgRef });
    return identity;
  }

  private async assertOrgNotAlreadyLinked(
    identity: { orgRef: string; canonicalOrgId: string | null },
    prospectId: string,
  ) {
    const refs = [...new Set([identity.orgRef, identity.canonicalOrgId].filter((x): x is string => !!x))];
    const existing = await this.prisma.growthProviderProspect.findFirst({
      where: { id: { not: prospectId }, linkedOrgRef: { in: refs } },
      select: { id: true, linkedOrgRef: true, stage: true },
    });
    if (existing) {
      throw conflict(
        'ORG_ALREADY_LINKED',
        'Another CRM prospect is already linked to this organisation — investigate duplicates; conversion does not merge',
        { prospectId: existing.id, linkedOrgRef: existing.linkedOrgRef, merged: false },
      );
    }
  }
}
