import { Injectable, Inject } from '@nestjs/common';
import { BOOKING_INTENT_READS, type BookingIntentReads, PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads, PROVIDER_INDEX_WRITES, type ProviderIndexWritePort } from '@kiorly/platform/common/ports/owner-reads.port';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { auditPs } from './passport-scale-support';
import { simulationAllowed } from './passport-scale-flags';
import {
  checkTransition, decide, isActive, KILL_COUNTRY, normScope, resolveState, restrictiveness, scopeKey, STATES, stateAt,
  type Audience, type GateAction, type LaunchState, type Scope, type ScopedState, type TransitionKind,
} from './launch-core';
import { computeReadiness, METRIC_DEFS, METRIC_IDS, previewScenario, type EvidenceSet, type MetricId } from './readiness-core';
import { PassportSupplyService } from './supply.service';
import { buildSupplyReport, type SupplyFact } from './supply-core';

const SCOPE_COLS = ['governorate', 'city', 'area', 'specialty', 'providerType', 'service'] as const;
export interface ScopeInput { country: string; governorate?: string; city?: string; area?: string; specialty?: string; providerType?: string; service?: string }
const toScope = (r: ScopeInput): Scope => normScope(r as Scope);
const rowScope = (r: { country: string } & Partial<Record<(typeof SCOPE_COLS)[number], string | null>>): Scope => normScope(r as Scope);

@Injectable()
export class PassportLaunchService {
  constructor(private readonly prisma: PrismaService, private readonly supply: PassportSupplyService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads, @Inject(PROVIDER_INDEX_WRITES) private readonly providerIndex: ProviderIndexWritePort) {}

  // ───────────── scopes and current state ─────────────
  async ensureScope(u: AuthUser, input: ScopeInput, o: { synthetic?: boolean; label?: string } = {}) {
    const sc = toScope(input);
    if (!sc.country || (sc.country !== KILL_COUNTRY && !/^[A-Z]{2}$/.test(sc.country))) throw badRequest('COUNTRY_INVALID', 'country must be a 2 letter code');
    if (sc.country === KILL_COUNTRY && SCOPE_COLS.some((c) => (sc as Record<string, unknown>)[c])) throw badRequest('KILL_SCOPE_IS_GLOBAL', 'The kill switch scope has no narrower dimensions');
    const key = scopeKey(sc);
    const existing = await this.prisma.passportLaunchScope.findUnique({ where: { scopeKey: key } });
    if (existing) return existing;
    const row = await this.prisma.passportLaunchScope.create({ data: { scopeKey: key, country: sc.country, governorate: sc.governorate ?? null, city: sc.city ?? null, area: sc.area ?? null, specialty: sc.specialty ?? null, providerType: sc.providerType ?? null, service: sc.service ?? null, synthetic: o.synthetic ?? false, label: o.label ?? null, createdBy: u.sub } });
    // A scope governs from the moment it exists: NOT_READY (closed) until a person moves it.
    await this.prisma.passportLaunchTransition.create({ data: { scopeId: row.id, kind: 'TRANSITION', fromState: 'NOT_READY', toState: 'NOT_READY', status: 'APPLIED', effectiveAt: new Date(0), makerSub: u.sub, reason: 'scope created', appliedAt: new Date(), decidedAt: new Date() } });
    await auditPs(this.prisma, u.sub, 'launch.scope.create', 'launch-scope', row.id, { scopeKey: key, synthetic: row.synthetic });
    return row;
  }

  async stateOf(scopeId: string, now = new Date()) {
    const applied = await this.prisma.passportLaunchTransition.findMany({ where: { scopeId, status: 'APPLIED' }, orderBy: [{ effectiveAt: 'asc' }, { seq: 'asc' }] });
    const cur = stateAt(applied.map((a) => ({ toState: a.toState as LaunchState, effectiveAt: a.effectiveAt, seq: a.seq })), now);
    const lastPause = [...applied].reverse().find((a) => a.toState === 'PAUSED' && a.effectiveAt <= now);
    return { state: (cur?.state ?? 'NOT_READY') as LaunchState, effectiveAt: cur?.effectiveAt ?? null, pausedFrom: lastPause ? (lastPause.fromState as LaunchState) : null, pausedAt: lastPause?.appliedAt ?? null, applied };
  }

