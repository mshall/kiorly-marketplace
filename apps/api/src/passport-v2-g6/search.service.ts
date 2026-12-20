import { createHash } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { Prisma } from '@kiorly/prisma-client';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { MarketService } from '@kiorly/platform/market/market-public';
import { resolveResourceMarkets } from '@kiorly/platform/ops/ops-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { buildIndex, evaluate, LOCALES, search, validateProjection, type LabeledQuery, type Locale, type PlaceUnit, type PublicProjection, type SearchFilters, type SearchIndex } from './search-core';
import { FIXTURE_NOW, FIXTURE_VERSION, LABELED, PLACES, PROJECTIONS } from './search-fixtures';

const audit = (prisma: PrismaService, actor: string, action: string, resourceId: string | null, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_v2_g6.${action}`, resource: 'search_projection', resourceId, metadata: metadata as never } });
const hashOf = (p: unknown) => createHash('sha256').update(JSON.stringify(p)).digest('hex');
const market2 = (v: unknown): string => { const m = String(v ?? '').trim().toUpperCase(); if (!/^[A-Z]{2}$/.test(m)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code'); return m; };
const INDEX_MAX_AGE_MS = 5 * 60_000;

/**
 * s20 search readiness. Only APPROVED public projections are indexed. A restrictive change (credential withdrawn, listing unpublished) applies at once and bumps the
 * invalidation log; every query re-checks the log head and the projection's own validity, so a stale in-process index cannot serve a withdrawn listing.
 */
@Injectable()
export class PassportSearchService {
  private cache: { seq: number; builtAt: number; index: SearchIndex } | null = null;
  constructor(private readonly prisma: PrismaService, @Optional() private readonly markets?: MarketService) {}

  private authorize(u: AuthUser, market: string) { if (!resolveResourceMarkets({ roles: u.roles, assignments: u.assignments }).map((m) => m.toUpperCase()).includes(market)) throw forbidden('MARKET_NOT_AUTHORIZED', 'Your seat does not cover this market'); }
  private async head(): Promise<number> { const r = await this.prisma.pv2G6SearchEvent.aggregate({ _max: { seq: true } }); return r._max.seq ?? 0; }
  private async event(kind: string, entityId: string | null, reason: string, actor: string) { await this.prisma.pv2G6SearchEvent.create({ data: { kind, entityId, reason, actor } }); this.cache = null; }

  private async places(): Promise<PlaceUnit[]> {
    const out = new Map<string, PlaceUnit>();
    for (const g of await this.prisma.marketGeography.findMany({ where: { active: true } })) out.set(g.slugEn || g.key, { key: g.slugEn || g.key, level: g.level, parentKey: g.parentKey || null, names: { ar: g.nameAr, en: g.nameEn } });
    const now = new Date();
    for (const u of await this.prisma.pv2G6GeoUnit.findMany({ include: { versions: { where: { validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] }, orderBy: { version: 'desc' }, take: 1 } } })) if (u.versions[0]) out.set(u.key, { key: u.key, level: u.level, parentKey: u.parentKey, names: u.versions[0].names as PlaceUnit['names'] });
    return [...out.values()];
  }

  async index(force = false): Promise<SearchIndex> {
    const head = await this.head(); const now = Date.now();
    if (!force && this.cache && this.cache.seq === head && now - this.cache.builtAt < INDEX_MAX_AGE_MS) return this.cache.index;
    const rows = await this.prisma.pv2G6SearchProjection.findMany({ where: { approvalState: 'APPROVED' }, take: 50000 });
    const index = buildIndex(rows.map((r) => r.projection as unknown as PublicProjection), await this.places(), new Date());
    this.cache = { seq: head, builtAt: now, index };
    return index;
  }

  // ───────────── query ─────────────

  async query(b: Record<string, unknown>) {
    const q = typeof b.q === 'string' ? b.q.slice(0, 200) : ''; const market = market2(b.market ?? 'EG');
    const locale = (LOCALES as readonly string[]).includes(String(b.locale)) ? (b.locale as Locale) : 'en';
    const f = (b.filters ?? {}) as Record<string, unknown>;
    const filters: SearchFilters = {
      ...(f.homeService === true ? { homeService: true } : {}), ...(typeof f.insurer === 'string' && /^[a-z0-9_-]{1,40}$/.test(f.insurer) ? { insurer: f.insurer } : {}),
      ...(Array.isArray(f.accessibility) ? { accessibility: (f.accessibility as unknown[]).map(String).filter((x) => /^accessibility:[a-z_]{1,30}$/.test(x)).slice(0, 5) } : {}),
      ...(typeof f.unitKey === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(f.unitKey) ? { unitKey: f.unitKey } : {}), ...(typeof f.specialty === 'string' && /^specialty:[a-z_]{1,40}$/.test(f.specialty) ? { specialty: f.specialty } : {}),
      ...(typeof f.serviceConcept === 'string' && /^service:[a-z0-9_]{1,40}$/.test(f.serviceConcept) ? { serviceConcept: f.serviceConcept } : {}), ...(['relevance', 'earliest', 'price'].includes(String(f.sort)) ? { sort: f.sort as SearchFilters['sort'] } : {}),
    };
    if (this.markets) { const live = await this.markets.liveMarkets(); if (!live.includes(market)) return { items: [], total: 0, empty: true, marketClosed: true, alternatives: [], suggestions: [] }; }
    const idx = await this.index();
    return search(idx, { q, locale, market, filters, limit: Number(b.limit) || 10, offset: Number(b.offset) || 0, now: new Date() });
  }

  // ───────────── projections: submit, approve, withdraw ─────────────

  async submit(u: AuthUser, raw: unknown) {
    const v = validateProjection(raw); if (!v.ok) throw badRequest('PROJECTION_INVALID', 'The projection has fields or values that are not allowed', { errors: v.errors });
    const p = v.value; this.authorize(u, p.market);
    const row = await this.prisma.pv2G6SearchProjection.findUnique({ where: { kind_entityId: { kind: p.kind, entityId: p.id } } });
    if (row && row.market !== p.market) throw conflict('MARKET_IMMUTABLE', 'A projection stays in its market');
    const h = hashOf(p);
    if (row && row.contentHash === h && row.approvalState === 'APPROVED') return { id: row.id, state: 'APPROVED', unchanged: true };
    const saved = row
      ? await this.prisma.pv2G6SearchProjection.update({ where: { id: row.id }, data: { pending: p as never, pendingHash: h, pendingBy: u.sub, ...(row.approvalState === 'REJECTED' || row.approvalState === 'WITHDRAWN' ? { approvalState: 'PENDING' } : {}) } })
      : await this.prisma.pv2G6SearchProjection.create({ data: { market: p.market, kind: p.kind, entityId: p.id, approvalState: 'PENDING', projection: p as never, contentHash: h, pending: p as never, pendingHash: h, pendingBy: u.sub, submittedBy: u.sub } });
    await audit(this.prisma, u.sub, 'projection_submitted', saved.id, { kind: p.kind, entityId: p.id, market: p.market });
    return { id: saved.id, state: row?.approvalState === 'APPROVED' ? 'APPROVED_WITH_PENDING_CHANGE' : 'PENDING' };
  }

  async approve(u: AuthUser, id: string) {
    const r = await this.prisma.pv2G6SearchProjection.findUnique({ where: { id } }); if (!r) throw notFound('PROJECTION_NOT_FOUND', 'Projection not found'); this.authorize(u, r.market);
    if (!r.pending) throw conflict('NOTHING_PENDING', 'There is nothing waiting for approval');
    if (r.pendingBy === u.sub) throw forbidden('SECOND_PERSON_REQUIRED', 'The person who submitted a projection cannot approve it');
    const next = r.pending as unknown as PublicProjection; const res = validateProjection(next); if (!res.ok) throw badRequest('PROJECTION_INVALID', 'Pending content is no longer valid', { errors: res.errors });
    const upd = await this.prisma.pv2G6SearchProjection.updateMany({ where: { id, pendingHash: r.pendingHash }, data: { projection: next as never, contentHash: r.pendingHash!, pending: Prisma.DbNull, pendingHash: null, pendingBy: null, approvalState: 'APPROVED', approvedBy: u.sub, approvedAt: new Date(), version: { increment: 1 }, withdrawnReason: null, submittedBy: r.pendingBy! } });
    if (upd.count !== 1) throw conflict('CHANGED_MEANWHILE', 'The pending content changed; review it again');
    await this.event('PROJECTION_APPROVED', r.entityId, 'approved', u.sub); await audit(this.prisma, u.sub, 'projection_approved', id, { entityId: r.entityId });
    return { id, state: 'APPROVED' };
  }

  async reject(u: AuthUser, id: string, reason: string) {
    const r = await this.prisma.pv2G6SearchProjection.findUnique({ where: { id } }); if (!r) throw notFound('PROJECTION_NOT_FOUND', 'Projection not found'); this.authorize(u, r.market);
    if (!reason || reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
    await this.prisma.pv2G6SearchProjection.update({ where: { id }, data: { pending: Prisma.DbNull, pendingHash: null, pendingBy: null, ...(r.approvalState === 'PENDING' ? { approvalState: 'REJECTED' } : {}) } });
    await audit(this.prisma, u.sub, 'projection_rejected', id, { entityId: r.entityId, reason: reason.slice(0, 300) });
    return { id, state: r.approvalState === 'PENDING' ? 'REJECTED' : r.approvalState };
  }

  /** Taking something OFF search is immediate and needs one person: stopping is never slower than starting. */
  async withdraw(u: AuthUser, id: string, reason: string) {
    const r = await this.prisma.pv2G6SearchProjection.findUnique({ where: { id } }); if (!r) throw notFound('PROJECTION_NOT_FOUND', 'Projection not found'); this.authorize(u, r.market);
    if (!reason || reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
    await this.prisma.pv2G6SearchProjection.update({ where: { id }, data: { approvalState: 'WITHDRAWN', withdrawnReason: reason.slice(0, 300) } });
    await this.event('PROJECTION_WITHDRAWN', r.entityId, reason.slice(0, 120), u.sub); await audit(this.prisma, u.sub, 'projection_withdrawn', id, { entityId: r.entityId });
    return { id, state: 'WITHDRAWN', effective: 'IMMEDIATE' };
  }

  /** Credential or listing change from the verification source. Restrictive values apply at once on the approved content. Restoring goes through submit and a second person. */
  async setCredential(u: AuthUser, b: Record<string, unknown>) {
    const kind = String(b.kind ?? ''); const entityId = String(b.entityId ?? ''); const state = String(b.credentialState ?? ''); const listing = b.listingState ? String(b.listingState) : undefined;
    if (!['WITHDRAWN', 'EXPIRED'].includes(state) && !(listing && ['UNPUBLISHED', 'PAUSED'].includes(listing))) throw badRequest('RESTRICTIVE_ONLY', 'Only WITHDRAWN or EXPIRED credentials, or an UNPUBLISHED or PAUSED listing, can be applied directly');
    const r = await this.prisma.pv2G6SearchProjection.findUnique({ where: { kind_entityId: { kind, entityId } } }); if (!r) throw notFound('PROJECTION_NOT_FOUND', 'Projection not found'); this.authorize(u, r.market);
    const p = { ...(r.projection as unknown as PublicProjection), ...(['WITHDRAWN', 'EXPIRED'].includes(state) ? { credentialState: state as PublicProjection['credentialState'] } : {}), ...(listing ? { listingState: listing as PublicProjection['listingState'] } : {}) };
    await this.prisma.pv2G6SearchProjection.update({ where: { id: r.id }, data: { projection: p as never, contentHash: hashOf(p) } });
    await this.event('CREDENTIAL_OR_LISTING_RESTRICTED', entityId, `${state || listing}`, u.sub); await audit(this.prisma, u.sub, 'credential_restricted', r.id, { entityId, credentialState: state || undefined, listingState: listing });
    return { id: r.id, credentialState: p.credentialState, listingState: p.listingState, effective: 'IMMEDIATE' };
  }

  async list(u: AuthUser, q: { market?: string; state?: string }) {
    const market = market2(q.market); this.authorize(u, market);
    const rows = await this.prisma.pv2G6SearchProjection.findMany({ where: { market, ...(q.state ? { approvalState: q.state.toUpperCase() } : {}) }, orderBy: { updatedAt: 'desc' }, take: 200 });
    return { market, projections: rows.map((r) => ({ id: r.id, kind: r.kind, entityId: r.entityId, version: r.version, state: r.approvalState, hasPendingChange: !!r.pending, pendingBy: r.pendingBy, approvedBy: r.approvedBy, approvedAt: r.approvedAt, withdrawnReason: r.withdrawnReason })) };
  }

  async indexStatus() {
    const idx = await this.index();
    const states = await this.prisma.pv2G6SearchProjection.groupBy({ by: ['approvalState'], _count: { _all: true } });
    return { version: idx.version, builtAt: idx.builtAt, docs: idx.docs.length, excluded: idx.excluded, logHead: await this.head(), byState: Object.fromEntries(states.map((s) => [s.approvalState, s._count._all])), ranking: idx.ranking, lexicon: idx.lexicon };
  }
  async rebuild(u: AuthUser) { await this.event('REINDEX', null, 'manual rebuild', u.sub); const idx = await this.index(true); return { version: idx.version, docs: idx.docs.length }; }

  // ───────────── evaluation ─────────────

  /** Without a body: the reviewed synthetic fixtures against a fixture index (never touches live rows). With `queries`: a reviewed labeled set against the live approved index. */
  async runEvaluation(u: AuthUser, b: Record<string, unknown>) {
    const own = Array.isArray(b.queries) ? (b.queries as LabeledQuery[]).slice(0, 500) : null;
    if (own) for (const lq of own) if (typeof lq?.q !== 'string' || !Array.isArray(lq.relevant) || !(LOCALES as readonly string[]).includes(lq.locale)) throw badRequest('QUERIES_INVALID', 'Each labeled query needs q, locale and relevant');
    const market = market2(b.market ?? 'EG'); if (own) this.authorize(u, market);
    const idx = own ? await this.index() : buildIndex(PROJECTIONS, PLACES, FIXTURE_NOW);
    const report = evaluate(idx, own ?? LABELED, own ? new Date() : FIXTURE_NOW, { market, fixtureVersion: own ? 'REVIEWED_SET_SUPPLIED' : FIXTURE_VERSION, runs: 5 });
    const basis = own ? 'LIVE_INDEX_LABELED' : 'FIXTURE_TESTED';
    const row = await this.prisma.pv2G6SearchEvalRun.create({ data: { fixtureVersion: report.fixtureVersion, indexVersion: report.indexVersion, basis, report: report as never, createdBy: u.sub } });
    return { id: row.id, ...report, basis };
  }
  async latestEvaluation() { const r = await this.prisma.pv2G6SearchEvalRun.findFirst({ orderBy: { createdAt: 'desc' } }); return r ? { id: r.id, basis: r.basis, createdAt: r.createdAt, report: r.report } : { report: null }; }
}
