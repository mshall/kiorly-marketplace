import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { createHash, randomBytes } from 'node:crypto';
import { SharedRecord } from '@kiorly/prisma-client';
import { buildBilingualPdf, type PdfSection } from '@kiorly/platform/commissions/commissions-public';
import { appLinkBaseUrl } from '@kiorly/platform/common/hosts';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { ApiError } from '@kiorly/platform/common/errors';
import { ipHashOf } from '@kiorly/platform/common/privacy-hash';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { GuardianReads } from '../common/ports/guardian-reads';
import { buildTrends, performingLabOf, resultsFromEvent, type WalletResult } from './wallet-model';
import { redactShareItem, SHARE_CONSENT_SCOPE, shareOptInGranted, shareRecordWhere, shareTimeValid } from './wallet-share';

export const FLAG_WALLET = 'kiorly.diagnostic_wallet';
type Outcome = 'APPLIED' | 'IGNORED' | 'UNMAPPED_PATIENT';
export interface WalletAccess { ownerSub: string; dependantId: string | null; via: 'SELF' | 'GUARDIAN' | 'CAREGIVER' }
const REASONS = ['WRONG_PATIENT', 'WRONG_DOCUMENT', 'CLERICAL_ERROR', 'OTHER'];
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

/**
 * Diagnostic Wallet (ADR-076, L-80/L-81, contracts 1.17.0). Consumes LabStructuredResultsShared (the only event that carries values) and LabReportRevoked.
 * Values are stored encrypted in the patient's vault record (kind LAB_STRUCTURED), only under consent, and are never written to logs, notifications or receipts.
 * Originals are kept verbatim; the normalised copy is derived and never replaces them. A lab revocation always applies, even with the wallet flag OFF.
 */