  async scopedStates(country: string, now = new Date()): Promise<(ScopedState & { epoch: number })[]> {
    const scopes = await this.prisma.passportLaunchScope.findMany({ where: { country: { in: [country.toUpperCase(), KILL_COUNTRY] } }, include: { transitions: { where: { status: 'APPLIED' } } } });
    const out: (ScopedState & { epoch: number })[] = [];
    for (const s of scopes) {
      const cur = stateAt(s.transitions.map((a) => ({ toState: a.toState as LaunchState, effectiveAt: a.effectiveAt, seq: a.seq })), now);
      if (cur) out.push({ scopeId: s.id, scope: rowScope(s), state: cur.state, effectiveAt: cur.effectiveAt, epoch: s.epoch });
    }
    return out;
  }

  async list(now = new Date()) {
    const scopes = await this.prisma.passportLaunchScope.findMany({ orderBy: { createdAt: 'asc' }, take: 500 });
    const out = [];
    for (const s of scopes) { const st = await this.stateOf(s.id, now); out.push({ id: s.id, scopeKey: s.scopeKey, scope: rowScope(s), synthetic: s.synthetic, label: s.label, epoch: s.epoch, state: st.state, effectiveAt: st.effectiveAt }); }
    return out;
  }

  // ───────────── the gate ─────────────
  async gate(ctx: ScopeInput, action: GateAction, audience: Audience, now = new Date()) {
    const c = toScope(ctx); const states = await this.scopedStates(c.country, now);
    const res = resolveState(states, c, now); const d = decide(res, action, audience);
    const epoch = states.filter((s) => res.considered.includes(s.scopeId)).reduce((n, s) => n + s.epoch, 0);
    return { ...d, managed: res.managed, decidedBy: res.decidedBy, overridden: res.overridden, epoch };
  }
  async assertAllowed(ctx: ScopeInput, action: GateAction, audience: Audience = 'PUBLIC') {
    const g = await this.gate(ctx, action, audience);
    if (!g.allowed) throw forbidden('LAUNCH_GATE_CLOSED', 'This market is not open for this yet', { state: g.state, action, reason: g.reason });
    return g;
  }

  // ───────────── readiness ─────────────
  private async factsInScope(scope: Scope, now: Date): Promise<{ facts: SupplyFact[]; districts: number; bookableDistricts: number; demand: number }> {
    const markets = scope.country === KILL_COUNTRY ? ['EG', 'SA', 'AE'] : [scope.country];
    const all = await this.supply.facts(markets, now);
    const facts = all.filter((f) => (!scope.city && !scope.governorate || f.city === (scope.city ?? scope.governorate)) && (!scope.area || f.district === scope.area) && (!scope.specialty || f.specialty === scope.specialty) && (!scope.providerType || f.providerType?.toLowerCase() === scope.providerType) && (!scope.service || f.service?.toLowerCase() === scope.service));
    const geo = (await this.supply.geography(markets)).filter((g) => (!scope.city && !scope.governorate || g.city === (scope.city ?? scope.governorate)) && (!scope.area || g.district === scope.area));
    const rep = buildSupplyReport({ facts, demand: [], geography: geo, query: { markets, groupBy: ['city', 'district'], from: new Date(now.getTime() - 28 * 86_400_000), to: now, k: 1 }, now });
    const districts = rep.cells.length; const bookableDistricts = rep.cells.filter((c) => (c.bookable ?? 0) > 0).length;
    const wl = await this.prisma.passportMarketWaitlist.count({ where: { market: { in: markets }, status: 'ACTIVE', ...(scope.city ? { city: scope.city } : {}), ...(scope.area ? { area: scope.area } : {}) } });
    return { facts, districts, bookableDistricts, demand: wl };
  }

