import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportLaunchService, passportScaleOn } from '../passport-scale/passport-scale-public';
import { auditV2 } from './passport-v2-g5-support';
import { MODES, exerciseShadow, modeTransition, modeTransitionTable, modeView, pauseMatrix, resolveMostRestrictive, type Mode, type V2Context, type V2Scope } from './shadow-core';

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const envAllowsShadow = (): boolean => ['test', 'dev', 'local'].includes((process.env.SITE_ENVIRONMENT ?? 'local').toLowerCase());

/**
 * PASSPORT_V2 s18: Shadow Mode on top of ps-07 launch scopes. Modes are a view of the existing launch state plus a shadow overlay; transitions are launch-core's. The synthetic world lives in
 * memory only: a run writes ONE proof row and nothing else, and the live-table counters sampled before and after must be identical.
 */
@Injectable()
export class PassportV2ShadowService {
  constructor(private readonly prisma: PrismaService, private readonly launch: PassportLaunchService) {}

  private async ext(scopeId: string) { return this.prisma.passportV2ScopeExt.findUnique({ where: { scopeId } }); }
  async modeOfScope(scopeId: string, now = new Date()) {
    const scope = await this.prisma.passportLaunchScope.findUnique({ where: { id: scopeId } }); if (!scope) throw notFound('SCOPE_NOT_FOUND', 'Scope not found');
    const st = await this.launch.stateOf(scopeId, now); const ext = await this.ext(scopeId);
    const ev = await this.prisma.passportReadinessRun.findFirst({ where: { scopeKey: scope.scopeKey }, orderBy: { evaluatedAt: 'desc' } }).catch(() => null);
    const readiness = ev ? { score: (ev as { score?: number | null }).score ?? null, status: ((ev as { status?: string }).status === 'OK' ? 'OK' : 'INSUFFICIENT_DATA') as 'OK' | 'INSUFFICIENT_DATA' } : { score: null, status: 'NONE' as const };
    return { scopeId, ...modeView(st.state, ext?.shadowOverlay ?? false, readiness), branch: ext?.branch ?? null, product: ext?.product ?? null };
  }
  /** Toggle the overlay. Only on a NOT_READY scope, only in isolated TEST/local, no readiness or second person (live stays closed). */
  async setOverlay(u: AuthUser, scopeId: string, on: boolean, now = new Date()) {
    const m = await this.modeOfScope(scopeId, now);
    const c = modeTransition(on ? 'DISABLED' : 'SHADOW', on ? 'SHADOW' : 'DISABLED', { now, shadowEnvAllowed: envAllowsShadow() });
    if (!c.ok) throw forbidden(c.errors[0], 'Shadow Mode is only available in isolated TEST');
    if (m.state !== 'NOT_READY') throw conflict('SHADOW_ONLY_ON_CLOSED_SCOPE', 'Shadow overlay applies only while the scope is NOT_READY', { state: m.state });
    await this.prisma.passportV2ScopeExt.upsert({ where: { scopeId }, create: { scopeId, shadowOverlay: on, changedBy: u.sub }, update: { shadowOverlay: on, changedBy: u.sub } });
    await auditV2(this.prisma, u.sub, on ? 'shadow.enable' : 'shadow.disable', 'launch-scope', scopeId, {});
    return this.modeOfScope(scopeId, now);
  }
  async setDimensions(u: AuthUser, scopeId: string, b: { branch?: string | null; product?: string | null }) {
    for (const k of ['branch', 'product'] as const) if (b[k] != null && !ID.test(b[k]!)) throw badRequest('DIMENSION_INVALID', `${k} is invalid`);
    if (!(await this.prisma.passportLaunchScope.findUnique({ where: { id: scopeId } }))) throw notFound('SCOPE_NOT_FOUND', 'Scope not found');
    await this.prisma.passportV2ScopeExt.upsert({ where: { scopeId }, create: { scopeId, branch: b.branch ?? null, product: b.product ?? null, changedBy: u.sub }, update: { branch: b.branch ?? null, product: b.product ?? null, changedBy: u.sub } });
    return this.modeOfScope(scopeId);
  }
  /** Dry check of a mode move through the single authoritative table; nothing is applied (applying stays with ps-07's reviewed transition flow). */
  async check(scopeId: string, to: Mode, now = new Date()) {
    if (!(MODES as readonly string[]).includes(to)) throw badRequest('MODE_INVALID', `mode must be one of ${MODES.join(', ')}`);
    const m = await this.modeOfScope(scopeId, now); const run = await this.prisma.passportReadinessRun.findFirst({ where: { scopeKey: (await this.prisma.passportLaunchScope.findUnique({ where: { id: scopeId } }))!.scopeKey }, orderBy: { evaluatedAt: 'desc' } }).catch(() => null);
    const readiness = run ? { status: ((run as { status?: string }).status === 'OK' ? 'OK' : 'INSUFFICIENT_DATA') as 'OK' | 'INSUFFICIENT_DATA', score: (run as { score?: number | null }).score ?? null, evaluatedAt: (run as { evaluatedAt: Date }).evaluatedAt } : null;
    const st = await this.launch.stateOf(scopeId, now);
    return { from: m.mode, to, ...modeTransition(m.mode, to, { now, readiness, shadowEnvAllowed: envAllowsShadow(), pausedFrom: st.pausedFrom, pausedAt: st.pausedAt }), readinessSeparate: m.readiness };
  }
  table(now = new Date()) { return { authority: 'passport-scale/launch-core#checkTransition', pairs: modeTransitionTable(now, envAllowsShadow()), pause: pauseMatrix() }; }