@Injectable()
export class WalletService {
  private readonly limiter: RateLimiter;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly engagement: EngagementService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, private readonly guardians: GuardianReads) {
    this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never);
  }
  /** Public share links are throttled per client (keyed IP hash, never the IP or the token). */
  async admitShare(ip?: string) {
    const r = await this.limiter.hit(`walletshare:${ipHashOf(ip)}`, 30, 60_000);
    if (!r.ok) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: r.retryAfterSec });
  }

  private async market(sub: string) { return (await this.prisma.patientProfile.findUnique({ where: { sub }, select: { market: true } }))?.market ?? 'EG'; }
  async enabledFor(sub: string) { return this.flags.isEnabled(FLAG_WALLET, { market: await this.market(sub) }).catch(() => false); }
  async assertEnabled(sub: string) { await this.flags.assertEnabled(FLAG_WALLET, { market: await this.market(sub) }); }

  /** patientRef is the Kiorly sub (lab booking externalId) or, for a Clinic-linked patient, the Kiorly patient id. */
  private async subsFor(patientRef: string): Promise<{ sub: string; dependantId: string | null; clinicId?: string; kiorlyPatientId?: string }[]> {
    const p = await this.prisma.patientProfile.findUnique({ where: { sub: patientRef }, select: { sub: true } });
    if (p) return [{ sub: p.sub, dependantId: null }];
    return (await this.providerOwned.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: patientRef, status: 'LINKED' } })).map((l) => ({ sub: l.sub, dependantId: l.dependantId, clinicId: l.clinicId, kiorlyPatientId: l.kiorlyPatientId }));
  }

  // ───────────── LabStructuredResultsShared ─────────────

  /** Fail closed: no wallet flag, a locally revoked LAB_RESULTS scope, or no consent evidence = nothing stored. Consent evidence is an explicit LAB_RESULTS grant OR the patient's own Kiorly booking of that very order. */
  async onStructuredResults(d: any, o: { onlySub?: string } = {}): Promise<Outcome> {
    if (!d || typeof d.reportId !== 'string' || typeof d.patientRef !== 'string' || !Number.isInteger(d.reportVersion) || !d.performingLab?.labId || !Array.isArray(d.items) || !d.consentToken) return 'IGNORED';
    // onlySub (G-P1-07, LabIdentityService): the result goes to the account that placed the order and to no other one, even when the reference names more
    const targets = o.onlySub ? [{ sub: o.onlySub, dependantId: null }] : await this.subsFor(d.patientRef);
    if (!targets.length) return 'UNMAPPED_PATIENT';
    let applied = false;
    for (const t of targets) {
      if (!(await this.enabledFor(t.sub))) continue;
      const scope = await this.prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub: t.sub, scope: 'LAB_RESULTS' } } });
      if (scope && !scope.granted) continue;
      const booking = await this.providerOwned.labBooking.findFirst({ where: { sub: t.sub, OR: [{ partnerOrderId: String(d.orderId) }, { id: String(d.orderId) }] }, select: { labOrderId: true } });
      if (!scope?.granted && !booking) continue; // no consent evidence
      const order = booking?.labOrderId ? await this.providerOwned.labOrder.findFirst({ where: { id: booking.labOrderId }, select: { dependantId: true } }) : null;
      const existing = await this.prisma.sharedRecord.findUnique({ where: { sub_kind_sourceRef: { sub: t.sub, kind: 'LAB_STRUCTURED', sourceRef: d.reportId } } });
      if (existing && (existing.reportVersion ?? 0) >= d.reportVersion) continue; // idempotent re-delivery, an older version, or a version the lab already withdrew: only a NEWER version changes the record
      if (existing?.verifyStatus === 'SUPERSEDED') continue; // a correction (newer report id of the same order) already replaced this report
      const id = existing?.id ?? newId('kx_rec');
      const results = resultsFromEvent({ reportId: d.reportId, reportVersion: d.reportVersion, verifyRef: d.verifyRef, performingLab: d.performingLab, collectedAt: d.collectedAt, releasedAt: d.releasedAt, items: d.items }, id);
      if (!results.length) continue;
      const performingLab = performingLabOf(d.performingLab); // D-69 minimum necessary: allow-list the provenance fields
      const payload = { reportId: d.reportId, orderId: d.orderId, reportVersion: d.reportVersion, verifyRef: d.verifyRef ?? null, performingLab, collectedAt: d.collectedAt ?? null, releasedAt: d.releasedAt ?? null, results: results.map(({ recordId: _r, ...x }) => x) };
      const fields = { clinicId: performingLab.labId, kiorlyPatientId: t.kiorlyPatientId ?? '', dependantId: order?.dependantId ?? t.dependantId, title: 'Lab results', payloadEnc: encryptField(JSON.stringify(payload)), signedAt: d.releasedAt ? new Date(d.releasedAt) : null, status: 'ACTIVE', revokedAt: null, revokedReason: null, verifyStatus: 'VERIFIED', verifyRef: d.verifyRef ?? null, reportVersion: d.reportVersion, withdrawnAt: null, withdrawnReason: null };
      const newer = await this.newerCorrectionOf(t.sub, String(d.orderId), d.reportVersion, d.reportId);
      if (newer) { fields.verifyStatus = 'SUPERSEDED'; } // an old version delivered after its correction is kept as history, never current
      if (existing) await this.prisma.sharedRecord.update({ where: { id }, data: fields }); else await this.prisma.sharedRecord.create({ data: { id, sub: t.sub, kind: 'LAB_STRUCTURED', sourceRef: d.reportId, ...fields } });
      if (!newer) await this.supersedeOlder(t.sub, String(d.orderId), d.reportVersion, d.reportId);
      applied = true;
    }
    return applied ? 'APPLIED' : 'IGNORED';
  }

  // ───────────── corrections (G-XP-02, G-P0-01 Kiorly side) ─────────────

  /** VERIFIED structured records of the same order and an older version (other report ids) become SUPERSEDED: history, never current. Order id lives in the encrypted payload. */
  private async supersedeOlder(sub: string, orderId: string, version: number, keepReportId: string): Promise<number> {
    if (!orderId || version <= 1) return 0;
    const rows = await this.prisma.sharedRecord.findMany({ where: { sub, kind: 'LAB_STRUCTURED', verifyStatus: 'VERIFIED', sourceRef: { not: keepReportId }, reportVersion: { lt: version } } });
    let n = 0;
    for (const r of rows) {
      let p: { orderId?: unknown } = {}; try { p = JSON.parse(decryptField(r.payloadEnc!)); } catch { continue; }
      if (String(p.orderId) !== orderId) continue;
      await this.prisma.sharedRecord.update({ where: { id: r.id }, data: { verifyStatus: 'SUPERSEDED' } });
      await this.prisma.auditLog.create({ data: { actor: 'lab', action: 'wallet.report_superseded', resource: 'SharedRecord', resourceId: r.id, metadata: { byVersion: version } } });
      n++;
    }
    return n;
  }
  /** True when a correction with a higher version is already known for this order (stored row or a received LabReportCorrected). */
  private async newerCorrectionOf(sub: string, orderId: string, version: number, reportId: string): Promise<boolean> {
    const rec = await this.prisma.webhookReceipt.findFirst({ where: { type: 'LabReportCorrected', payload: { path: ['data', 'orderId'], equals: orderId } }, orderBy: { receivedAt: 'desc' } });
    const v = (rec?.payload as { data?: { reportVersion?: number; reportId?: string } } | null)?.data;
    if (v && Number(v.reportVersion) > version && v.reportId !== reportId) return true;
    const rows = await this.prisma.sharedRecord.findMany({ where: { sub, kind: 'LAB_STRUCTURED', sourceRef: { not: reportId }, reportVersion: { gt: version } } });
    for (const r of rows) { try { if (String(JSON.parse(decryptField(r.payloadEnc!)).orderId) === orderId) return true; } catch { /* unreadable: ignore */ } }
    return false;
  }

  /** LabReportCorrected (contracts: ids and version only, no values): retire the older versions of that order for every patient who holds them. */
  async onReportCorrected(d: any): Promise<Outcome> {
    if (!d || typeof d.reportId !== 'string' || !d.orderId || !Number.isInteger(d.reportVersion)) return 'IGNORED';
    const subs = (await this.providerOwned.labBooking.findMany({ where: { OR: [{ partnerOrderId: String(d.orderId) }, { id: String(d.orderId) }] }, select: { sub: true } })).map((b) => b.sub);
    const holders = subs.length ? subs : (await this.prisma.sharedRecord.findMany({ where: { kind: 'LAB_STRUCTURED', verifyStatus: 'VERIFIED', reportVersion: { lt: d.reportVersion } }, select: { sub: true }, distinct: ['sub'], take: 500 })).map((r) => r.sub);
    let n = 0;
    for (const sub of new Set(holders)) n += await this.supersedeOlder(sub, String(d.orderId), d.reportVersion, d.reportId);
    return n ? 'APPLIED' : 'IGNORED';
  }

  // ───────────── LabReportRevoked ─────────────

  /** Marks every vault copy of that report (link and structured) WITHDRAWN: the values are dropped, provenance stays, the patient is told (no values, no test names). Always applies, flag or not. */
  async onReportRevoked(d: any): Promise<Outcome> {
    if (!d || typeof d.reportId !== 'string' || typeof d.patientRef !== 'string' || !Number.isInteger(d.reportVersion)) return 'IGNORED';
    const targets = await this.subsFor(d.patientRef);
    if (!targets.length) return 'UNMAPPED_PATIENT';
    const code = REASONS.includes(d.reasonCode) ? d.reasonCode : 'OTHER';
    let applied = false;
    for (const t of targets) {
      const rows = await this.prisma.sharedRecord.findMany({ where: { sub: t.sub, kind: { in: ['LAB_RESULT', 'LAB_STRUCTURED'] }, sourceRef: d.reportId, status: 'ACTIVE' } });
      for (const r of rows) {
        if ((r.reportVersion ?? 0) > d.reportVersion) continue; // a newer correction already replaced the revoked version
        if (r.verifyStatus === 'WITHDRAWN') { applied = true; continue; }
        await this.prisma.sharedRecord.update({ where: { id: r.id }, data: { verifyStatus: 'WITHDRAWN', withdrawnAt: new Date(d.revokedAt ?? Date.now()), withdrawnReason: code, reportVersion: Math.max(r.reportVersion ?? 0, d.reportVersion), payloadEnc: encryptField(JSON.stringify({ withdrawn: true, reportId: d.reportId, orderId: d.orderId, labId: d.labId, reportVersion: d.reportVersion })) } });
        await this.prisma.auditLog.create({ data: { actor: 'lab', action: 'wallet.report_withdrawn', resource: 'SharedRecord', resourceId: r.id, metadata: { reasonCode: code, reportVersion: d.reportVersion } } });
        await this.engagement.notify(t.sub, { kind: 'LAB_REPORT_WITHDRAWN', dedupeKey: `LAB_REPORT_WITHDRAWN:${r.id}:${d.reportVersion}` });
        applied = true;
      }
    }
    return applied ? 'APPLIED' : 'IGNORED';
  }

  // ───────────── access: self, guardian (dependants), caregiver ─────────────

  async access(actor: string, q: { dependantId?: string; ownerSub?: string } = {}): Promise<WalletAccess> {
    if (q.dependantId) {
      // AH-C2 P12-12b (D2): the owner's G1 guardianFacts keeps the exact D2 split - not linked / deleted / another guardian is the same 404, linked and expired is 403.
      // Fail closed: an unavailable owner throws a typed 503 (never a wallet access grant, never a wrong 404).
      const d = await this.guardians.guardianFacts(actor, q.dependantId);
      if (!d.linked) throw notFound('DEPENDANT_NOT_FOUND', 'Dependant not found');
      if (d.expired) throw forbidden('GUARDIAN_ACCESS_EXPIRED', 'Guardian access ended when the dependant reached the age of majority');
      return { ownerSub: actor, dependantId: q.dependantId.trim(), via: 'GUARDIAN' };
    }
    if (q.ownerSub && q.ownerSub !== actor) {
      const g = await this.prisma.walletCaregiver.findFirst({ where: { ownerSub: q.ownerSub, caregiverSub: actor, status: 'ACTIVE', expiresAt: { gt: new Date() } } });
      if (!g) throw forbidden('CAREGIVER_ACCESS_DENIED', 'No active caregiver access to this wallet');
      return { ownerSub: q.ownerSub, dependantId: null, via: 'CAREGIVER' };
    }
    return { ownerSub: actor, dependantId: null, via: 'SELF' };
  }
  private writable(a: WalletAccess) { if (a.via === 'CAREGIVER') throw forbidden('CAREGIVER_READ_ONLY', 'Caregiver access is read-only'); }

  async grantCaregiver(owner: string, i: { caregiverSub: string; days?: number }) {
    if (!i.caregiverSub || i.caregiverSub === owner) throw badRequest('INVALID_CAREGIVER', 'Choose another Kiorly account');
    if (!(await this.prisma.patientProfile.findUnique({ where: { sub: i.caregiverSub }, select: { sub: true } }))) throw notFound('CAREGIVER_NOT_FOUND', 'That Kiorly account was not found');
    const days = Math.min(Math.max(Math.floor(i.days ?? 30), 1), 365);
    const g = await this.prisma.walletCaregiver.create({ data: { id: newId('kx_wc'), ownerSub: owner, caregiverSub: i.caregiverSub, expiresAt: new Date(Date.now() + days * 86_400_000) } });
    await this.prisma.auditLog.create({ data: { actor: owner, action: 'wallet.caregiver_granted', resource: 'WalletCaregiver', resourceId: g.id, metadata: { days } } });
    return this.presentCaregiver(g);
  }
  private presentCaregiver(g: { id: string; caregiverSub: string; ownerSub: string; scope: string; expiresAt: Date; status: string }) { return { id: g.id, caregiverSub: g.caregiverSub, ownerSub: g.ownerSub, scope: g.scope, expiresAt: g.expiresAt.toISOString(), status: g.status === 'ACTIVE' && g.expiresAt <= new Date() ? 'EXPIRED' : g.status }; }
  async caregivers(owner: string) { return (await this.prisma.walletCaregiver.findMany({ where: { ownerSub: owner }, orderBy: { createdAt: 'desc' }, take: 50 })).map((g) => this.presentCaregiver(g)); }
  async caregiverFor(actor: string) { return (await this.prisma.walletCaregiver.findMany({ where: { caregiverSub: actor, status: 'ACTIVE', expiresAt: { gt: new Date() } } })).map((g) => this.presentCaregiver(g)); }
  async revokeCaregiver(owner: string, id: string) {
    const r = await this.prisma.walletCaregiver.updateMany({ where: { id, ownerSub: owner, status: 'ACTIVE' }, data: { status: 'REVOKED', revokedAt: new Date() } });
    if (!r.count) throw notFound('CAREGIVER_NOT_FOUND', 'Caregiver access not found');
    return { ok: true };
  }

  // ───────────── reads ─────────────

  private where(a: WalletAccess) { return { sub: a.ownerSub, dependantId: a.dependantId, status: 'ACTIVE', kind: { in: ['LAB_STRUCTURED', 'LAB_RESULT', 'UPLOAD'] } }; }
  private content(r: SharedRecord): any { try { return r.payloadEnc ? JSON.parse(decryptField(r.payloadEnc)) : null; } catch { return null; } }
  private presentRecord(r: SharedRecord) {
    const c = r.kind === 'LAB_STRUCTURED' ? this.content(r) : null;
    return { id: r.id, kind: r.kind, title: r.title, source: r.kind === 'UPLOAD' ? 'PATIENT' : 'LAB', verifyStatus: r.verifyStatus ?? (r.kind === 'UPLOAD' ? 'UNVERIFIED' : null), withdrawn: r.verifyStatus === 'WITHDRAWN', withdrawnReason: r.withdrawnReason, reportVersion: r.reportVersion, performingLab: c?.performingLab ?? null, collectedAt: c?.collectedAt ?? null, signedAt: r.signedAt?.toISOString() ?? null, itemCount: Array.isArray(c?.results) ? c.results.length : null, dependantId: r.dependantId, hasFile: !!r.storageKey, createdAt: r.createdAt.toISOString() };
  }
  async reports(actor: string, q: { dependantId?: string; ownerSub?: string } = {}) {
    const a = await this.access(actor, q); await this.assertEnabled(a.ownerSub);
    const rows = await this.prisma.sharedRecord.findMany({ where: this.where(a), orderBy: [{ signedAt: 'desc' }, { createdAt: 'desc' }], take: 200 });
    return { access: a.via, items: rows.map((r) => this.presentRecord(r)) };
  }
  async report(actor: string, id: string, q: { dependantId?: string; ownerSub?: string } = {}) {
    const a = await this.access(actor, q); await this.assertEnabled(a.ownerSub);
    const r = await this.prisma.sharedRecord.findFirst({ where: { id, ...this.where(a) } });
    if (!r) throw notFound('RECORD_NOT_FOUND', 'Record not found');
    const c = this.content(r);
    return { ...this.presentRecord(r), results: r.verifyStatus === 'WITHDRAWN' ? [] : c?.results ?? [], verification: { status: r.verifyStatus, verifyRef: r.verifyRef, integrityOnly: true, note: 'Platform integrity check by the issuing lab. Not a legal signature.' }, ocr: r.kind === 'UPLOAD' ? { enabled: false, notProof: true } : undefined };
  }
  private async allResults(a: WalletAccess): Promise<WalletResult[]> {
    const rows = await this.prisma.sharedRecord.findMany({ where: { ...this.where(a), kind: 'LAB_STRUCTURED' }, take: 500 });
    const out: WalletResult[] = [];
    for (const r of rows) {
      const c = this.content(r);
      if (r.verifyStatus === 'WITHDRAWN' || !Array.isArray(c?.results)) continue; // withdrawn values no longer exist; they cannot be trended
      for (const x of c.results) out.push({ ...x, recordId: r.id, reportId: c.reportId, reportVersion: c.reportVersion, verifyStatus: 'VERIFIED' });
    }
    return out;
  }
  async trends(actor: string, q: { dependantId?: string; ownerSub?: string; analyte?: string } = {}) {
    const a = await this.access(actor, q); await this.assertEnabled(a.ownerSub);
    const t = buildTrends(await this.allResults(a));
    return { access: a.via, rule: 'A trend joins results only when the method and the unit family are the same. Anything else is listed separately with a reason.', items: q.analyte ? t.filter((x) => x.analyteKey === q.analyte) : t };
  }
  async assign(actor: string, recordId: string, dependantId: string | null) {
    const a = await this.access(actor, {}); await this.assertEnabled(a.ownerSub);
    if (dependantId) await this.access(actor, { dependantId });
    const r = await this.prisma.sharedRecord.updateMany({ where: { id: recordId, sub: actor, status: 'ACTIVE', kind: { in: ['LAB_STRUCTURED', 'LAB_RESULT', 'UPLOAD'] } }, data: { dependantId } });
    if (!r.count) throw notFound('RECORD_NOT_FOUND', 'Record not found');
    return { ok: true };
  }

  // ───────────── secure share ─────────────

  async createShare(actor: string, i: { recordIds: string[]; hours?: number; label?: string; dependantId?: string }) {
    const a = await this.access(actor, { dependantId: i.dependantId }); this.writable(a); await this.assertEnabled(a.ownerSub);
    const ids = [...new Set(i.recordIds ?? [])];
    if (!ids.length || ids.length > 20) throw badRequest('INVALID_RECORDS', '1-20 records');
    const rows = await this.prisma.sharedRecord.findMany({ where: { id: { in: ids }, ...this.where(a) } });
    if (rows.length !== ids.length) throw notFound('RECORD_NOT_FOUND', 'A record was not found');
    if (rows.some((r) => r.verifyStatus === 'WITHDRAWN')) throw conflict('RECORD_WITHDRAWN', 'A withdrawn report cannot be shared');
    // D-69 / D-44: explicit opt-in before anything is written; without a granted LAB_RESULTS record-share consent no share row is created.
    const consent = await this.prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub: a.ownerSub, scope: SHARE_CONSENT_SCOPE } } });
    if (!shareOptInGranted(consent)) throw forbidden('DIAGNOSTICS_OPT_IN_REQUIRED', 'Explicit opt-in to lab-results sharing is required to create a diagnostic share');
    const hours = Math.min(Math.max(Math.floor(i.hours ?? 24), 1), 168);
    const token = randomBytes(32).toString('base64url');
    const s = await this.prisma.walletShare.create({ data: { id: newId('kx_ws'), ownerSub: a.ownerSub, dependantId: a.dependantId, recordIds: ids, tokenHash: sha(token), label: i.label?.slice(0, 80), expiresAt: new Date(Date.now() + hours * 3_600_000) } });
    await this.prisma.auditLog.create({ data: { actor, action: 'wallet.share_created', resource: 'WalletShare', resourceId: s.id, metadata: { count: ids.length, hours } } });
    return { ...this.presentShare(s), url: `${appLinkBaseUrl().replace(/\/$/, '')}/wallet/shared/${token}`, token };
  }
  private presentShare(s: { id: string; label: string | null; expiresAt: Date; revokedAt: Date | null; accessCount: number; lastAccessAt: Date | null; recordIds: unknown }) {
    return { id: s.id, label: s.label, recordCount: (s.recordIds as string[]).length, expiresAt: s.expiresAt.toISOString(), status: s.revokedAt ? 'REVOKED' : s.expiresAt <= new Date() ? 'EXPIRED' : 'ACTIVE', accessCount: s.accessCount, lastAccessAt: s.lastAccessAt?.toISOString() ?? null };
  }
  async shares(actor: string) { return (await this.prisma.walletShare.findMany({ where: { ownerSub: actor }, orderBy: { createdAt: 'desc' }, take: 50 })).map((s) => this.presentShare(s)); }
  async revokeShare(actor: string, id: string) {
    const r = await this.prisma.walletShare.updateMany({ where: { id, ownerSub: actor, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw notFound('SHARE_NOT_FOUND', 'Share not found');
    return { ok: true };
  }
  /** Public, uniform: unknown, expired, revoked, consent-withdrawn, withdrawn-all and flag-off all answer the same 404. The view holds no patient identity or internal ids. */
  async openShare(token: string) {
    const gone = () => notFound('SHARE_NOT_FOUND', 'This link is not available');
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw gone();
    const s = await this.prisma.walletShare.findUnique({ where: { tokenHash: sha(token) } });
    if (!s || !shareTimeValid(s, new Date())) throw gone();
    if (!(await this.enabledFor(s.ownerSub))) throw gone();
    // D-69: opt-in is checked again at every open, so withdrawing LAB_RESULTS ends existing links too.
    const consent = await this.prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub: s.ownerSub, scope: SHARE_CONSENT_SCOPE } } });
    if (!shareOptInGranted(consent)) throw gone();
    await this.prisma.walletShare.update({ where: { id: s.id }, data: { accessCount: { increment: 1 }, lastAccessAt: new Date() } });
    // Declared scope: chosen ids only, same owner and same profile (self/dependant) the share was created for.
    const rows = await this.prisma.sharedRecord.findMany({ where: shareRecordWhere(s) });
    // Minimum necessary: redacted allow-listed view (no internal ids, no full payload passthrough).
    return { expiresAt: s.expiresAt.toISOString(), label: s.label, notice: 'Shared by the patient. Values are as released by the performing lab; patient uploads are unverified.', items: rows.map((r, i) => redactShareItem(r, this.content(r), i)) };
  }

  // ───────────── PDF ─────────────

  async pdf(actor: string, id: string, lang: 'en' | 'ar', q: { dependantId?: string; ownerSub?: string } = {}): Promise<Buffer> {
    const r = await this.report(actor, id, q);
    if (r.withdrawn) throw conflict('RECORD_WITHDRAWN', 'This report was withdrawn by the lab');
    if (r.kind !== 'LAB_STRUCTURED') throw badRequest('NO_STRUCTURED_RESULTS', 'Only structured lab results can be exported as a PDF');
    const ar = lang === 'ar';
    const t = (en: string, a: string) => (ar ? a : en);
    const rows: PdfSection['rows'] = [
      { kind: 'text', text: t('Lab results (Kiorly Diagnostic Wallet)', 'نتائج التحاليل (محفظة التشخيص في كيورلي)'), size: 16, bold: true },
      { kind: 'pair', label: t('Performing lab', 'المعمل المنفذ'), value: String((r.performingLab as any)?.name ?? '') },
      { kind: 'pair', label: t('Report version', 'نسخة التقرير'), value: String(r.reportVersion ?? '') },
      { kind: 'pair', label: t('Verification', 'التحقق'), value: t('Released by the lab, platform integrity check (not a legal signature)', 'صادر من المعمل مع فحص سلامة المنصة (وليس توقيعًا قانونيًا)') },
      { kind: 'rule' },
      { kind: 'columns', cells: [t('Test', 'التحليل'), t('Result', 'النتيجة'), t('Unit', 'الوحدة'), t('Reference', 'المرجع'), t('Method', 'الطريقة')], widths: [30, 18, 14, 20, 18], bold: true },
    ];
    for (const x of r.results as any[]) rows.push({ kind: 'columns', cells: [x.analyteName, String(x.value), x.unit ?? '', x.refText ?? (x.refLow != null || x.refHigh != null ? `${x.refLow ?? ''} - ${x.refHigh ?? ''}` : ''), x.method ?? ''], widths: [30, 18, 14, 20, 18] });
    rows.push({ kind: 'rule' }, { kind: 'text', text: t('Original values and units are shown exactly as released. This document does not replace the lab report or medical advice.', 'القيم والوحدات الأصلية كما صدرت من المعمل. هذا المستند لا يغني عن تقرير المعمل أو المشورة الطبية.'), size: 9 });
    return buildBilingualPdf([{ direction: ar ? 'rtl' : 'ltr', rows }]);
  }
}