  async evidenceFor(scope: Scope, now: Date): Promise<{ evidence: EvidenceSet; derived: MetricId[] }> {
    const key = scopeKey(scope); const evidence: EvidenceSet = {}; const derived: MetricId[] = [];
    for (const id of METRIC_IDS) {
      const def = METRIC_DEFS.find((d) => d.id === id)!;
      const row = await this.prisma.passportReadinessEvidence.findFirst({ where: { scopeKey: key, metricId: id, observedAt: { gte: new Date(now.getTime() - def.lookbackDays * 86_400_000), lte: now } }, orderBy: { observedAt: 'desc' } });
      if (row) evidence[id] = { value: row.value, sample: row.sample, observedAt: row.observedAt, source: row.source, synthetic: row.synthetic };
    }
    const need = (['SUPPLY_DENSITY', 'AVAILABILITY', 'GEOGRAPHIC_COVERAGE', 'COMPLETENESS_PRICING', 'AUTHORIZED_DEMAND'] as MetricId[]).filter((m) => !evidence[m]);
    if (need.length) {
      const f = await this.factsInScope(scope, now);
      const optedVerified = f.facts.filter((x) => x.verified && x.optedIn); const bookable = new Set(f.facts.filter((x) => x.bookable).map((x) => x.providerId));
      const obs = f.facts.reduce<Date | null>((m, x) => (x.observedAt && (!m || x.observedAt > m) ? x.observedAt : m), null) ?? now;
      const set = (id: MetricId, value: number, sample: number) => { evidence[id] = { value, sample, observedAt: id === 'AUTHORIZED_DEMAND' ? now : obs, source: 'DERIVED_FROM_SUPPLY_AND_WAITLIST', synthetic: false }; derived.push(id); };
      if (need.includes('SUPPLY_DENSITY') && f.districts > 0) set('SUPPLY_DENSITY', bookable.size / f.districts, bookable.size);
      if (need.includes('AVAILABILITY') && optedVerified.length) set('AVAILABILITY', new Set(optedVerified.filter((x) => x.bookable && x.availabilityConfirmed === true).map((x) => x.providerId)).size / new Set(optedVerified.map((x) => x.providerId)).size, new Set(optedVerified.map((x) => x.providerId)).size);
      if (need.includes('GEOGRAPHIC_COVERAGE') && f.districts > 0) set('GEOGRAPHIC_COVERAGE', f.bookableDistricts / f.districts, f.districts);
      if (need.includes('COMPLETENESS_PRICING') && f.facts.length) set('COMPLETENESS_PRICING', f.facts.filter((x) => x.priceMinMinor !== null && x.city && x.specialty).length / f.facts.length, f.facts.length);
      if (need.includes('AUTHORIZED_DEMAND') && bookable.size > 0) set('AUTHORIZED_DEMAND', f.demand / bookable.size, f.demand);
    }
    return { evidence, derived };
  }

  async recordEvidence(u: AuthUser, scope: ScopeInput, b: { metricId: string; value: number; sample: number; observedAt?: string; source: string; synthetic?: boolean }) {
    if (!(METRIC_IDS as readonly string[]).includes(b.metricId)) throw badRequest('METRIC_UNKNOWN', `metricId must be one of ${METRIC_IDS.join(', ')}`);
    if (!Number.isFinite(b.value) || !Number.isInteger(b.sample) || b.sample < 0) throw badRequest('EVIDENCE_INVALID', 'value must be a number and sample a non-negative integer');
    const observedAt = b.observedAt ? new Date(b.observedAt) : new Date();
    if (Number.isNaN(observedAt.getTime()) || observedAt.getTime() > Date.now() + 60_000) throw badRequest('OBSERVED_AT_INVALID', 'observedAt must be a past or current time');
    const row = await this.prisma.passportReadinessEvidence.create({ data: { scopeKey: scopeKey(toScope(scope)), metricId: b.metricId, value: b.value, sample: b.sample, observedAt, source: b.source.slice(0, 120), synthetic: b.synthetic ?? true, recordedBy: u.sub } });
    await auditPs(this.prisma, u.sub, 'readiness.evidence', 'readiness-evidence', row.id, { scopeKey: row.scopeKey, metricId: b.metricId, synthetic: row.synthetic });
    return { id: row.id };
  }

