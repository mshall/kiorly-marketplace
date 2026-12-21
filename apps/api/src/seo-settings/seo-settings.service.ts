import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { cmsTranslationsEnabled, ContentI18nService } from '@kiorly/platform/content-i18n/content-i18n-public';
import { canRead, canWrite } from './seo-access';
import {
  isSection, isSurface, MAKER_CHECKER_SECTIONS, normalizeSection, SECTION_DEFAULTS, SECTION_KEY, SEO_SECTIONS, stableJson, validateSection,
  type EffectiveSeoSettings, type Issue, type SeoSection, type SeoSettings, type SeoSurface,
} from './seo-settings.schema';

type Row = { id: string; surface: string; section: string; version: number; status: string; payload: unknown; checksum: string; createdBy: string; createdAt: Date; decidedBy: string | null; decidedAt: Date | null; reason: string | null; decisionNote: string | null };
const CACHE_MS = 30_000;

/** Signature of the public body (`X-Kx-Seo-Signature: v1=<hex>`): HMAC-SHA256 with SEO_SETTINGS_SIGNING_KEY over the exact response text. */
export function signSeoBody(body: string, key: string): string { return `v1=${createHmac('sha256', key).update(body).digest('hex')}`; }
export function verifySeoBody(body: string, header: string | undefined, key: string): boolean {
  if (!header?.startsWith('v1=')) return false;
  const a = Buffer.from(signSeoBody(body, key)); const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}
export const seoSigningKey = (): string | null => { const k = process.env.SEO_SETTINGS_SIGNING_KEY?.trim() ?? ''; return k.length >= 32 ? k : null; };

/**
 * Versioned, audited SEO settings per surface and section (founder request 3 Dec 2026). Direct sections become ACTIVE at once (the previous ACTIVE
 * version is SUPERSEDED); ROBOTS and REDIRECTS wait in PENDING_APPROVAL until a different person with write rights approves. Nothing is deleted:
 * rollback writes a new version with an old payload. The renderer and the public read use `effective()` (30 s cache, defaults on any read error).
 */
@Injectable()
export class SeoSettingsService {
  private readonly log = new Logger('SeoSettings');
  private cache = new Map<SeoSurface, { at: number; value: EffectiveSeoSettings }>();
  constructor(private readonly prisma: PrismaService, @Optional() private readonly content?: ContentI18nService) {}

  invalidate(surface?: SeoSurface): void { if (surface) this.cache.delete(surface); else this.cache.clear(); }

  /** Defaults merged with the newest ACTIVE version of every section. Never throws: a database error answers the safe defaults. */
  async effective(surface: SeoSurface): Promise<EffectiveSeoSettings> {
    const hit = this.cache.get(surface);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const s: SeoSettings = SECTION_DEFAULTS();
    const versions = Object.fromEntries(SEO_SECTIONS.map((x) => [x, 0])) as Record<SeoSection, number>;
    let updatedAt: Date | null = null;
    try {
      const rows = (await this.prisma.seoSettingVersion.findMany({ where: { surface, status: 'ACTIVE' }, orderBy: { version: 'desc' } })) as Row[];
      for (const section of SEO_SECTIONS) {
        const r = rows.find((x) => x.section === section);
        if (!r) continue;
        // a stored row is re-validated on read: a row that no longer passes (rules tightened) is ignored, never served
        if (validateSection(surface, section, r.payload, this.hostOf(surface)).length) { this.log.warn(`ignoring invalid ACTIVE ${surface}/${section} v${r.version}`); continue; }
        (s as unknown as Record<string, unknown>)[SECTION_KEY[section]] = normalizeSection(section, r.payload as Record<string, unknown>);
        versions[section] = r.version;
        const at = r.decidedAt ?? r.createdAt; if (!updatedAt || at > updatedAt) updatedAt = at;
      }
    } catch (e) { this.log.warn(`settings read failed, serving defaults: ${(e as Error).message}`); }
    // W2-CMS-1: reviewed fr and es meta text, only while the CMS translation switch is on (default OFF: the body is byte-identical to before)
    const translations = cmsTranslationsEnabled() && this.content ? await this.content.seoTranslations(surface).catch(() => undefined) : undefined;
    const value: EffectiveSeoSettings = { contract: 'kiorex.seo-settings.v1', surface, versions, updatedAt: updatedAt?.toISOString() ?? null, ...s, ...(translations && Object.keys(translations).length ? { translations } : {}) };
    this.cache.set(surface, { at: Date.now(), value });
    return value;
  }

