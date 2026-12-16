import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ProvidersService } from '../providers/providers-public';
import { SharedRecord } from '../prisma/generated/client';
import { createHash, createHmac } from 'node:crypto';
import { cfg } from '../common/config';
import { decryptField, encryptField, safeEqual, sha256Hex } from '../common/crypto';
import { ApiError, badRequest, conflict, notFound } from '../common/errors';
import { newId } from '../common/ids';
import { FlagsService } from '../control-plane/control-plane-public';
import { EngagementService } from '../engagement/engagement-public';
import { KiorlyClient, KiorlyHttpError } from '../kiorly/kiorly-public';
import { OutboxService } from '../outbox/outbox-public';
import { PatientService } from '../patient/patient-public';
import { PrismaService } from '../prisma/prisma.service';
import { ipHashOf } from '../common/privacy-hash';
import { parseRxToken, RX_AUDIENCE_ANY, rxQrPayload, rxToken, rxTokenValid, rxVerifyUrl, type RxPurpose } from './rx';
import { patientNoticesEnabled } from '../common/erx-flags';
import { RxVerifyLimiter } from './rx-verify-limiter';
import { STORAGE, StorageAdapter } from './storage';

export const SHARE_SCOPES = ['VISIT_SUMMARY', 'PRESCRIPTIONS', 'LAB_RESULTS', 'SHARE_WITH_OTHER_CLINICS'] as const;
export type ShareScope = (typeof SHARE_SCOPES)[number];
const KIND_OF_SCOPE: Partial<Record<ShareScope, string[]>> = { VISIT_SUMMARY: ['VISIT_SUMMARY'], PRESCRIPTIONS: ['PRESCRIPTION'], LAB_RESULTS: ['LAB_RESULT', 'LAB_STRUCTURED'] };
const UPLOAD_MIME: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 4).toString('latin1') === '%PDF',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
};
const FLAG_SHARING = 'clinic.record_share_patient_app';
const FLAG_VAULT = 'kiorly.record_vault';

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
/** Only the contract's Rx line fields are kept (1.15.0). Nothing is defaulted: a missing quantity stays missing. */
export function normaliseRxItem(i: any) {
  const o: Record<string, unknown> = { name: str(i?.name, 200) ?? 'Medication', dose: str(i?.dose, 100), frequency: str(i?.frequency, 100), durationDays: num(i?.durationDays, 1, 3650), activeIngredient: str(i?.activeIngredient, 200), strength: str(i?.strength, 100), form: str(i?.form, 100), route: str(i?.route, 100), quantity: typeof i?.quantity === 'number' && i.quantity > 0 && i.quantity < 100000 ? i.quantity : undefined, quantityUnit: str(i?.quantityUnit, 40), refills: num(i?.refills, 0, 24), quantitySource: ['PRESCRIBER', 'DERIVED', 'UNSPECIFIED'].includes(i?.quantitySource) ? i.quantitySource : undefined };
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}
export function normalisePrescriber(p: any) {
  if (!p || typeof p !== 'object') return undefined;
  const f = p.facility && typeof p.facility === 'object' ? Object.fromEntries(Object.entries({ id: str(p.facility.id, 80), name: str(p.facility.name, 200), nameAr: str(p.facility.nameAr, 200) }).filter(([, v]) => v)) : undefined;
  const o = Object.fromEntries(Object.entries({ id: str(p.id, 80), name: str(p.name, 200), nameAr: str(p.nameAr, 200), licenceNo: str(p.licenceNo, 80), licenceVerified: typeof p.licenceVerified === 'boolean' ? p.licenceVerified : undefined, profession: str(p.profession, 80), specialty: str(p.specialty, 80), facility: f && Object.keys(f).length ? f : undefined }).filter(([, v]) => v !== undefined));
  return Object.keys(o).length ? o : undefined;
}
function rxValidity(d: any) {
  const vu = typeof d?.validUntil === 'string' && Number.isFinite(Date.parse(d.validUntil)) ? new Date(d.validUntil).toISOString() : undefined;
  return { validUntil: vu, validityDays: vu ? undefined : num(d?.validityDays, 1, 3650) };
}

type Outcome = 'APPLIED' | 'IGNORED' | 'UNMAPPED_PATIENT';

/**
 * Records & continuity (KXM-RC-01..03, KX-11). Clinical content is AES-GCM encrypted at rest, returned only to the owning
 * patient, redacted from webhook receipts, and NEVER written to logs or analytics.
 */

/**
 * True when `v` is a non-empty string made only of base64 characters and whitespace. A single regex over the whole text (`/^[A-Za-z0-9+/=\s]+$/`) overflows V8's regexp
 * backtrack stack on a multi-megabyte upload and throws `RangeError: Maximum call stack size exceeded`, which surfaced as an intermittent 500 for files near the 5 MB limit
 * (found by the integration suite, RC-01). A linear scan has no such limit.
 */
export function isBase64Text(v: unknown): boolean {
  if (typeof v !== 'string' || v.length === 0) return false;
  for (let k = 0; k < v.length; k++) {
    const c = v.charCodeAt(k);
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 43 || c === 47 || c === 61 || c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 160 || c === 0xfeff || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0x1680;
    if (!ok) return false;
  }
  return true;
}

@Injectable()
export class RecordsService implements OnModuleInit {
  private readonly log = new Logger('records');
  constructor(
    private readonly prisma: PrismaService, private readonly patients: PatientService, private readonly outbox: OutboxService, private readonly kiorly: KiorlyClient,
    private readonly flags: FlagsService, private readonly engagement: EngagementService, @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly rxLimiter: RxVerifyLimiter, @Optional() @Inject(ProvidersService) private readonly providers?: ProvidersService,
  ) {}

  onModuleInit() {
    this.outbox.register('kiorly.record_share_consent', (e) => this.pushConsent(e.payload));
    this.patients.registerExport('vault', async (sub) => {
      const rows = await this.prisma.sharedRecord.findMany({ where: { sub, status: 'ACTIVE' } });
      return rows.map((r) => ({ ...this.present(r), content: r.payloadEnc ? JSON.parse(decryptField(r.payloadEnc)) : null }));
    });
    this.patients.registerAnonymizer('vault', async (sub) => { await this.deleteAllFor(sub); });
  }