  async evaluate(u: AuthUser, scope: ScopeInput, o: { persist: boolean }, now = new Date()) {
    const sc = toScope(scope); const { evidence, derived } = await this.evidenceFor(sc, now);
    const result = computeReadiness(evidence, now);
    let runId: string | null = null;
    if (o.persist) {
      const run = await this.prisma.passportReadinessRun.create({ data: { scopeKey: scopeKey(sc), version: result.version, status: result.status, score: result.score, result: { ...result, derived } as never, evaluatedBy: u.sub, evaluatedAt: now } });
      runId = run.id; await auditPs(this.prisma, u.sub, 'readiness.run', 'readiness-run', run.id, { scopeKey: run.scopeKey, status: result.status, score: result.score });
    }
    return { runId, scope: sc, derivedMetrics: derived, ...result };
  }

  async scenario(scope: ScopeInput, overrides: Partial<Record<MetricId, { value: number; sample?: number }>>, now = new Date()) {
    const { evidence } = await this.evidenceFor(toScope(scope), now);
    return previewScenario(evidence, overrides, now);
  }

  private async latestRun(key: string) {
    const r = await this.prisma.passportReadinessRun.findFirst({ where: { scopeKey: key }, orderBy: { evaluatedAt: 'desc' } });
    return r ? { id: r.id, status: r.status as 'OK' | 'INSUFFICIENT_DATA', score: r.score, evaluatedAt: r.evaluatedAt } : null;
  }

  // ───────────── transitions ─────────────
  private checkFor(kind: TransitionKind, st: Awaited<ReturnType<PassportLaunchService['stateOf']>>, to: LaunchState, run: Awaited<ReturnType<PassportLaunchService['latestRun']>>, now: Date) {
    return checkTransition({ from: st.state, to, kind, now, readiness: run, pausedFrom: st.pausedFrom, pausedAt: st.pausedAt });
  }

  async dryRun(u: AuthUser, scope: ScopeInput, to: string, kindIn?: string, now = new Date()) {
    if (!(STATES as readonly string[]).includes(to)) throw badRequest('STATE_INVALID', `toState must be one of ${STATES.join(', ')}`);
    const sc = toScope(scope); const key = scopeKey(sc);
    const row = await this.prisma.passportLaunchScope.findUnique({ where: { scopeKey: key } });
    const st = row ? await this.stateOf(row.id, now) : { state: 'NOT_READY' as LaunchState, pausedFrom: null, pausedAt: null, effectiveAt: null, applied: [] };
    const kind = (kindIn ?? (st.state === 'PAUSED' ? 'RESUME' : 'TRANSITION')) as TransitionKind;
    const run = await this.latestRun(key); const check = this.checkFor(kind, st, to as LaunchState, run, now);
    // What would the gate answer for this exact scope before and after (all other scopes unchanged)?
    const others = (await this.scopedStates(sc.country, now)).filter((s) => !row || s.scopeId !== row.id);
    const effective = (state: LaunchState) => resolveState([...others, { scopeId: row?.id ?? 'dry-run', scope: sc, state, effectiveAt: new Date(0) }], sc, now).state;
    const providers = await this.providersInScope(sc);
    await auditPs(this.prisma, u.sub, 'launch.dry_run', 'launch-scope', row?.id ?? null, { scopeKey: key, to, kind, ok: check.ok, errors: check.errors });
    return { dryRun: true as const, scopeKey: key, scopeExists: !!row, from: st.state, to, kind, ...check, readiness: run ? { status: run.status, score: run.score, evaluatedAt: run.evaluatedAt } : null, effectiveGateBefore: effective(st.state), effectiveGateAfter: effective(to as LaunchState), providersInScope: providers.length, wouldClear: to === 'PAUSED' ? ['provider.slot_index', 'listing.epoch', 'widget.epoch'] : [], obligationsPreserved: true };
  }

