import { Injectable } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { isAssignmentEffective } from '@kiorly/platform/common/assignment-scoped-query';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  checkInvitationCopy, COUNTER_KINDS, DISPLAY_NAME, joinUrl, JOIN_CODE, LOCALES, newJoinCode, PRINT_SIZES, renderPosterSvg, SAMPLE_KINDS, tenantMetrics, TRAINING, TRAINING_MODULES, TRANSLATION_STATUS,
  POSTER_TEXT, type Locale, type PrintSize,
} from './growth-toolkit-core';
import { auditG7 } from './passport-v2-g7-support';

const REF = /^[A-Za-z0-9_.:-]{1,80}$/;
@Injectable()
export class PassportV2ToolkitService {
  constructor(private readonly prisma: PrismaService) {}

  /** The tenant is the organization on the caller's own effective seat. A seat naming other organizations never opens this one. */
  private tenant(u: AuthUser, orgRef: string): void {
    if (!REF.test(orgRef)) throw badRequest('ORG_INVALID', 'organization reference has the wrong shape');
    const ok = (u.assignments ?? []).some((a) => isAssignmentEffective(a) && (a.organizations ?? []).includes(orgRef));
    if (!ok) throw notFound('NOT_FOUND', 'Organization not found'); // no existence leak
  }
  private win(q: { from?: string; to?: string }) { const to = q.to ? new Date(q.to) : new Date(); const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000); if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) throw badRequest('PERIOD_INVALID', 'from must be before to'); return { from, to }; }

  async metrics(u: AuthUser, orgRef: string, q: { from?: string; to?: string }) {
    this.tenant(u, orgRef); const w = this.win(q);
    const ev = await this.prisma.passportV2AcquisitionEvent.findMany({ where: { facility: orgRef, synthetic: false, staff: false, occurredAt: { gte: w.from, lt: w.to } }, select: { stage: true, personKey: true, recordKey: true, product: true } });
    const idOf = (e: { personKey: string | null; product: string; recordKey: string }) => e.personKey ? `P:${e.personKey}` : `R:${e.product}:${e.recordKey}`;
    const set = (s: string) => new Set(ev.filter((e) => e.stage === s).map(idOf));
    const counters = await this.prisma.passportV2ToolkitCounter.groupBy({ by: ['kind'], where: { orgRef, synthetic: false, day: { gte: w.from, lt: w.to } }, _sum: { count: true } });
    const samples = await this.prisma.passportV2ToolkitSample.findMany({ where: { orgRef, synthetic: false, createdAt: { gte: w.from, lt: w.to } }, select: { kind: true, value: true } });
    const cost = await this.prisma.passportV2AcquisitionCost.aggregate({ _sum: { amountMinor: true }, where: { synthetic: false, kind: 'MESSAGING', occurredAt: { gte: w.from, lt: w.to } } });
    void cost; // messaging cost is platform-level today and is not attributed per tenant: reported UNAVAILABLE rather than guessed
    const prof = await this.prisma.passportV2ToolkitProfile.findUnique({ where: { orgRef } });
    const profile = prof ? { filled: [!!prof.displayName, !!prof.brandColor, !!prof.logoRef, prof.hoursSet, prof.servicesCount > 0, (prof.languages as string[]).length > 0, prof.addressSet, prof.contactSet].filter(Boolean).length, required: 8 } : null;
    const metrics = tenantMetrics({
      linkedPatients: set('ACTIVATED').size, invitations: ev.filter((e) => e.stage === 'INVITED').length, activated: set('ACTIVATED').size,
      counters: Object.fromEntries(counters.map((c) => [c.kind, c._sum.count ?? 0])), messagingCostMinor: null, profile,
      samples: { passportSeconds: samples.filter((s) => s.kind === 'REGISTRATION_SECONDS_PASSPORT').map((s) => s.value), manualSeconds: samples.filter((s) => s.kind === 'REGISTRATION_SECONDS_MANUAL').map((s) => s.value), satisfaction: samples.filter((s) => s.kind === 'SATISFACTION_1_5').map((s) => s.value) },
    });
    return { orgRef, window: w, metrics, scope: 'This organization only. Synthetic and staff events are excluded. No patient names or identifiers are returned.' };
  }

  async record(u: AuthUser, orgRef: string, b: Record<string, unknown>) {
    this.tenant(u, orgRef);
    if (b.type === 'counter') {
      if (!(COUNTER_KINDS as readonly string[]).includes(String(b.kind)) || !Number.isInteger(b.count) || (b.count as number) < 0 || (b.count as number) > 100000) throw badRequest('COUNTER_INVALID', 'kind or count invalid');
      const r = await this.prisma.passportV2ToolkitCounter.create({ data: { orgRef, branchRef: b.branchRef ? String(b.branchRef) : null, kind: String(b.kind), count: b.count as number, day: b.day ? new Date(String(b.day)) : new Date(), createdBy: u.sub, synthetic: b.synthetic === true } });
      return { id: r.id };
    }
    if (b.type === 'sample') {
      const kind = String(b.kind); const v = b.value;
      if (!(SAMPLE_KINDS as readonly string[]).includes(kind) || !Number.isInteger(v)) throw badRequest('SAMPLE_INVALID', 'kind or value invalid');
      if (kind === 'SATISFACTION_1_5' ? (v as number) < 1 || (v as number) > 5 : (v as number) < 1 || (v as number) > 3600) throw badRequest('SAMPLE_RANGE', 'value outside its range');
      const r = await this.prisma.passportV2ToolkitSample.create({ data: { orgRef, kind, value: v as number, synthetic: b.synthetic === true } });
      return { id: r.id };
    }
    throw badRequest('TYPE_INVALID', 'type must be counter or sample');
  }

  async saveProfile(u: AuthUser, orgRef: string, b: Record<string, unknown>) {
    this.tenant(u, orgRef);
    const displayName = String(b.displayName ?? '');
    if (!DISPLAY_NAME.test(displayName)) throw badRequest('DISPLAY_NAME_INVALID', 'Use 2 to 80 letters, digits or simple punctuation');
    const brandColor = b.brandColor == null ? null : String(b.brandColor); if (brandColor !== null && !/^#[0-9a-fA-F]{6}$/.test(brandColor)) throw badRequest('COLOR_INVALID', 'brandColor must look like #1d3a8a');
    const languages = Array.isArray(b.languages) ? (b.languages as unknown[]).map(String).filter((l) => (LOCALES as readonly string[]).includes(l)) : [];
    const data = { displayName, brandColor, logoRef: b.logoRef ? String(b.logoRef) : null, hoursSet: b.hoursSet === true, servicesCount: Number.isInteger(b.servicesCount) ? (b.servicesCount as number) : 0, languages: languages as never, addressSet: b.addressSet === true, contactSet: b.contactSet === true, updatedBy: u.sub };
    const r = await this.prisma.passportV2ToolkitProfile.upsert({ where: { orgRef }, create: { orgRef, ...data }, update: data });
    await auditG7(this.prisma, u.sub, 'toolkit.profile', 'toolkit-profile', orgRef, { displayName });
    return { orgRef, displayName: r.displayName, brandColor: r.brandColor, languages };
  }
  async getProfile(u: AuthUser, orgRef: string) { this.tenant(u, orgRef); const p = await this.prisma.passportV2ToolkitProfile.findUnique({ where: { orgRef } }); return p ? { orgRef, displayName: p.displayName, brandColor: p.brandColor, languages: p.languages, hoursSet: p.hoursSet, servicesCount: p.servicesCount, addressSet: p.addressSet, contactSet: p.contactSet } : { orgRef, configured: false }; }

  async createCode(u: AuthUser, orgRef: string, b: Record<string, unknown>) {
    this.tenant(u, orgRef);
    const locale = String(b.locale ?? 'ar'); if (!(LOCALES as readonly string[]).includes(locale)) throw badRequest('LOCALE_INVALID', 'locale must be ar, en, fr or es');
    const branchName = b.branchName == null ? null : String(b.branchName); if (branchName !== null && !DISPLAY_NAME.test(branchName)) throw badRequest('BRANCH_NAME_INVALID', 'Use simple letters, digits and punctuation');
    const branchRef = b.branchRef == null ? null : String(b.branchRef); if (branchRef !== null && !REF.test(branchRef)) throw badRequest('BRANCH_INVALID', 'branchRef has the wrong shape');
    if (!(await this.prisma.passportV2ToolkitProfile.findUnique({ where: { orgRef } }))) throw badRequest('PROFILE_REQUIRED', 'Save the organization profile (display name) before creating posters');
    for (let i = 0; i < 5; i++) {
      const code = newJoinCode();
      try { await this.prisma.passportV2JoinCode.create({ data: { code, orgRef, branchRef, branchName, locale, createdBy: u.sub } }); await auditG7(this.prisma, u.sub, 'toolkit.code.create', 'join-code', code, { orgRef, locale }); return { code, url: joinUrl(cfg().webBaseUrl, code), locale }; }
      catch (e) { if ((e as { code?: string }).code !== 'P2002') throw e; }
    }
    throw badRequest('CODE_GENERATION_FAILED', 'Try again');
  }
  async listCodes(u: AuthUser, orgRef: string) { this.tenant(u, orgRef); const r = await this.prisma.passportV2JoinCode.findMany({ where: { orgRef }, orderBy: { createdAt: 'desc' }, take: 200 }); return { items: r.map((c) => ({ code: c.code, branchRef: c.branchRef, branchName: c.branchName, locale: c.locale, scans: c.scans, revoked: !!c.revokedAt, url: joinUrl(cfg().webBaseUrl, c.code) })) }; }
  async revokeCode(u: AuthUser, orgRef: string, code: string) {
    this.tenant(u, orgRef); const r = await this.prisma.passportV2JoinCode.updateMany({ where: { code, orgRef, revokedAt: null }, data: { revokedAt: new Date() } });
    if (r.count !== 1) throw notFound('NOT_FOUND', 'Code not found'); await auditG7(this.prisma, u.sub, 'toolkit.code.revoke', 'join-code', code, { orgRef }); return { code, revoked: true };
  }
  async poster(u: AuthUser, orgRef: string, code: string, size: string) {
    this.tenant(u, orgRef);
    if (!(size in PRINT_SIZES)) throw badRequest('SIZE_INVALID', `size must be one of ${Object.keys(PRINT_SIZES).join(', ')}`);
    const c = await this.prisma.passportV2JoinCode.findFirst({ where: { code, orgRef, revokedAt: null } }); if (!c) throw notFound('NOT_FOUND', 'Code not found');
    const p = await this.prisma.passportV2ToolkitProfile.findUnique({ where: { orgRef } }); if (!p) throw badRequest('PROFILE_REQUIRED', 'Save the organization profile first');
    const r = renderPosterSvg({ orgDisplayName: p.displayName, branchName: c.branchName, locale: c.locale as Locale, size: size as PrintSize, url: joinUrl(cfg().webBaseUrl, c.code), brandColor: p.brandColor ?? undefined });
    return { svg: r.svg, check: r.check, translation: TRANSLATION_STATUS[c.locale as Locale] };
  }
  training(u: AuthUser, orgRef: string, locale: string) { this.tenant(u, orgRef); const l = (LOCALES as readonly string[]).includes(locale) ? (locale as Locale) : 'en'; return { locale: l, translation: TRANSLATION_STATUS[l], modules: TRAINING_MODULES.map((m) => ({ id: m, steps: TRAINING[m][l] })), posterText: POSTER_TEXT[l].step1 }; }
  checkCopy(text: string) { return checkInvitationCopy(String(text ?? '')); }

  /** Public: the branded signup context behind a poster. Read-only, redeems nothing, so link-preview crawlers and repeated scans are harmless. */
  async publicContext(code: string) {
    if (!JOIN_CODE.test(code)) throw notFound('NOT_FOUND', 'This link is not valid');
    const c = await this.prisma.passportV2JoinCode.findUnique({ where: { code } }); if (!c || c.revokedAt) throw notFound('NOT_FOUND', 'This link is not valid');
    const p = await this.prisma.passportV2ToolkitProfile.findUnique({ where: { orgRef: c.orgRef } }); if (!p) throw notFound('NOT_FOUND', 'This link is not valid');
    await this.prisma.passportV2JoinCode.update({ where: { code }, data: { scans: { increment: 1 } } }); // an aggregate counter only: no visitor, IP or device is recorded
    const l = c.locale as Locale;
    return { organization: { displayName: p.displayName, brandColor: p.brandColor }, branchName: c.branchName, locale: l, rtl: l === 'ar', translation: TRANSLATION_STATUS[l], voluntary: POSTER_TEXT[l].voluntary, poweredBy: POSTER_TEXT[l].powered, steps: [POSTER_TEXT[l].step1, POSTER_TEXT[l].step2, POSTER_TEXT[l].step3], note: 'Nothing is shared or linked until the person signs in, confirms their identity and chooses.' };
  }
}
