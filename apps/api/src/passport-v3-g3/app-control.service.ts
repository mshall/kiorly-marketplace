import { Injectable } from '@nestjs/common';
import { PatientProfileReads } from '../common/patient-profile-reads';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { modeOf } from '../passport-v2-g5/passport-v2-g5-public';
import { PassportLaunchService } from '../passport-scale/passport-scale-public';
import { resolveState } from '../passport-scale/passport-scale-public';
import { egOverlayModes, optIn, participationMove, reservationSource, type OptInInput, type Participation } from './activation-core';
import { diffConfig, resolveConfig, seal, validateForPublish, type ConfigStatus } from './config-core';
import { fixturePersonas, previewConfig, syntheticPopulation, type ModeResolver } from './preview-core';
import { accountKeyOf, auditV3, cohortKeyOf, fixturesAllowed, siteEnv } from './passport-v3-g3-flags';
import { evaluateAll, recheck, MODULES, type ConfigDoc, type EvalContext, type MarketMode, type ModuleKey, type Platform, type SensitiveAction } from './visibility-core';

const COUNTRIES = ['EG', 'SA', 'AE'];
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
export const CURRENT_TERMS_VERSION = process.env.PASSPORT_V3_MARKETPLACE_TERMS_VERSION ?? 'terms-2026-12';

@Injectable()
export class AppControlService {
  constructor(private readonly prisma: PrismaService, private readonly launch: PassportLaunchService, private readonly profiles: PatientProfileReads, private readonly profileOps: PatientProfileOps) {}

  // ───────────── current configuration ─────────────
  /** Highest APPROVED version that is effective now and not expired. Validation is re-run: a stored row that fails it is ignored (safe default applies). */
  async current(now = new Date()): Promise<ConfigDoc | null> {
    const rows = await this.prisma.passportV3ConfigVersion.findMany({ where: { env: siteEnv(), status: 'APPROVED', effectiveAt: { lte: now }, expiresAt: { gt: now } }, orderBy: { version: 'desc' }, take: 5 });
    for (const r of rows) { const res = resolveConfig({ incoming: r.body, now, env: siteEnv() }); if (res.status === 'FRESH' || res.status === 'CONFLICT') return res.doc; }
    return null;
  }

  /** Market mode for one place and service as the V2 launch scopes resolve it. No applicable scope = DISABLED (the safe reading for commerce). */
  async marketModes(now = new Date()): Promise<ModeResolver> {
    const per: Record<string, Awaited<ReturnType<PassportLaunchService['scopedStates']>>> = {};
    for (const c of COUNTRIES) per[c] = await this.launch.scopedStates(c, now);
    return (country, vertical, district) => {
      const res = resolveState(per[country] ?? [], { country, area: district, providerType: vertical } as never, now);
      return res.state === 'UNMANAGED' ? 'DISABLED' : modeOf(res.state, false);
    };
  }

  // ───────────── operator: preview, propose, approve, kill, rollback ─────────────
  private parse(u: AuthUser, b: Record<string, unknown>, now: Date) {
    const v = validateForPublish(b.config, now);
    if (!v.doc) throw badRequest('CONFIG_INVALID', 'The configuration is not valid', { issues: v.issues });
    const doc = v.doc;
    if (doc.env !== siteEnv()) throw badRequest('CONFIG_ENV_MISMATCH', 'Configuration environment differs from this environment', { expected: siteEnv() });
    return { doc, owner: str(b.owner) || u.sub, reason: str(b.reason) };
  }
  async preview(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    if (!fixturesAllowed()) throw forbidden('PREVIEW_SYNTHETIC_ONLY', 'Preview runs on a synthetic population in local or test only');
    const { doc, owner, reason } = this.parse(u, b, now);
    const modes: ModeResolver = b.useOverlayModes === true ? egOverlayModes : await this.marketModes(now);
    const cur = await this.current(now);
    const r = previewConfig({ current: cur, candidate: doc, population: syntheticPopulation(Number(b.seed) || 1, 3000, siteEnv(), modes), personas: fixturePersonas(siteEnv(), modes), now, owner, reason });
    await auditV3(this.prisma, 'CONFIG', 'config', `v${doc.version}`, 'PREVIEW', u.sub, { errors: r.errors, impacted: r.impactedPeople, needsSecondApprover: r.needsSecondApprover });
    return r;
  }
  private async nextVersion(): Promise<number> { const m = await this.prisma.passportV3ConfigVersion.aggregate({ where: { env: siteEnv() }, _max: { version: true } }); return (m._max.version ?? 0) + 1; }