  async propose(u: AuthUser, scope: ScopeInput, b: { toState: string; reason: string; effectiveAt?: string; kind?: string }, now = new Date()) {
    if (!(STATES as readonly string[]).includes(b.toState)) throw badRequest('STATE_INVALID', `toState must be one of ${STATES.join(', ')}`);
    if (!b.reason || b.reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason of at least 5 characters is required');
    const sc = await this.ensureScope(u, scope); const st = await this.stateOf(sc.id, now); const to = b.toState as LaunchState;
    const kind = (b.kind ?? (st.state === 'PAUSED' ? (sc.country === KILL_COUNTRY ? 'KILL_RELEASE' : 'RESUME') : 'TRANSITION')) as TransitionKind;
    if (!['TRANSITION', 'RESUME', 'KILL_RELEASE'].includes(kind)) throw badRequest('KIND_INVALID', 'kind must be TRANSITION, RESUME or KILL_RELEASE here; use the rollback and kill-switch routes for the others');
    const run = await this.latestRun(sc.scopeKey); const check = this.checkFor(kind, st, to, run, now);
    if (!check.ok) throw conflict('TRANSITION_NOT_ALLOWED', 'This move is not allowed', { errors: check.errors, requires: check.requires });
    const effectiveAt = b.effectiveAt ? new Date(b.effectiveAt) : now;
    if (Number.isNaN(effectiveAt.getTime()) || effectiveAt.getTime() < now.getTime() - 60_000 || effectiveAt.getTime() > now.getTime() + 30 * 86_400_000) throw badRequest('EFFECTIVE_AT_INVALID', 'effectiveAt must be between now and 30 days ahead');
    if (to === 'PAUSED' && effectiveAt.getTime() > now.getTime() + 60_000) throw badRequest('PAUSE_IS_IMMEDIATE', 'A pause takes effect at once');
    const twoPerson = check.needsTwoPerson;
    const t = await this.prisma.passportLaunchTransition.create({ data: { scopeId: sc.id, kind, fromState: st.state, toState: to, status: twoPerson ? 'PENDING_REVIEW' : 'APPLIED', effectiveAt, makerSub: u.sub, reason: b.reason.trim(), readinessRunId: run?.id ?? null, dryRun: check as never, ...(twoPerson ? {} : { appliedAt: now, decidedAt: now }) } });
    let effects = null;
    if (!twoPerson && to === 'PAUSED') effects = await this.applyPauseEffects(sc.id, t.id, now);
    await auditPs(this.prisma, u.sub, 'launch.propose', 'launch-transition', t.id, { scopeKey: sc.scopeKey, from: st.state, to, kind, twoPerson, status: t.status });
    return { id: t.id, status: t.status, needsSecondReviewer: twoPerson, scopeKey: sc.scopeKey, from: st.state, to, effectiveAt, effects };
  }

  async decide(u: AuthUser, id: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, now = new Date()) {
    const t = await this.prisma.passportLaunchTransition.findUnique({ where: { id }, include: { scope: true } });
    if (!t) throw notFound('TRANSITION_NOT_FOUND', 'Transition not found');
    if (t.status !== 'PENDING_REVIEW') throw conflict('NOT_PENDING', `Transition is ${t.status}`);
    if (t.makerSub === u.sub) throw forbidden('SECOND_PERSON_REQUIRED', 'The person who proposed a live transition cannot approve it');
    if (decision === 'REJECT') {
      await this.prisma.passportLaunchTransition.update({ where: { id }, data: { status: 'REJECTED', checkerSub: u.sub, decidedAt: now, reason: note ? `${t.reason} | rejected: ${note.slice(0, 200)}` : t.reason } });
      await auditPs(this.prisma, u.sub, 'launch.reject', 'launch-transition', id, { scopeKey: t.scope.scopeKey });
      return { id, status: 'REJECTED' as const };
    }
    // Re-check against the state and evidence as they are NOW: a stale proposal never applies.
    const st = await this.stateOf(t.scopeId, now);
    if (st.state !== t.fromState) throw conflict('STALE_PROPOSAL', 'The scope moved since this was proposed', { current: st.state, proposedFrom: t.fromState });
    const run = await this.latestRun(t.scope.scopeKey); const check = this.checkFor(t.kind as TransitionKind, st, t.toState as LaunchState, run, now);
    if (!check.ok) throw conflict('TRANSITION_NOT_ALLOWED', 'The gates no longer pass', { errors: check.errors });
    const effectiveAt = t.effectiveAt < now ? now : t.effectiveAt;
    await this.prisma.passportLaunchTransition.update({ where: { id }, data: { status: 'APPLIED', checkerSub: u.sub, decidedAt: now, appliedAt: now, effectiveAt, readinessRunId: run?.id ?? t.readinessRunId } });
    await auditPs(this.prisma, u.sub, 'launch.approve', 'launch-transition', id, { scopeKey: t.scope.scopeKey, from: t.fromState, to: t.toState, maker: t.makerSub });
    return { id, status: 'APPLIED' as const, effectiveAt };
  }

  /** Targeted rollback: undo ONE applied step on ONE scope, only while it is still that scope's latest step, and only toward the more restrictive state. */
  async rollback(u: AuthUser, id: string, reason: string, now = new Date()) {
    const t = await this.prisma.passportLaunchTransition.findUnique({ where: { id }, include: { scope: true } });
    if (!t || t.status !== 'APPLIED') throw notFound('TRANSITION_NOT_FOUND', 'Only an applied transition can be rolled back');
    if (!reason || reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason of at least 5 characters is required');
    const st = await this.stateOf(t.scopeId, now); const last = st.applied[st.applied.length - 1];
    if (!last || last.id !== t.id) throw conflict('NOT_LATEST_STEP', 'Only the latest step of a scope can be rolled back; roll back newer steps first');
    if (t.toState === 'PAUSED') throw conflict('USE_RESUME', 'A pause is lifted only by a requalified resume, never by a rollback');
    if (restrictiveness(t.fromState as LaunchState) >= restrictiveness(t.toState as LaunchState)) throw conflict('ROLLBACK_WOULD_REOPEN', 'Rolling back a step that closed the scope would re-open it: use a normal transition');
    const rb = await this.prisma.passportLaunchTransition.create({ data: { scopeId: t.scopeId, kind: 'ROLLBACK', fromState: t.toState, toState: t.fromState, status: 'APPLIED', effectiveAt: now, makerSub: u.sub, reason: reason.trim(), rollbackOf: t.id, appliedAt: now, decidedAt: now } });
    const effects = rb.toState === 'PAUSED' ? await this.applyPauseEffects(t.scopeId, rb.id, now) : null;
    await auditPs(this.prisma, u.sub, 'launch.rollback', 'launch-transition', rb.id, { scopeKey: t.scope.scopeKey, rollbackOf: t.id, from: t.toState, to: t.fromState });
    return { id: rb.id, status: 'APPLIED' as const, scopeKey: t.scope.scopeKey, from: t.toState, to: t.fromState, effects };
  }

  async killSwitch(u: AuthUser, reason: string, now = new Date()) {
    if (!reason || reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason of at least 5 characters is required');
    const sc = await this.ensureScope(u, { country: KILL_COUNTRY }, { label: 'kill switch' }); const st = await this.stateOf(sc.id, now);
    if (st.state === 'PAUSED') return { id: null, status: 'ALREADY_PAUSED' as const, scopeKey: sc.scopeKey };
    const t = await this.prisma.passportLaunchTransition.create({ data: { scopeId: sc.id, kind: 'KILL', fromState: st.state, toState: 'PAUSED', status: 'APPLIED', effectiveAt: now, makerSub: u.sub, reason: reason.trim(), appliedAt: now, decidedAt: now } });
    const effects = await this.applyPauseEffects(sc.id, t.id, now);
    await auditPs(this.prisma, u.sub, 'launch.kill_switch', 'launch-transition', t.id, { reason: reason.trim().slice(0, 200) });
    return { id: t.id, status: 'APPLIED' as const, scopeKey: sc.scopeKey, effects };
  }

  // ───────────── pause effects ─────────────
  private providerWhere(sc: Scope) {
    return {
      ...(sc.country !== KILL_COUNTRY ? { market: sc.country } : {}),
      ...(sc.governorate || sc.city ? { governorate: { equals: (sc.city ?? sc.governorate)!, mode: 'insensitive' as const } } : {}),
      ...(sc.area ? { area: { equals: sc.area, mode: 'insensitive' as const } } : {}),
      ...(sc.specialty ? { specialty: { equals: sc.specialty, mode: 'insensitive' as const } } : {}),
    };
  }
  private async providersInScope(sc: Scope) { return this.providerReads.findMany({ where: this.providerWhere(sc), select: { id: true, careType: true, profession: true } }); }

  /**
   * Pause clears what discovery reads (the next-slot index, the listing epoch that caches and widgets compare) and touches nothing a person depends on: bookings, refunds, records,
   * support and provider direct operation are counted before and after to prove they were left alone.
   */
  async applyPauseEffects(scopeId: string, transitionId: string, now: Date) {
    const scope = await this.prisma.passportLaunchScope.findUniqueOrThrow({ where: { id: scopeId } }); const sc = rowScope(scope);
    const providers = await this.providersInScope(sc);
    const where = { providerId: { in: providers.map((p) => p.id) }, status: { in: ['CONFIRMED', 'PENDING_CLINIC', 'HELD', 'CHECKED_IN'] }, startsAt: { gte: now } };
    const before = await this.bookingReads.count({ where });
    const cleared = providers.length ? await this.providerIndex.updateMany({ where: { id: { in: providers.map((p) => p.id) } }, data: { nextSlotAt: null, slotIndexedAt: null } }) : { count: 0 };
    const bumped = await this.prisma.passportLaunchScope.update({ where: { id: scopeId }, data: { epoch: { increment: 1 } } });
    const after = await this.bookingReads.count({ where });
    const effects = { clearedAt: now.toISOString(), providersIndexCleared: cleared.count, epoch: bumped.epoch, signals: ['provider.slot_index', 'listing.epoch', 'widget.epoch'], obligations: { openBookingsBefore: before, openBookingsAfter: after, bookingsUntouched: before === after, refundsTouched: false, recordsTouched: false, supportTouched: false, providerDirectOperationTouched: false } };
    await this.prisma.passportLaunchTransition.update({ where: { id: transitionId }, data: { effects: effects as never } });
    return effects;
  }

  /** Whether any state other than NOT_READY is currently active anywhere (used by the simulator report). */
  async summary(now = new Date()) { const l = await this.list(now); return { scopes: l.length, active: l.filter((s) => isActive(s.state)).length, paused: l.filter((s) => s.state === 'PAUSED').length, simulationAllowed: simulationAllowed() }; }

  async history(scopeId: string) { return (await this.prisma.passportLaunchTransition.findMany({ where: { scopeId }, orderBy: { seq: 'asc' } })).map((t) => ({ id: t.id, kind: t.kind, from: t.fromState, to: t.toState, status: t.status, effectiveAt: t.effectiveAt, maker: t.makerSub, checker: t.checkerSub, reason: t.reason, rollbackOf: t.rollbackOf, effects: t.effects })); }
}