  /** The public, signed body (exact text) and its signature (null when no signing key is configured: consumers that require a signature refuse it). */
  async publicBody(surface: string): Promise<{ body: string; signature: string | null; etag: string }> {
    if (!isSurface(surface)) throw notFound('SURFACE_NOT_FOUND', 'unknown SEO surface');
    const body = JSON.stringify(await this.effective(surface));
    const key = seoSigningKey();
    return { body, signature: key ? signSeoBody(body, key) : null, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"` };
  }

  // ── ops ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  async overview(u: AuthUser, surface: string) {
    const s = this.readable(u, surface);
    const rows = (await this.prisma.seoSettingVersion.findMany({ where: { surface: s }, orderBy: [{ section: 'asc' }, { version: 'desc' }] })) as Row[];
    return {
      surface: s, effective: await this.effective(s), canWrite: canWrite(u.roles, s), makerChecker: MAKER_CHECKER_SECTIONS, signed: !!seoSigningKey(),
      pending: rows.filter((r) => r.status === 'PENDING_APPROVAL').map(this.view),
      history: Object.fromEntries(SEO_SECTIONS.map((sec) => [sec, rows.filter((r) => r.section === sec).slice(0, 25).map(this.view)])),
    };
  }

  async versions(u: AuthUser, surface: string, section: string) {
    const s = this.readable(u, surface); const sec = this.section(section);
    const rows = (await this.prisma.seoSettingVersion.findMany({ where: { surface: s, section: sec }, orderBy: { version: 'desc' }, take: 200 })) as Row[];
    return { surface: s, section: sec, versions: rows.map((r) => ({ ...this.view(r), payload: r.payload })) };
  }

  validate(u: AuthUser, surface: string, section: string, payload: unknown): { ok: boolean; issues: Issue[]; makerChecker: boolean } {
    const s = this.readable(u, surface); const sec = this.section(section);
    const issues = validateSection(s, sec, payload, this.hostOf(s));
    return { ok: !issues.length, issues, makerChecker: MAKER_CHECKER_SECTIONS.includes(sec) };
  }

  async propose(u: AuthUser, surface: string, section: string, body: { payload?: unknown; reason?: unknown }) {
    const s = this.writable(u, surface); const sec = this.section(section);
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    if (reason.length < 3) throw badRequest('REASON_REQUIRED', 'say why (at least 3 characters): it goes into the history and the audit log');
    const issues = validateSection(s, sec, body?.payload, this.hostOf(s));
    if (issues.length) throw unprocessable('SEO_SETTINGS_INVALID', 'the settings are not valid', { issues });
    const payload = normalizeSection(sec, body.payload as Record<string, unknown>);
    const checksum = createHash('sha256').update(stableJson(payload)).digest('hex');
    const mc = MAKER_CHECKER_SECTIONS.includes(sec);
    const row = await this.prisma.$transaction(async (tx) => {
      if (mc && (await tx.seoSettingVersion.count({ where: { surface: s, section: sec, status: 'PENDING_APPROVAL' } }))) throw conflict('PENDING_EXISTS', 'a version of this section is waiting for approval: approve, reject or withdraw it first');
      const last = await tx.seoSettingVersion.findFirst({ where: { surface: s, section: sec }, orderBy: { version: 'desc' }, select: { version: true } });
      const version = (last?.version ?? 0) + 1;
      if (!mc) await tx.seoSettingVersion.updateMany({ where: { surface: s, section: sec, status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } });
      return tx.seoSettingVersion.create({ data: { surface: s, section: sec, version, status: mc ? 'PENDING_APPROVAL' : 'ACTIVE', payload: payload as never, checksum, createdBy: u.sub, reason, ...(mc ? {} : { decidedBy: u.sub, decidedAt: new Date() }) } });
    });
    this.invalidate(s);
    await this.audit(u, mc ? 'proposed' : 'activated', row as Row);
    return { ...this.view(row as Row), payload };
  }

  async approve(u: AuthUser, id: string, note?: unknown) { return this.decide(u, id, 'ACTIVE', note); }
  async reject(u: AuthUser, id: string, note?: unknown) { return this.decide(u, id, 'REJECTED', note); }

  async withdraw(u: AuthUser, id: string) {
    const r = await this.pending(id);
    this.writable(u, r.surface);
    if (r.createdBy !== u.sub) throw forbidden('NOT_THE_MAKER', 'only the person who proposed a version can withdraw it');
    const row = await this.prisma.seoSettingVersion.update({ where: { id }, data: { status: 'WITHDRAWN', decidedBy: u.sub, decidedAt: new Date() } });
    await this.audit(u, 'withdrawn', row as Row);
    return this.view(row as Row);
  }