  // ───────────── flags ─────────────

  private async market(sub: string) { return (await this.patients.profileBySub(sub))?.market ?? 'EG'; }
  async vaultWritable(sub: string) { return this.flags.isEnabled(FLAG_VAULT, { market: await this.market(sub) }); }
  async canGrantSharing(sub: string) {
    const m = await this.market(sub);
    return (await this.flags.isEnabled(FLAG_VAULT, { market: m })) && (await this.flags.isEnabled(FLAG_SHARING, { market: m }));
  }

  // ───────────── presentation ─────────────

  present(r: SharedRecord) {
    return {
      id: r.id, kind: r.kind, title: r.title, source: r.kind === 'UPLOAD' ? 'PATIENT' : r.kind === 'LAB_RESULT' || r.kind === 'LAB_STRUCTURED' ? 'LAB' : 'CLINIC',
      // Diagnostic Wallet (ADR-076): a patient upload is always UNVERIFIED (OCR output, when it exists, is never proof); a lab-released record is VERIFIED until the lab withdraws it.
      verifyStatus: r.verifyStatus ?? (r.kind === 'UPLOAD' ? 'UNVERIFIED' : null), withdrawnAt: r.withdrawnAt?.toISOString() ?? null, reportVersion: r.reportVersion ?? null, clinicId: r.clinicId, dependantId: r.dependantId, signedAt: r.signedAt?.toISOString() ?? null,
      hasFile: !!r.storageKey, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, createdAt: r.createdAt.toISOString(),
      ...(r.kind === 'PRESCRIPTION' && r.rxState ? { rxState: r.rxState } : {}), // eRx P2-4: only present when the issuing Clinic cancelled or replaced it
    };
  }

  async list(sub: string, kind?: string) {
    const rows = await this.prisma.sharedRecord.findMany({ where: { sub, status: 'ACTIVE', ...(kind ? { kind } : {}) }, orderBy: [{ signedAt: 'desc' }, { createdAt: 'desc' }], take: 200 });
    return { items: rows.map((r) => this.present(r)), readOnly: !(await this.vaultWritable(sub)) };
  }

  private async owned(sub: string, id: string): Promise<SharedRecord> {
    const r = await this.prisma.sharedRecord.findUnique({ where: { id } });
    if (!r || r.sub !== sub || r.status !== 'ACTIVE') throw notFound('RECORD_NOT_FOUND', 'Record not found');
    return r;
  }

  async detail(sub: string, id: string) {
    const r = await this.owned(sub, id);
    const base = this.present(r);
    const content = r.payloadEnc ? (JSON.parse(decryptField(r.payloadEnc)) as Record<string, any>) : undefined;
    if (r.kind === 'VISIT_SUMMARY') return { ...base, content };
    if (r.kind === 'LAB_RESULT') return { ...base, report: r.verifyStatus === 'WITHDRAWN' ? { withdrawn: true, reportId: content?.reportId, reportVersion: content?.reportVersion } : content };
    if (r.kind === 'LAB_STRUCTURED') return { ...base, structured: content };
    if (r.kind === 'PRESCRIPTION') return { ...base, prescription: { encounterId: content?.encounterId ?? r.sourceRef, clinicId: r.clinicId, items: content?.items ?? null, itemsAvailable: Array.isArray(content?.items), validUntil: content?.validUntil ?? null, prescriber: content?.prescriber ?? null }, verification: this.verification(r, content) };
    return base;
  }

  private rxContent(r: SharedRecord): Record<string, any> | undefined {
    try { return r.payloadEnc ? (JSON.parse(decryptField(r.payloadEnc)) as Record<string, any>) : undefined; } catch { return undefined; }
  }
  /** Prescription end of life: the issuer's validUntil (or signedAt + validityDays). Absent = the issuer stated none (the token TTL still applies). */
  private validUntilMs(r: SharedRecord, c: Record<string, any> | undefined): number | null {
    const v = c?.validUntil ? Date.parse(String(c.validUntil)) : NaN;
    if (Number.isFinite(v)) return v;
    const d = Number(c?.validityDays);
    return Number.isFinite(d) && d > 0 ? (r.signedAt ?? r.createdAt).getTime() + d * 86_400_000 : null;
  }
  /** Issues a fresh expiring token for a record. Never reuses an old one: the QR is regenerated each time the card is opened. */
  private issue(r: SharedRecord, content: Record<string, any> | undefined, o: { purpose?: RxPurpose; audience?: string; ttlMs?: number } = {}) {
    return rxToken(r.id, r.signedAt ?? r.createdAt, { ...o, maxExpiresAtMs: this.validUntilMs(r, content), notBeforeMs: r.rxTokensRevokedAt?.getTime() });
  }
  private verification(r: SharedRecord, content?: Record<string, any>) {
    const { token, claims } = this.issue(r, content ?? this.rxContent(r));
    return { token, qrPayload: rxQrPayload(token), verifyUrl: rxVerifyUrl(token), expiresAt: new Date(claims.expiresAtMs).toISOString(), purpose: 'PATIENT_QR' };
  }

  /** A prescription the issuing Clinic cancelled or replaced is never handed out again (a token for it would only ever answer REVOKED). */
  private assertRxUsable(r: SharedRecord) {
    if (r.rxState) throw conflict(r.rxState === 'CANCELLED' ? 'RX_CANCELLED' : 'RX_SUPERSEDED', r.rxState === 'CANCELLED' ? 'The prescriber cancelled this prescription' : 'The prescriber replaced this prescription with a newer one');
  }

