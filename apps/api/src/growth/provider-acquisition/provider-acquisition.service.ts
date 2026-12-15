/**
 * R10-17 — Provider acquisition CRM write lifecycle (Growth SoR).
 * R11-02 — assignment-preserving Business × market × vertical ABAC on list/get/write.
 */
import { Injectable } from '@nestjs/common';
import { AuthUser } from '../../common/auth';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { newId } from '../../common/ids';
import { PrismaService } from '../../prisma/prisma.service';
import { looksPersonal } from '../corporate/corporate-privacy';
import { GROWTH_DEFAULT_MARKET } from '../growth-flags';
import {
  PAC_IMPORT_ROLES,
  PAC_READ_ROLES,
  PAC_WRITE_ROLES,
  normalizeDisplayName,
  planCreate,
  planPatch,
  providerAcquisitionCrmDenial,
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
  constructor(private readonly prisma: PrismaService) {}

  private assertEnabled() {
    const d = providerAcquisitionCrmDenial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  private caps(u: AuthUser, roles: readonly string[], capability: string) {
    if (!u.roles.some((r) => roles.includes(r))) {
      throw forbidden('FORBIDDEN_ROLE', 'Insufficient role for provider acquisition CRM', { capability });
    }
  }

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
    };
  }

  async list(u: AuthUser, q: Record<string, string> = {}) {
    this.assertEnabled();
    this.caps(u, PAC_READ_ROLES, 'read');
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
    this.caps(u, PAC_READ_ROLES, 'read');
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
    this.caps(u, PAC_WRITE_ROLES, 'write');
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

    const dupes = await this.findDuplicateCandidates(planned.row.displayName, planned.row.market);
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
    this.caps(u, PAC_IMPORT_ROLES, 'import');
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
    this.caps(u, PAC_WRITE_ROLES, 'write');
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
    this.caps(u, PAC_READ_ROLES, 'read');
    const row = await this.prisma.growthProviderProspect.findUnique({ where: { id } });
    if (!row) throw notFound('PROSPECT_NOT_FOUND', 'Prospect not found');
    this.assertScope(u, 'read', { market: row.market, vertical: row.vertical, resourceId: id });
    const candidates = await this.findDuplicateCandidates(row.displayName, row.market, id);
    await this.audit(u, 'provider_acquisition.duplicate_investigated', id, { candidates: candidates.length });
    return {
      prospectId: id,
      displayName: row.displayName,
      registrationState: row.registrationState,
      candidates,
      note: 'Duplicate investigation is commercial name match only — never merges verified providers automatically',
    };
  }

  private async findDuplicateCandidates(displayName: string, market: string, excludeId?: string) {
    const norm = normalizeDisplayName(displayName);
    if (!norm) return [];
    const rows = await this.prisma.growthProviderProspect.findMany({
      where: {
        market,
        stage: { notIn: ['LOST', 'CONVERTED', 'ONBOARDING_HANDOFF'] },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, displayName: true, stage: true, registrationState: true, linkedOrgRef: true },
      take: 500,
    });
    return rows
      .filter((r) => normalizeDisplayName(r.displayName) === norm)
      .map((r) => ({
        id: r.id,
        displayName: r.displayName,
        stage: r.stage,
        registrationState: r.registrationState,
        linkedOrgRef: r.linkedOrgRef,
      }));
  }
}