  async propose(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    const { doc, owner, reason } = this.parse(u, b, now);
    const pr = await this.preview(u, b, now).catch(async (e) => { if (!fixturesAllowed()) return null; throw e; });
    if (pr && pr.errors.length) throw badRequest('PREVIEW_ERRORS', 'Fix the preview errors first', { errors: pr.errors });
    // Outside TEST there is no synthetic preview: every publish needs a second person.
    const needs = pr ? pr.needsSecondApprover : true;
    const row = await this.prisma.passportV3ConfigVersion.create({ data: { env: doc.env, version: doc.version, status: needs ? 'PENDING_APPROVAL' : 'APPROVED', body: doc as never, checksum: doc.checksum!, owner, reason, kind: 'PUBLISH', rollbackOf: doc.rollbackOf ?? null, makerSub: u.sub, approvedAt: needs ? null : now, effectiveAt: new Date(doc.effectiveAt), expiresAt: new Date(doc.expiresAt) } }).catch((e) => { if (String(e?.code) === 'P2002') throw conflict('VERSION_EXISTS', 'That version already exists; use the next version'); throw e; });
    await auditV3(this.prisma, 'CONFIG', 'config', row.id, needs ? 'PROPOSED' : 'AUTO_APPROVED_NARROWING', u.sub, { version: row.version, approvalReasons: pr?.approvalReasons ?? ['NO_PREVIEW_OUTSIDE_TEST'] });
    return { id: row.id, version: row.version, status: row.status, needsSecondApprover: needs, approvalReasons: pr?.approvalReasons ?? ['NO_PREVIEW_OUTSIDE_TEST'] };
  }
  async decide(u: AuthUser, id: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, now = new Date()) {
    const r = await this.prisma.passportV3ConfigVersion.findUnique({ where: { id } }); if (!r) throw notFound('CONFIG_NOT_FOUND', 'No such configuration version');
    if (r.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'Only a pending version can be decided', { status: r.status });
    if (r.makerSub === u.sub) throw forbidden('SECOND_PERSON_REQUIRED', 'The approver must be a different person than the maker');
    if (decision === 'REJECT' && !note?.trim()) throw badRequest('NOTE_REQUIRED', 'A rejection needs a note');
    if (decision === 'APPROVE' && r.expiresAt <= now) throw conflict('EXPIRED', 'This version has already expired');
    const upd = await this.prisma.passportV3ConfigVersion.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: decision === 'APPROVE' ? { status: 'APPROVED', approverSub: u.sub, approvedAt: now } : { status: 'REJECTED', approverSub: u.sub, rejectedNote: note } });
    if (upd.count !== 1) throw conflict('NOT_PENDING', 'Decided by someone else meanwhile');
    await auditV3(this.prisma, 'CONFIG', 'config', id, decision, u.sub, { version: r.version });
    return { id, version: r.version, status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
  }
  /** Kill switch: a narrowing step, effective at once, no second person (stopping is never delayed). Releasing it is an ordinary publish and needs approval. */
  async kill(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    const reason = str(b.reason); if (reason.length < 10) throw badRequest('REASON_REQUIRED', 'Give a reason of at least 10 characters');
    const modes = (Array.isArray(b.modules) && b.modules.length ? b.modules : ['*']) as (ModuleKey | '*')[];
    if (!modes.every((m) => m === '*' || (MODULES as readonly string[]).includes(m))) throw badRequest('MODULE_INVALID', 'Unknown module');
    const cur = (await this.current(now)) ?? undefined; const version = await this.nextVersion();
    const base = cur ?? { schema: 1 as const, version: 0, env: siteEnv(), issuedAt: now.toISOString(), effectiveAt: now.toISOString(), expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(), rules: [], kill: null };
    const doc = seal({ schema: 1, version, env: siteEnv(), issuedAt: now.toISOString(), effectiveAt: now.toISOString(), expiresAt: new Date(Math.max(Date.parse(base.expiresAt), now.getTime() + 86_400_000)).toISOString(), rules: base.rules, kill: { modules: [...new Set([...(base.kill?.modules ?? []), ...modes])], reason } });
    const row = await this.prisma.passportV3ConfigVersion.create({ data: { env: doc.env, version, status: 'APPROVED', body: doc as never, checksum: doc.checksum!, owner: u.sub, reason, kind: 'KILL', makerSub: u.sub, approvedAt: now, effectiveAt: now, expiresAt: new Date(doc.expiresAt) } });
    await auditV3(this.prisma, 'CONFIG', 'config', row.id, 'KILL', u.sub, { version, modules: modes });
    return { id: row.id, version, status: 'APPROVED', killed: doc.kill!.modules };
  }
  /** Rollback creates a NEW higher version carrying an earlier body. Going to a more open state needs a second person like any publish. */
  async rollback(u: AuthUser, targetVersion: number, reason: string, now = new Date()) {
    if (reason.trim().length < 10) throw badRequest('REASON_REQUIRED', 'Give a reason of at least 10 characters');
    const t = await this.prisma.passportV3ConfigVersion.findUnique({ where: { env_version: { env: siteEnv(), version: targetVersion } } }); if (!t || !['APPROVED', 'SUPERSEDED'].includes(t.status)) throw notFound('ROLLBACK_TARGET_NOT_FOUND', 'Only an approved earlier version can be restored');
    const old = t.body as unknown as ConfigDoc; const version = await this.nextVersion();
    const doc = seal({ ...old, version, issuedAt: now.toISOString(), effectiveAt: now.toISOString(), expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(), rollbackOf: targetVersion, checksum: undefined } as never);
    const cur = await this.current(now); const d = diffConfig(cur, doc);
    const out = await this.propose(u, { config: doc, owner: u.sub, reason }, now);
    await auditV3(this.prisma, 'CONFIG', 'config', out.id, 'ROLLBACK', u.sub, { to: targetVersion, from: cur?.version ?? 0, changedRules: d.changed.length });
    return { ...out, rollbackOf: targetVersion };
  }
  async list() { return (await this.prisma.passportV3ConfigVersion.findMany({ where: { env: siteEnv() }, orderBy: { version: 'desc' }, take: 50, select: { id: true, version: true, status: true, kind: true, owner: true, reason: true, rollbackOf: true, makerSub: true, approverSub: true, effectiveAt: true, expiresAt: true, checksum: true } })); }
  async audit(limit = 100) { return this.prisma.passportV3Audit.findMany({ where: { domain: 'CONFIG' }, orderBy: { createdAt: 'desc' }, take: Math.min(limit, 500) }); }

  // ───────────── the app: its configuration, derived on the server ─────────────
  private async contextFor(u: AuthUser, q: Record<string, unknown>, conf: 'CONFIRMED' | 'UNCERTAIN', now: Date): Promise<EvalContext> {
    const profileMarket = await this.profiles.marketOf(u.sub);
    const country = (str(q.country) || profileMarket || 'EG').toUpperCase();
    const modes = await this.marketModes(now);
    const vertical = str(q.vertical).toLowerCase() || undefined; const district = str(q.district).toLowerCase() || undefined;
    const part = await this.prisma.passportV3Participation.findFirst({ where: { accountKey: accountKeyOf(u.sub), region: country, ...(vertical ? { service: vertical } : {}), OR: [{ invited: true }, { state: 'OPTED_IN' }] }, select: { id: true } });
    const platform = (['ios', 'android', 'web'] as const).includes(q.platform as never) ? (q.platform as Platform) : 'web';
    const build = Number.isInteger(Number(q.build)) && str(q.build) !== '' ? Number(q.build) : undefined;
    return {
      env: siteEnv(), country, homeMarket: (profileMarket ?? country).toUpperCase(), governorate: str(q.governorate).toLowerCase() || undefined, city: str(q.city).toLowerCase() || undefined, district, vertical, service: str(q.service).toLowerCase() || undefined,
      platform, build, cohorts: [], cohortKey: cohortKeyOf(u.sub), internal: false /* staff and test personas are never inferred from a client claim */, invited: !!part, marketMode: modes(country, vertical, district), confidence: conf,
    };
  }
  /** What a signed-in app receives. The client sends where it is and what it is; the server decides everything else (market, cohort, audience). */
  async clientConfig(u: AuthUser, q: Record<string, unknown>, now = new Date()) {
    const doc = await this.current(now); const res = resolveConfig({ incoming: doc ?? undefined, now, env: siteEnv() });
    const ctx = await this.contextFor(u, q, res.confidence, now);
    const decisions = evaluateAll(res.doc, ctx);
    return { configVersion: res.doc.version, checksum: res.doc.checksum, status: res.status satisfies ConfigStatus, confidence: res.confidence, expiresAt: res.doc.expiresAt, maxCacheSeconds: 900, issuedAt: now.toISOString(), modules: decisions, reasons: res.reasons, note: 'Visibility is not entitlement. Every sensitive action is checked again on the server.' };
  }
  async recheck(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    const module = str(b.module).toUpperCase() as ModuleKey; const action = str(b.action).toUpperCase() as SensitiveAction;
    if (!(MODULES as readonly string[]).includes(module)) throw badRequest('MODULE_INVALID', 'Unknown module');
    if (!['OPEN_LINK', 'VIEW', 'START_BOOKING', 'PAY', 'CONFIRM_BOOKING', 'JOIN_WAITLIST', 'OPT_IN', 'RESCHEDULE_EXISTING', 'REFUND', 'VIEW_RESULT', 'COMPLAINT'].includes(action)) throw badRequest('ACTION_INVALID', 'Unknown action');
    const doc = await this.current(now); const res = resolveConfig({ incoming: doc ?? undefined, now, env: siteEnv() });
    const r = recheck(res.doc, module, action, await this.contextFor(u, b, res.confidence, now));
    return { allowed: r.allowed, reason: r.reason, visibility: r.decision.visibility, configVersion: res.doc.version, sideEffects: 'NONE' };
  }

  // ───────────── s08 participation ─────────────
  async myParticipation(u: AuthUser) { return this.prisma.passportV3Participation.findMany({ where: { accountKey: accountKeyOf(u.sub) }, select: { region: true, service: true, state: true, termsVersion: true, optedInAt: true, withdrawnAt: true, invited: true } }); }
  private async decisionAllows(u: AuthUser, region: string, service: string, district: string | undefined, now: Date) {
    const doc = await this.current(now); const res = resolveConfig({ incoming: doc ?? undefined, now, env: siteEnv() });
    const c = await this.contextFor(u, { country: region, vertical: service, district }, res.confidence, now);
    const d = evaluateAll(res.doc, c).DISCOVER; return { c, d, allows: d.nav === 'FULL' && d.allowNewCommerce };
  }
  async showTerms(u: AuthUser, region: string, service: string, district?: string, now = new Date()) {
    const { d } = await this.decisionAllows(u, region, service, district || undefined, now);
    const key = accountKeyOf(u.sub);
    const row = await this.prisma.passportV3Participation.upsert({ where: { accountKey_region_service: { accountKey: key, region, service } }, update: {}, create: { accountKey: key, region, service, state: 'NOT_ASKED' } });
    if (!['NOT_ASKED', 'DECLINED', 'WITHDRAWN', 'TERMS_SHOWN'].includes(row.state)) return { state: row.state, termsVersion: row.termsVersion };
    await this.prisma.passportV3Participation.update({ where: { id: row.id }, data: { state: 'TERMS_SHOWN', termsVersion: CURRENT_TERMS_VERSION } });
    return { state: 'TERMS_SHOWN', termsVersion: CURRENT_TERMS_VERSION, visibility: d.visibility, directCareUnaffected: true };
  }
  async optIn(u: AuthUser, b: Record<string, unknown>, now = new Date()) {
    const region = str(b.region).toUpperCase(); const service = str(b.service).toLowerCase(); if (!/^[A-Z]{2}$/.test(region) || !service) throw badRequest('SCOPE_REQUIRED', 'region and service are required');
    const { allows } = await this.decisionAllows(u, region, service, str(b.district).toLowerCase() || undefined, now);
    // Q-534 S3d: N1 profileFacts replaces the last direct PatientProfile read; only booleans (exists/live/hasPhone) are used. The selected names were unused.
    const facts = await this.profileOps.profileFacts(u.sub);
    const key = accountKeyOf(u.sub); const row = await this.prisma.passportV3Participation.findUnique({ where: { accountKey_region_service: { accountKey: key, region, service } } });
    const input: OptInInput = {
      decisionAllowsParticipation: allows, identityVerified: facts.exists && facts.live && !!u.emailVerified, basis: b.basis === 'USER_CHOICE' ? 'USER_CHOICE' : 'AUTOMATIC',
      termsVersionShown: row?.termsVersion ?? null, termsVersionAccepted: str(b.acceptedTermsVersion) || null, currentTermsVersion: CURRENT_TERMS_VERSION,
      requiredFields: ['phone'], onProfile: facts.hasPhone ? ['phone'] : [], supplied: Array.isArray(b.supplied) ? (b.supplied as unknown[]).map(String) : [], actingFor: b.actingFor ? { delegationActive: false, consentCoversMarketplace: false } : null,
    };
    // Acting for a dependent is re-evaluated by the owning delegation service; until it answers yes here, it is refused (never assumed).
    const r = optIn(input);
    if (!r.ok) { await auditV3(this.prisma, 'PARTICIPATION', 'participation', key.slice(0, 8), 'OPT_IN_REFUSED', 'person', { region, service, errors: r.errors }); throw conflict('OPT_IN_REFUSED', 'Participation could not be recorded', { errors: r.errors, missingFields: r.missingFields, directCareUnaffected: true }); }
    const move = participationMove((row?.state ?? 'NOT_ASKED') as Participation, 'OPTED_IN'); if (!move.ok) throw conflict('ILLEGAL_STATE', move.reason ?? 'Illegal state');
    const upd = await this.prisma.passportV3Participation.update({ where: { accountKey_region_service: { accountKey: key, region, service } }, data: { state: 'OPTED_IN', agreementVersion: CURRENT_TERMS_VERSION, optedInAt: now, withdrawnAt: null } });
    await auditV3(this.prisma, 'PARTICIPATION', 'participation', key.slice(0, 8), 'OPTED_IN', 'person', { region, service, terms: CURRENT_TERMS_VERSION });
    return { state: upd.state, agreementVersion: upd.agreementVersion, directCareUnaffected: true };
  }
  async decline(u: AuthUser, region: string, service: string) {
    const key = accountKeyOf(u.sub); const row = await this.prisma.passportV3Participation.findUnique({ where: { accountKey_region_service: { accountKey: key, region, service } } });
    if (!row || row.state !== 'TERMS_SHOWN') throw conflict('ILLEGAL_STATE', 'Show the terms first');
    await this.prisma.passportV3Participation.update({ where: { id: row.id }, data: { state: 'DECLINED' } });
    await auditV3(this.prisma, 'PARTICIPATION', 'participation', key.slice(0, 8), 'DECLINED', 'person', { region, service });
    return { state: 'DECLINED', directCareUnaffected: true };
  }
  async withdraw(u: AuthUser, region: string, service: string, now = new Date()) {
    const key = accountKeyOf(u.sub); const row = await this.prisma.passportV3Participation.findUnique({ where: { accountKey_region_service: { accountKey: key, region, service } } });
    if (!row || row.state !== 'OPTED_IN') throw conflict('ILLEGAL_STATE', 'Not currently participating');
    await this.prisma.passportV3Participation.update({ where: { id: row.id }, data: { state: 'WITHDRAWN', withdrawnAt: now } });
    await auditV3(this.prisma, 'PARTICIPATION', 'participation', key.slice(0, 8), 'WITHDRAWN', 'person', { region, service });
    return { state: 'WITHDRAWN', directCareUnaffected: true, existingBookingsUnaffected: true };
  }
  /** Operator invitation for INVITE_ONLY services; it grants nothing but the right to see the module. */
  async invite(u: AuthUser, accountSub: string, region: string, service: string) {
    const key = accountKeyOf(accountSub);
    await this.prisma.passportV3Participation.upsert({ where: { accountKey_region_service: { accountKey: key, region, service } }, update: { invited: true }, create: { accountKey: key, region, service, invited: true } });
    await auditV3(this.prisma, 'PARTICIPATION', 'participation', key.slice(0, 8), 'INVITED', u.sub, { region, service });
    return { invited: true };
  }
  /** Called by the booking owner when a reservation is created: source and agreement are kept for the life of the booking. */
  async recordReservationSource(bookingRef: string, source: 'DIRECT' | 'DISCOVER', agreementVersion: string | null, configVersion: number | null) {
    const s = reservationSource(source, agreementVersion, configVersion);
    return this.prisma.passportV3ReservationSource.upsert({ where: { bookingRef }, update: {}, create: { bookingRef, ...s } });
  }
}
export type { MarketMode };