  /** Patient asks for a token for ONE pharmacy (or a custom lifetime): the verifier must then present that pharmacy id. */
  async issueRxToken(sub: string, recordId: string, i: { pharmacyId?: string; ttlMinutes?: number }) {
    const r = await this.owned(sub, recordId);
    if (r.kind !== 'PRESCRIPTION') throw badRequest('NOT_A_PRESCRIPTION', 'Record is not a prescription');
    this.assertRxUsable(r);
    if (i.pharmacyId !== undefined && (!/^[A-Za-z0-9_-]{1,64}$/.test(i.pharmacyId) || i.pharmacyId === RX_AUDIENCE_ANY)) throw badRequest('INVALID_PHARMACY', 'pharmacyId is not valid');
    const ttlMs = Math.min(Math.max(Math.floor(i.ttlMinutes ?? 0), 0), cfg().rxTokenTtlHours * 60) * 60_000 || undefined;
    const { token, claims } = this.issue(r, this.rxContent(r), { audience: i.pharmacyId, ttlMs });
    return { token, qrPayload: rxQrPayload(token), verifyUrl: rxVerifyUrl(token), expiresAt: new Date(claims.expiresAtMs).toISOString(), purpose: 'PATIENT_QR', pharmacyId: i.pharmacyId ?? null };
  }
  /** Kills every token issued so far for this prescription (lost phone, shared QR) and returns a fresh one. */
  async revokeRxTokens(sub: string, recordId: string) {
    const r0 = await this.owned(sub, recordId);
    if (r0.kind !== 'PRESCRIPTION') throw badRequest('NOT_A_PRESCRIPTION', 'Record is not a prescription');
    const r = await this.prisma.sharedRecord.update({ where: { id: r0.id }, data: { rxTokensRevokedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { actor: sub, action: 'rx.tokens_revoked', resource: 'SharedRecord', resourceId: r.id } });
    return { revoked: true, verification: this.verification(r) };
  }

  /** The prescription lines of the SIGNED copy (the patient's vault record). Quantity is only what the issuer sent: never a default. */
  private rxLines(c: Record<string, any> | undefined): Record<string, unknown>[] | undefined {
    if (!Array.isArray(c?.items) || !c!.items.length) return undefined;
    return c!.items.map((i: any) => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== null && v !== undefined)));
  }

  /** For pharmacy orders: the patient's own active prescription + the token Kiorly Pharmacy verifies via GET /rx/verify, plus the signed content (lines, validity, prescriber). */
  async prescriptionForOrder(sub: string, recordId: string, pharmacyId?: string) {
    const r = await this.owned(sub, recordId);
    if (r.kind !== 'PRESCRIPTION') throw badRequest('NOT_A_PRESCRIPTION', 'Record is not a prescription');
    this.assertRxUsable(r);
    const c = this.rxContent(r);
    const audience = cfg().rxOrderTokenBindPharmacy && pharmacyId && /^[A-Za-z0-9_-]{1,64}$/.test(pharmacyId) ? pharmacyId : undefined;
    const { token } = this.issue(r, c, { purpose: 'O', audience });
    const vu = this.validUntilMs(r, c);
    return {
      id: r.id, clinicId: r.clinicId, verificationToken: token, signedAt: (r.signedAt ?? r.createdAt).toISOString(),
      validUntil: vu ? new Date(vu).toISOString() : undefined, prescriber: c?.prescriber as Record<string, any> | undefined, lines: this.rxLines(c),
    };
  }

  async prescriptions(sub: string) {
    const rows = await this.prisma.sharedRecord.findMany({ where: { sub, kind: 'PRESCRIPTION', status: 'ACTIVE' }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((r) => ({ ...this.present(r), verification: this.verification(r) }));
  }

  /**
   * Public pharmacist-facing check (eRx P0-4). Uniform for everything that is not a validly signed token: malformed, forged, unknown record, wrong
   * pharmacy, legacy past its window all answer `{valid:false,status:'UNKNOWN'}` after the same work (a lookup always happens). Only the holder of a genuinely
   * signed token learns EXPIRED / REVOKED. Throttled per IP, per token subject and per IP failures; every call writes a PHI-free access log row.
   */
  async verifyRx(token: string, ctx: { ip?: string; pharmacyId?: string } = {}) {
    const ipHash = ipHashOf(ctx.ip);
    const p = parseRxToken(token);
    await this.rxLimiter.admit(ipHash, p ? `${p.v === 2 ? p.claims.recordId : p.recordId}` : null);
    const id = p ? (p.v === 2 ? p.claims.recordId : p.recordId) : 'kx_rec_none';
    const r = await this.prisma.sharedRecord.findUnique({ where: { id } });
    const unknown = { valid: false as const, status: 'UNKNOWN' as const };
    let out: { valid: boolean; status: string; clinicId?: string; signedAt?: string; trustLevel?: string } = unknown;
    let authentic = false;
    if (p && r && r.kind === 'PRESCRIPTION' && rxTokenValid(p, r.signedAt ?? r.createdAt)) {
      const signedAt = r.signedAt ?? r.createdAt; const now = Date.now();
      if (p.v === 1) {
        const days = cfg().rxLegacyTokenDays;
        authentic = days > 0 && now < signedAt.getTime() + days * 86_400_000;
      } else {
        const aud = p.claims.audience;
        authentic = aud === RX_AUDIENCE_ANY || (!!ctx.pharmacyId && ctx.pharmacyId === aud);
      }
      if (authentic) {
        const c = this.rxContent(r); const vu = this.validUntilMs(r, c);
        if (r.status !== 'ACTIVE' || !!r.rxState || (p.v === 2 && p.claims.issuedAtMs <= (r.rxTokensRevokedAt?.getTime() ?? 0)) || (p.v === 1 && !!r.rxTokensRevokedAt)) out = { valid: false, status: 'REVOKED' };
        else if ((p.v === 2 && now >= p.claims.expiresAtMs) || (vu !== null && now >= vu)) out = { valid: false, status: 'EXPIRED' };
        else out = { valid: true, status: 'ACTIVE', clinicId: r.clinicId ?? undefined, signedAt: signedAt.toISOString(), trustLevel: 'L1' /* D-1: a kxrx token only, no signature artefact yet (L2 needs a managed key) */ };
      }
    }
    if (!authentic) await this.rxLimiter.failed(ipHash).catch(() => undefined);
    // access log: outcome class, token version/purpose and a daily-rotating keyed IP hash. No token, no patient, no drug data; the record id only for an authentic token.
    await this.prisma.auditLog.create({ data: { actor: 'public', action: 'rx.verify', resource: 'SharedRecord', resourceId: authentic ? id : null, metadata: { outcome: authentic ? out.status : 'UNKNOWN', tokenVersion: p ? p.v : 0, purpose: p?.v === 2 ? p.claims.purpose : undefined, bound: p?.v === 2 ? p.claims.audience !== RX_AUDIENCE_ANY : undefined, ipHash } } }).catch(() => undefined);
    return out;
  }

  // ───────────── patient uploads (local storage adapter) ─────────────

  async upload(sub: string, i: { fileName: string; mimeType: string; contentBase64: string; title?: string }) {
    const check = UPLOAD_MIME[i.mimeType];
    if (!check) throw badRequest('UNSUPPORTED_FILE_TYPE', 'Only PDF, JPEG and PNG files can be uploaded', { allowed: Object.keys(UPLOAD_MIME) });
    if (!isBase64Text(i.contentBase64)) throw badRequest('INVALID_CONTENT', 'contentBase64 must be base64');
    const buf = Buffer.from(i.contentBase64, 'base64');
    if (!buf.length) throw badRequest('EMPTY_FILE', 'File is empty');
    if (buf.length > cfg().vaultMaxBytes) throw badRequest('FILE_TOO_LARGE', `Max ${cfg().vaultMaxBytes} bytes`, { maxBytes: cfg().vaultMaxBytes });
    if (!check(buf)) throw badRequest('MIME_MISMATCH', 'File content does not match its declared type');
    await this.scanOrRefuse(sub, i.fileName, buf);
    const id = newId('kx_rec');
    const key = `${createHash('sha1').update(sub).digest('hex').slice(0, 12)}/${id}`;
    await this.storage.put(key, buf);
    const name = i.fileName.replace(/[\\/\0]/g, '_').slice(0, 120);
    const r = await this.prisma.sharedRecord.create({ data: { id, sub, kind: 'UPLOAD', title: (i.title ?? name).slice(0, 120), storageKey: key, fileName: name, mimeType: i.mimeType, sizeBytes: buf.length, sha256: sha256Hex(buf), signedAt: null, verifyStatus: 'UNVERIFIED' } });
    return this.present(r);
  }

  /**
   * E47: with KX_WIRE_MALWARE=true (default OFF) an upload is scanned through the provider-adapter layer first and ONLY a CLEAN verdict is stored.
   * Fail closed: an infected, unknown or errored scan, or a scanner that cannot be reached (including the family flag being off), stores nothing.
   */
  private async scanOrRefuse(sub: string, fileName: string, buf: Buffer) {
    if (process.env.KX_WIRE_MALWARE !== 'true') return;
    if (!this.providers) throw new ApiError(503, 'SCAN_UNAVAILABLE', 'The upload scanner is not available; nothing was stored');
    let verdict = 'ERROR';
    try {
      const port = await this.providers.port<never>('malware_scan', { tenantId: 'platform', actor: sub }) as unknown as { scan(x: { filename: string; sizeBytes: number; sha256: string; bytes: Buffer }): Promise<{ value: { verdict: string } }> };
      verdict = (await port.scan({ filename: fileName.replace(/[\\/\0]/g, '_').slice(0, 120), sizeBytes: buf.length, sha256: sha256Hex(buf), bytes: buf })).value.verdict;
    } catch { throw new ApiError(503, 'SCAN_UNAVAILABLE', 'The upload scanner is not available; nothing was stored'); }
    if (verdict === 'INFECTED') throw new ApiError(422, 'UPLOAD_REJECTED', 'The file was rejected by the malware scan; nothing was stored');
    if (verdict !== 'CLEAN') throw new ApiError(503, 'SCAN_UNAVAILABLE', 'The file could not be scanned; nothing was stored');
  }

  async content(sub: string, id: string): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
    const r = await this.owned(sub, id);
    if (!r.storageKey) throw notFound('NO_FILE', 'This record has no file');
    return { bytes: await this.storage.get(r.storageKey), mimeType: r.mimeType ?? 'application/octet-stream', fileName: r.fileName ?? 'file' };
  }

  /** Patient removes a record from the vault. Always allowed (flag OFF never blocks a patient's right to delete). */
  async remove(sub: string, id: string) {
    const r = await this.owned(sub, id);
    await this.purge(r, 'PATIENT_DELETED');
    return { ok: true };
  }

  private async purge(r: SharedRecord, reason: string) {
    if (r.storageKey) await this.storage.delete(r.storageKey).catch(() => undefined);
    await this.prisma.sharedRecord.update({ where: { id: r.id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: reason, payloadEnc: null, storageKey: null, fileName: null, sha256: null, title: null } });
    await this.cancelFollowUpsForRecord(r.id);
  }
  private async deleteAllFor(sub: string) {
    for (const r of await this.prisma.sharedRecord.findMany({ where: { sub, status: 'ACTIVE' } })) await this.purge(r, 'ACCOUNT_DELETED');
    await this.prisma.recordShareConsent.deleteMany({ where: { sub } });
  }

  // ───────────── record-share consent (per scope) ─────────────

  async sharing(sub: string) {
    const rows = await this.prisma.recordShareConsent.findMany({ where: { sub } });
    return { scopes: SHARE_SCOPES.map((scope) => { const r = rows.find((x) => x.scope === scope); return { scope, granted: !!r?.granted, updatedAt: r?.updatedAt.toISOString() ?? null }; }), canGrant: await this.canGrantSharing(sub) };
  }

  /** Granting needs both flags (OFF => 403 FEATURE_DISABLED, no NEW sharing). Revoking is ALWAYS possible and deletes Kiorex copies immediately. */
  async setSharing(sub: string, scope: string, granted: boolean) {
    if (!(SHARE_SCOPES as readonly string[]).includes(scope)) throw badRequest('UNKNOWN_SCOPE', 'Unknown record-share scope', { allowed: SHARE_SCOPES });
    const m = await this.market(sub);
    if (granted) { await this.flags.assertEnabled(FLAG_VAULT, { market: m }); await this.flags.assertEnabled(FLAG_SHARING, { market: m }); }
    await this.prisma.recordShareConsent.upsert({ where: { sub_scope: { sub, scope } }, create: { sub, scope, granted }, update: { granted } });
    const any = await this.prisma.recordShareConsent.count({ where: { sub, granted: true } });
    await this.patients.setConsent(sub, 'RECORD_SHARING', any > 0, 'vault');
    if (!granted) await this.deleteScopeCopies(sub, scope as ShareScope, 'REVOKED_BY_PATIENT');
    const links = await this.prisma.kiorlyPatientLink.findMany({ where: { sub, status: 'LINKED' } });
    for (const l of links) {
      await this.outbox.enqueue(this.prisma, { type: 'kiorly.record_share_consent', target: 'KIORLY', aggregateType: 'RecordShareConsent', aggregateId: `${sub}:${l.kiorlyPatientId}`, payload: { kiorlyPatientId: l.kiorlyPatientId, clinicId: l.clinicId, scope, granted }, dedupeKey: `kiorly.record_share_consent:${l.kiorlyPatientId}:${scope}:${granted}:${Date.now()}` });
    }
    return this.sharing(sub);
  }

  private async pushConsent(p: { kiorlyPatientId: string; clinicId?: string; scope: string; granted: boolean }) {
    try {
      await this.kiorly.upsertRecordShareConsents(p.kiorlyPatientId, [{ scope: p.scope, granted: p.granted }], p.clinicId);
    } catch (err) {
      // 404 = the clinic does not know this patient: the link is stale and retrying can never succeed. Mark it so no further pushes fan out to it
      // (every later consent change would otherwise add another event that dies after 8 attempts) and drop this event instead of dead-lettering it.
      if (!(err instanceof KiorlyHttpError) || err.status !== 404) throw err;
      await this.prisma.kiorlyPatientLink.updateMany({ where: { kiorlyPatientId: p.kiorlyPatientId, ...(p.clinicId ? { clinicId: p.clinicId } : {}), status: 'LINKED' }, data: { status: 'STALE' } });
      this.log.warn(`record-share consent push skipped: Kiorly patient ${p.kiorlyPatientId} not found, link marked STALE`);
    }
  }

  private async deleteScopeCopies(sub: string, scope: ShareScope, reason: string) {
    const kinds = KIND_OF_SCOPE[scope];
    if (!kinds) return 0;
    const rows = await this.prisma.sharedRecord.findMany({ where: { sub, kind: { in: kinds }, status: 'ACTIVE' } });
    for (const r of rows) await this.purge(r, reason);
    return rows.length;
  }

  // ───────────── Kiorly record-share events (KX-11) ─────────────

  /** Receipts keep metadata only: clinical content is stripped before the payload is persisted. */
  static redactEnvelope(env: any) {
    const d = env?.data;
    if (!d) return env;
    // Clinic telehealth: the patient join URL carries a bearer token: never stored in the receipt
    if (/^telehealth\./i.test(env.type) || d.telehealth) {
      const strip = (o: any) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, /^(joinUrl|patientJoinUrl|token)$/i.test(k) && v ? '[REDACTED]' : v])) : o);
      return { ...env, data: { ...strip(d), ...(d.telehealth ? { telehealth: strip(d.telehealth) } : {}) } };
    }
    // Rev 2.3: addresses, coordinates and phones never reach the receipt store (the contract schemas forbid them; this is defence in depth)
    if (/^(HOME_VISIT_|SAFETY_ALERT_|CARE_PLAN_)/.test(env.type)) return { ...env, data: Object.fromEntries(Object.entries(d).filter(([k]) => !/^(visitAddress|address|line1|lat|lng|latitude|longitude|geostamp|phone|mobile|email)$/i.test(k))) };
    // KNLAB01: demographics, identifiers and tube labels are relayed to the lab and never stored in the receipt
    if (env.type === 'LabOrderPlaced') return { ...env, data: { ...d, consentToken: d.consentToken ? '[REDACTED]' : undefined, patient: d.patient ? '[REDACTED]' : undefined, identifiersChecked: d.identifiersChecked ? '[REDACTED]' : undefined, nurseCollection: d.nurseCollection ? { collectedAt: d.nurseCollection.collectedAt, samples: d.nurseCollection.samples ? d.nurseCollection.samples.length : 0 } : undefined } };
    // contracts 1.17.0: the one lab event with values. Values, consent token and the verify reference never reach the receipt store.
    if (env.type === 'LabStructuredResultsShared') return { ...env, data: { reportId: d.reportId, orderId: d.orderId, reportVersion: d.reportVersion, performingLab: d.performingLab ? { labId: d.performingLab.labId } : undefined, consentToken: d.consentToken ? '[REDACTED]' : undefined, verifyRef: d.verifyRef ? '[REDACTED]' : undefined, patientRef: '[REDACTED]', items: Array.isArray(d.items) ? d.items.length : 0 } };
    if (env.type === 'VISIT_SUMMARY_SHARED') return { ...env, data: { ...d, summary: d.summary ? { encounterId: d.summary.encounterId, clinicId: d.summary.clinicId, signedAt: d.summary.signedAt, soap: '[REDACTED]' } : undefined } };
    // eRx relay: the hand-off carries drug lines, the prescriber and the patient's consent token: the receipt keeps ids and a line count only (the relay holds the payload encrypted, and only until the pharmacy acknowledged it)
    if (env.type === 'PrescriptionIssued') return { ...env, data: { prescriptionId: d.prescriptionId, encounterId: d.encounterId, clinicId: d.clinicId, version: d.version, issuedAt: d.issuedAt, items: Array.isArray(d.items) ? d.items.length : 0, consentToken: d.consentToken ? '[REDACTED]' : undefined, patientRef: '[REDACTED]', prescriber: d.prescriber ? '[REDACTED]' : undefined, prescriberId: d.prescriberId ? '[REDACTED]' : undefined } };
    if (env.type === 'PRESCRIPTION_SHARED') return { ...env, data: { ...d, items: d.items ? '[REDACTED]' : undefined } };
    return env;
  }

  private async subsFor(kiorlyPatientId: string) {
    return this.prisma.kiorlyPatientLink.findMany({ where: { kiorlyPatientId, status: 'LINKED' } });
  }
  private async intakeAllowed(sub: string) {
    const m = await this.market(sub);
    return (await this.flags.isEnabled(FLAG_VAULT, { market: m })) && (await this.flags.isEnabled(FLAG_SHARING, { market: m }));
  }
  private async patientRevokedLocally(sub: string, scope: ShareScope) {
    const c = await this.prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub, scope } } });
    return !!c && !c.granted;
  }

  async onKiorlyEvent(env: { type: string; eventId?: string; aggregateId?: string; data: Record<string, any> }): Promise<Outcome> {
    const d = env.data;
    if (env.type === 'RECORD_SHARE_REVOKED') return this.onRevoked(d);
    const links = await this.subsFor(String(d.patientId ?? ''));
    if (!links.length) return 'UNMAPPED_PATIENT';
    if (env.type === 'VISIT_SUMMARY_SHARED') {
      const expect = createHmac('sha256', cfg().recordShareSecret).update(JSON.stringify(d.summary ?? null), 'utf8').digest('hex');
      if (!d.summary || typeof d.signature !== 'string' || !safeEqual(expect, d.signature)) {
        await this.prisma.auditLog.create({ data: { actor: 'kiorly', action: 'records.invalid_signature', resource: 'WebhookReceipt', resourceId: env.eventId ?? null } });
        return 'IGNORED'; // non-retryable: a bad signature never becomes valid
      }
    }
    let applied = false;
    for (const l of links) {
      const scope: ShareScope = env.type === 'PRESCRIPTION_SHARED' ? 'PRESCRIPTIONS' : 'VISIT_SUMMARY';
      if (!(await this.intakeAllowed(l.sub))) continue; // kiorly.record_vault / clinic.record_share_patient_app OFF: no new shares
      if (await this.patientRevokedLocally(l.sub, scope)) continue;
      if (env.type === 'VISIT_SUMMARY_SHARED') await this.storeVisitSummary(l, d, env.eventId);
      else await this.storePrescription(l, d, env.eventId);
      applied = true;
    }
    return applied ? 'APPLIED' : 'IGNORED';
  }

  private async upsertRecord(l: { sub: string; clinicId: string; kiorlyPatientId: string; dependantId: string | null }, kind: string, sourceRef: string, data: { title: string; payload: unknown; signedAt: Date | null; eventId?: string; verifyStatus?: string; reportVersion?: number }) {
    const where = { sub_kind_sourceRef: { sub: l.sub, kind, sourceRef } };
    const fields = { clinicId: l.clinicId, kiorlyPatientId: l.kiorlyPatientId, dependantId: l.dependantId, title: data.title, payloadEnc: encryptField(JSON.stringify(data.payload)), signedAt: data.signedAt, sourceEventId: data.eventId, status: 'ACTIVE', revokedAt: null, revokedReason: null, ...(kind === 'PRESCRIPTION' ? { rxState: null, rxStateAt: null } : {}), ...(data.verifyStatus ? { verifyStatus: data.verifyStatus, reportVersion: data.reportVersion ?? null, withdrawnAt: null, withdrawnReason: null } : {}) };
    const existing = await this.prisma.sharedRecord.findUnique({ where });
    // eRx P2-4: a copy signed at or before the instant the issuing Clinic cancelled or replaced the prescription is that same (dead) content arriving late: it cannot revive it. Only a newer signed copy can.
    if (kind === 'PRESCRIPTION' && existing?.rxState && existing.rxStateAt && data.signedAt && data.signedAt.getTime() <= existing.rxStateAt.getTime()) return { rec: existing, isNew: false };
    // V4.3 section 94: a copy the patient deleted stays deleted when the same content is delivered again; only content signed after the deletion returns.
    if (existing?.revokedReason === 'PATIENT_DELETED' && existing.revokedAt && !(data.signedAt && data.signedAt > existing.revokedAt)) return { rec: existing, isNew: false };
    // an amended prescription (a different event for the same encounter) kills every token issued for the old content; an idempotent re-delivery does not
    const amended = kind === 'PRESCRIPTION' && !!existing && existing.sourceEventId !== (data.eventId ?? null);
    const rec = existing
      ? await this.prisma.sharedRecord.update({ where, data: amended ? { ...fields, rxTokensRevokedAt: new Date() } : fields })
      : await this.prisma.sharedRecord.create({ data: { id: newId('kx_rec'), sub: l.sub, kind, sourceRef, ...fields } });
    return { rec, isNew: !existing || existing.status !== 'ACTIVE' };
  }

  private async storeVisitSummary(l: any, d: any, eventId?: string) {
    const s = d.summary;
    const { rec, isNew } = await this.upsertRecord(l, 'VISIT_SUMMARY', String(s.encounterId), { title: 'Visit summary', payload: { encounterId: s.encounterId, soap: s.soap }, signedAt: s.signedAt ? new Date(s.signedAt) : null, eventId });
    const days = Number(s.followUp?.intervalDays ?? s.followUpDays); // additive optional field (KXM-RC-03); Kiorly emits none today
    if (Number.isInteger(days) && days >= 1 && days <= 730 && isNew) await this.createFollowUp({ sub: l.sub, recordId: rec.id, clinicId: l.clinicId, afterDays: days, source: 'DOCTOR', from: rec.signedAt ?? new Date() });
    if (isNew) await this.engagement.notify(l.sub, { kind: 'RECORD_SHARED', dedupeKey: `RECORD_SHARED:${rec.id}:${rec.updatedAt.getTime()}` });
  }
  private async storePrescription(l: any, d: any, eventId?: string) {
    const { rec, isNew } = await this.upsertRecord(l, 'PRESCRIPTION', String(d.encounterId), { title: 'Prescription', payload: { encounterId: d.encounterId, clinicId: d.clinicId, items: Array.isArray(d.items) ? d.items.map(normaliseRxItem) : undefined, ...rxValidity(d), prescriber: normalisePrescriber(d.prescriber) }, signedAt: d.signedAt ? new Date(d.signedAt) : null, eventId });
    if (isNew) await this.engagement.notify(l.sub, { kind: 'RECORD_SHARED', dedupeKey: `RECORD_SHARED:${rec.id}:${rec.updatedAt.getTime()}` });
  }

  /**
   * eRx P2-4 (contracts 1.16.0): the issuing Clinic cancelled or replaced a prescription. Always applies (it only ever takes access away, so the vault flags and the
   * patient's sharing consent do not gate it). The vault copy is kept (the patient's own record of what happened) but marked, every token minted so far is dead,
   * no new token is handed out, and the public verify answers REVOKED. Idempotent (same state twice changes nothing; CANCELLED is never downgraded to SUPERSEDED),
   * ordered by the issuer's clock (a copy signed after the event is newer content and is left alone), row-locked against a concurrent re-share, never carries PHI.
   */
  async onRxLifecycle(type: 'PrescriptionCancelled' | 'PrescriptionSuperseded', d: Record<string, any>): Promise<Outcome> {
    const encounterId = typeof d.encounterId === 'string' && d.encounterId ? d.encounterId : typeof d.prescriptionId === 'string' ? String(d.prescriptionId).split(':v')[0]! : '';
    const patientRef = typeof d.patientRef === 'string' ? d.patientRef : '';
    if (!encounterId || !patientRef) return 'IGNORED';
    const state = type === 'PrescriptionCancelled' ? 'CANCELLED' : 'SUPERSEDED';
    const atMs = Date.parse(String(type === 'PrescriptionCancelled' ? d.cancelledAt : d.supersededAt));
    const at = new Date(Number.isFinite(atMs) ? atMs : Date.now());
    const links = await this.subsFor(patientRef);
    if (!links.length) return 'UNMAPPED_PATIENT';
    let applied = false;
    for (const l of links) {
      const out = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "SharedRecord" WHERE sub = ${l.sub} AND kind = 'PRESCRIPTION' AND "sourceRef" = ${encounterId} FOR UPDATE`;
        if (!rows.length) return 'NONE' as const;
        const rec = await tx.sharedRecord.findUniqueOrThrow({ where: { id: rows[0]!.id } });
        if (rec.clinicId && typeof d.clinicId === 'string' && d.clinicId && rec.clinicId !== d.clinicId) return 'OTHER_CLINIC' as const;
        if (rec.signedAt && rec.signedAt.getTime() > at.getTime()) return 'NEWER_COPY' as const; // content signed after this event: not the version it talks about
        if (rec.rxState === 'CANCELLED' || rec.rxState === state) return 'ALREADY' as const;
        await tx.sharedRecord.update({ where: { id: rec.id }, data: { rxState: state, rxStateAt: at, rxTokensRevokedAt: new Date() } });
        await tx.auditLog.create({ data: { actor: 'kiorly', action: `rx.${state.toLowerCase()}`, resource: 'SharedRecord', resourceId: rec.id, metadata: { type, version: typeof d.version === 'number' ? d.version : undefined } } });
        return { applied: 'APPLIED' as const, recordId: rec.id };
      });
      if (typeof out === 'object') {
        // the patient is told once per record and state (no drug, doctor or patient name in the message). Off unless ERX_PATIENT_NOTICES is on. Never fails the lifecycle event.
        if (patientNoticesEnabled()) await this.engagement.notify(l.sub, { kind: state === 'CANCELLED' ? 'RX_CANCELLED' : 'RX_SUPERSEDED', dedupeKey: `RX_${state}:${out.recordId}` }).catch(() => undefined);
        applied = true;
      } else if (out === 'ALREADY') applied = true;
    }
    return applied ? 'APPLIED' : 'IGNORED';
  }

  /**
   * G-P0-02: the Clinic withdrew a consent (PatientConsentRevoked). Links in ANY status count: the MARKETPLACE_SHARING revocation has just switched them off.
   *  - RECORD_SHARE_<scope>: as RECORD_SHARE_REVOKED: the scope is marked revoked and the copies of that scope are purged, so no viewer token can show them.
   *  - MARKETPLACE_SHARING: relays stop at the link (IdentityLinkEventsService); here every open wallet viewer token that shows a record from that clinic is revoked.
   *    The patient's own copies stay in their vault (they are the patient's; nothing new arrives).
   */
  async onClinicConsentRevoked(patientId: string, purposeCode: string, clinics: string[]): Promise<Outcome> {
    if (!patientId || !clinics.length) return 'IGNORED';
    const links = await this.prisma.kiorlyPatientLink.findMany({ where: { kiorlyPatientId: patientId, clinicId: { in: clinics } } });
    if (!links.length) return 'UNMAPPED_PATIENT';
    if (purposeCode === 'MARKETPLACE_SHARING') {
      let revoked = 0;
      for (const sub of new Set(links.map((l) => l.sub))) {
        const fromClinic = new Set((await this.prisma.sharedRecord.findMany({ where: { sub, clinicId: { in: clinics } }, select: { id: true } })).map((r) => r.id));
        if (!fromClinic.size) continue;
        const open = await this.prisma.walletShare.findMany({ where: { ownerSub: sub, revokedAt: null, expiresAt: { gt: new Date() } } });
        const hit = open.filter((s) => (s.recordIds as string[]).some((id) => fromClinic.has(id))).map((s) => s.id);
        if (hit.length) revoked += (await this.prisma.walletShare.updateMany({ where: { id: { in: hit }, revokedAt: null }, data: { revokedAt: new Date() } })).count;
      }
      if (revoked) await this.prisma.auditLog.create({ data: { actor: 'kiorly', action: 'records.viewer_tokens_revoked', resource: 'WalletShare', resourceId: patientId, metadata: { reason: 'CLINIC_CONSENT_REVOKED', purposeCode, count: revoked } } });
      return revoked ? 'APPLIED' : 'IGNORED';
    }
    const scope = purposeCode.startsWith('RECORD_SHARE_') ? purposeCode.slice('RECORD_SHARE_'.length) : '';
    if (!(SHARE_SCOPES as readonly string[]).includes(scope)) return 'IGNORED';
    for (const sub of new Set(links.map((l) => l.sub))) {
      await this.prisma.recordShareConsent.upsert({ where: { sub_scope: { sub, scope } }, create: { sub, scope, granted: false }, update: { granted: false } });
      await this.deleteScopeCopies(sub, scope as ShareScope, 'REVOKED_IN_KIORLY');
    }
    return 'APPLIED';
  }

  private async onRevoked(d: any): Promise<Outcome> {
    const links = await this.subsFor(String(d.patientId ?? ''));
    if (!links.length) return 'UNMAPPED_PATIENT';
    const scope = d.scope as ShareScope;
    if (!(SHARE_SCOPES as readonly string[]).includes(scope)) return 'IGNORED';
    for (const l of links) {
      await this.prisma.recordShareConsent.upsert({ where: { sub_scope: { sub: l.sub, scope } }, create: { sub: l.sub, scope, granted: false }, update: { granted: false } });
      await this.deleteScopeCopies(l.sub, scope, 'REVOKED_IN_KIORLY');
    }
    return 'APPLIED';
  }

  /** LabResultReleased (KX-07): vault entry with the signed report's secure link only, never values (KLCRIT03). */
  async storeLabResult(i: { patientRef: string; reportId: string; orderId: string; labId: string; reportVersion: number; signedAt: string; secureLink: string; channels?: string[] }): Promise<Outcome> {
    let target: { sub: string; clinicId: string; kiorlyPatientId: string; dependantId: string | null } | null = null;
    const profile = await this.prisma.patientProfile.findUnique({ where: { sub: i.patientRef } });
    if (profile) target = { sub: profile.sub, clinicId: i.labId, kiorlyPatientId: '', dependantId: null };
    else { const l = (await this.subsFor(i.patientRef))[0]; if (l) target = l; }
    if (!target) return 'UNMAPPED_PATIENT';
    if (i.channels && !i.channels.includes('KIOREX_VAULT')) return 'IGNORED'; // released through other consented channels only
    if (!(await this.vaultWritable(target.sub))) return 'IGNORED';
    if (await this.patientRevokedLocally(target.sub, 'LAB_RESULTS')) return 'IGNORED';
    // a late or replayed release of a version the lab already revoked must not bring it back; only a NEWER version (a correction) does
    const was = await this.prisma.sharedRecord.findUnique({ where: { sub_kind_sourceRef: { sub: target.sub, kind: 'LAB_RESULT', sourceRef: i.reportId } } });
    if (was?.verifyStatus === 'WITHDRAWN' && (was.reportVersion ?? 0) >= i.reportVersion) return 'IGNORED';
    // out-of-order delivery: a delayed OLDER version must never overwrite a newer one the patient already has (Depth Master T10); an equal version is an idempotent replay and falls through
    if (was && (was.reportVersion ?? 0) > i.reportVersion) return 'IGNORED';
    const { rec, isNew } = await this.upsertRecord({ ...target, clinicId: i.labId }, 'LAB_RESULT', i.reportId, { title: 'Lab report', payload: { reportId: i.reportId, orderId: i.orderId, labId: i.labId, reportVersion: i.reportVersion, secureLink: i.secureLink }, signedAt: new Date(i.signedAt), verifyStatus: 'VERIFIED', reportVersion: i.reportVersion });
    if (rec.status !== 'ACTIVE') return 'IGNORED';
    await this.engagement.notify(target.sub, { kind: 'LAB_RESULT_RELEASED', dedupeKey: `LAB_RESULT_RELEASED:${rec.id}:${i.reportVersion}` });
    void isNew;
    return 'APPLIED';
  }

  // ───────────── follow-up reminders (KXM-RC-03) ─────────────

  async createFollowUp(i: { sub: string; recordId?: string; clinicId?: string; afterDays?: number; dueAt?: Date; source: 'DOCTOR' | 'PATIENT'; from?: Date }) {
    const due = i.dueAt ?? new Date((i.from ?? new Date()).getTime() + (i.afterDays ?? 0) * 86400_000);
    if (!(i.afterDays && i.afterDays >= 1 && i.afterDays <= 730) && !i.dueAt) throw badRequest('INVALID_INTERVAL', 'afterDays must be 1-730');
    if (i.recordId) await this.owned(i.sub, i.recordId);
    const f = await this.prisma.followUpReminder.create({ data: { id: newId('kx_fu'), sub: i.sub, recordId: i.recordId, clinicId: i.clinicId, dueAt: due, source: i.source } });
    // the engagement scheduler delivers it at dueAt (REMINDERS consent + quiet hours + opt-out apply); bookingId doubles as the cancel handle
    await this.engagement.notify(i.sub, { kind: 'FOLLOW_UP_DUE', bookingId: f.id, scheduledFor: due, dedupeKey: `FOLLOW_UP_DUE:${f.id}` });
    return this.presentFollowUp(f);
  }
  private presentFollowUp(f: { id: string; recordId: string | null; clinicId: string | null; dueAt: Date; source: string; status: string }) {
    return { id: f.id, recordId: f.recordId, clinicId: f.clinicId, dueAt: f.dueAt.toISOString(), source: f.source, status: f.status === 'CANCELLED' ? 'CANCELLED' : f.dueAt <= new Date() ? 'DUE' : 'SCHEDULED' };
  }
  async followUps(sub: string) {
    const rows = await this.prisma.followUpReminder.findMany({ where: { sub, status: { not: 'CANCELLED' } }, orderBy: { dueAt: 'asc' }, take: 100 });
    return rows.map((f) => this.presentFollowUp(f));
  }
  async cancelFollowUp(sub: string, id: string) {
    const r = await this.prisma.followUpReminder.updateMany({ where: { id, sub, status: { not: 'CANCELLED' } }, data: { status: 'CANCELLED' } });
    if (!r.count) throw notFound('FOLLOW_UP_NOT_FOUND', 'Follow-up not found');
    await this.engagement.cancelBookingMessages(id);
    return { ok: true };
  }
  private async cancelFollowUpsForRecord(recordId: string) {
    const rows = await this.prisma.followUpReminder.findMany({ where: { recordId, status: { not: 'CANCELLED' } } });
    for (const f of rows) { await this.prisma.followUpReminder.update({ where: { id: f.id }, data: { status: 'CANCELLED' } }); await this.engagement.cancelBookingMessages(f.id); }
  }
  async followUpForOwner(sub: string, recordId: string, afterDays: number) {
    const r = await this.owned(sub, recordId);
    return this.createFollowUp({ sub, recordId, clinicId: r.clinicId ?? undefined, afterDays, source: 'PATIENT' });
  }
}