  async rollback(u: AuthUser, surface: string, section: string, body: { version?: unknown; reason?: unknown }) {
    const s = this.writable(u, surface); const sec = this.section(section);
    const v = Number(body?.version);
    const old = Number.isInteger(v) ? await this.prisma.seoSettingVersion.findFirst({ where: { surface: s, section: sec, version: v } }) : null;
    if (!old) throw notFound('VERSION_NOT_FOUND', 'no such version of this section');
    const reason = `rollback to v${v}${typeof body?.reason === 'string' && body.reason.trim() ? `: ${body.reason.trim()}` : ''}`;
    return this.propose(u, s, sec, { payload: old.payload, reason });
  }

  // ── internals ────────────────────────────────────────────────────────────────────────────────────────────────────
  private async decide(u: AuthUser, id: string, status: 'ACTIVE' | 'REJECTED', note?: unknown) {
    const r = await this.pending(id);
    const s = this.writable(u, r.surface);
    if (r.createdBy === u.sub) throw forbidden('MAKER_CANNOT_DECIDE', 'a different person must approve or reject this version (maker-checker)');
    if (status === 'ACTIVE' && validateSection(s, r.section as SeoSection, r.payload, this.hostOf(s)).length) throw unprocessable('SEO_SETTINGS_INVALID', 'the proposed version no longer passes validation: reject it and propose again');
    const decisionNote = typeof note === 'string' ? note.trim().slice(0, 500) || null : null;
    const row = await this.prisma.$transaction(async (tx) => {
      if (status === 'ACTIVE') await tx.seoSettingVersion.updateMany({ where: { surface: r.surface, section: r.section, status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } });
      const done = await tx.seoSettingVersion.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status, decidedBy: u.sub, decidedAt: new Date(), decisionNote } });
      if (!done.count) throw conflict('ALREADY_DECIDED', 'this version was decided meanwhile');
      return tx.seoSettingVersion.findUniqueOrThrow({ where: { id } });
    });
    this.invalidate(s);
    await this.audit(u, status === 'ACTIVE' ? 'approved' : 'rejected', row as Row);
    return this.view(row as Row);
  }

  private async pending(id: string): Promise<Row> {
    const r = (await this.prisma.seoSettingVersion.findUnique({ where: { id } })) as Row | null;
    if (!r) throw notFound('VERSION_NOT_FOUND', 'no such version');
    if (r.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', `this version is ${r.status}`);
    return r;
  }

  private readable(u: AuthUser, surface: string): SeoSurface {
    if (!isSurface(surface)) throw notFound('SURFACE_NOT_FOUND', 'unknown SEO surface');
    if (!canRead(u.roles ?? [], surface)) throw forbidden('SEO_FORBIDDEN', 'your role cannot read the SEO settings of this surface');
    return surface;
  }
  private writable(u: AuthUser, surface: string): SeoSurface {
    const s = this.readable(u, surface);
    if (!canWrite(u.roles ?? [], s)) throw forbidden('SEO_FORBIDDEN', 'your role cannot change the SEO settings of this surface');
    return s;
  }
  private section(section: string): SeoSection {
    const up = String(section ?? '').toUpperCase();
    if (!isSection(up)) throw notFound('SECTION_NOT_FOUND', `unknown section; one of ${SEO_SECTIONS.join(', ')}`);
    return up;
  }
  /** Canonical host a canonical override may point at (absolute form); paths are always allowed. */
  private hostOf(s: SeoSurface): string | undefined {
    const v = (s === 'kiorly-marketplace' ? process.env.SITE_CANONICAL_HOST : process.env.SEO_KIORLY_SITE_ORIGIN)?.trim();
    return v && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(v.replace(/\/+$/, '')) ? v.replace(/\/+$/, '') : undefined;
  }
  private view = (r: Row) => ({ id: r.id, surface: r.surface, section: r.section, version: r.version, status: r.status, checksum: r.checksum, createdBy: r.createdBy, createdAt: r.createdAt, decidedBy: r.decidedBy, decidedAt: r.decidedAt, reason: r.reason, decisionNote: r.decisionNote });

  private async audit(u: AuthUser, action: string, r: Row): Promise<void> {
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: `seo.settings.${action}`, resource: 'SeoSettings', resourceId: r.id, metadata: { surface: r.surface, section: r.section, version: r.version, status: r.status, checksum: r.checksum } as never } }).catch(() => undefined);
  }
}