  /** Most restrictive across every applicable scope (market, district, specialty, product, branch). */
  async resolve(ctx: V2Context, now = new Date()) {
    const states = await this.launch.scopedStates(ctx.country, now);
    const exts = await this.prisma.passportV2ScopeExt.findMany({ where: { scopeId: { in: states.map((s) => s.scopeId) } } });
    const scopes: V2Scope[] = states.map((s) => { const e = exts.find((x) => x.scopeId === s.scopeId); return { scopeId: s.scopeId, state: s.state, effectiveAt: s.effectiveAt, scope: { ...s.scope, branch: e?.branch ?? null, product: e?.product ?? null }, shadowOverlay: e?.shadowOverlay ?? false }; });
    return resolveMostRestrictive(scopes, ctx, now);
  }

  private async liveSample() {
    const p = this.prisma;
    const [reservations, reservationEvents, slots, reviews, listings, waitlist, growth, outbox, audit] = await Promise.all([
      p.passportReservation.count(), p.passportReservationEvent.count(), p.passportCapacitySlot.count(), p.passportReview.count(), p.passportListingVersion.count(), p.passportMarketWaitlist.count(), p.passportGrowthEvent.count(),
      p.outboxEvent.count(), p.passportReservation.aggregate({ _sum: { version: true } }),
    ]);
    return { reservations, reservationEvents, slots, reviews, listings, waitlist, growth, outbox, reservationVersions: audit._sum.version ?? 0 };
  }
  async run(u: AuthUser, b: { seed?: number; providers?: number; load?: number; maxBookings?: number }) {
    if (!envAllowsShadow()) throw forbidden('SHADOW_ONLY_IN_ISOLATED_TEST', 'Shadow runs are only allowed in isolated TEST');
    const providers = Math.min(Math.max(b.providers ?? 40, 5), 500), load = Math.min(Math.max(b.load ?? 0, 0), 5000), maxBookings = Math.min(Math.max(b.maxBookings ?? 500, 1), 2000), seed = Number.isInteger(b.seed) ? b.seed! : 7;
    const before = await this.liveSample(); const metricsBefore = { waitlistActive: await this.prisma.passportMarketWaitlist.count({ where: { status: 'ACTIVE' } }), growthEvents: before.growth };
    const r = exerciseShadow({ seed, providers, load, maxBookings, liveBefore: before, liveAfter: () => before, commercialBefore: metricsBefore, commercialAfter: () => metricsBefore });
    // re-sample AFTER the run (awaited) and compare; exerciseShadow ran synchronously with no handle to the database at all
    const after = await this.liveSample(); const unchanged = JSON.stringify(before) === JSON.stringify(after);
    r.proof.liveFixtureUnchanged = unchanged; r.proof.commercialMetricsUnchanged = unchanged;
    r.proof.zeroLiveMutations = r.proof.liveCalls === 0 && unchanged && r.proof.sinkOnlySynthetic && r.proof.publicIndexDocs === 0 && r.proof.publicReviews === 0 && r.proof.ledgerBalanced && r.proof.ids === 'ALL_SHADOW_PREFIXED';
    const row = await this.prisma.passportV2ShadowRun.create({ data: { seed, providers, load, maxBookings, steps: r.steps as never, proof: { ...r.proof, liveSampleBefore: before, liveSampleAfter: after, concurrentLiveTrafficWouldShowAsChange: true } as never, zeroLive: r.proof.zeroLiveMutations, createdBy: u.sub } });
    await auditV2(this.prisma, u.sub, 'shadow.run', 'shadow-run', row.id, { zeroLive: row.zeroLive });
    return { id: row.id, zeroLive: row.zeroLive, proof: r.proof, steps: r.steps, counters: r.world.counters, sinkMessages: r.world.sink.length, ledgerEntries: r.world.ledger.length, scaleLabel: 'in-memory synthetic world, bounded; not a capacity result' };
  }
  async runs() { return (await this.prisma.passportV2ShadowRun.findMany({ orderBy: { createdAt: 'desc' }, take: 50 })).map((r) => ({ id: r.id, zeroLive: r.zeroLive, seed: r.seed, providers: r.providers, load: r.load, createdAt: r.createdAt })); }
  enabledNote() { return { launchGateAreaOn: passportScaleOn('LAUNCH') }; }
}
