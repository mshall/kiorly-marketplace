import { Injectable, Inject, Optional } from '@nestjs/common';
import { PatientProfileReads } from '../common/patient-profile-reads';
import { CONSENT_READ_PORT, readConsentAllowed, type ConsentReadPortLike } from '../common/ports/consent-reads';
import { BOOKING_INTENT_READS, type BookingIntentReads, PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads, PROVIDER_OWNED_READS, type ProviderOwnedReads, PROVIDER_OWNED_ACCESS, type ProviderOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { OWNER_ACCESS_FLOW, runOwnerAccessTx, type OwnerAccessFlow } from '@kiorly/platform/service-ports/service-ports-public';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson as sharedCanonicalJson } from '@kiorly/platform/canonical-json/canonical-json-public';
import { cfg } from '@kiorly/platform/common/config';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

export const FLAG_ORDERS = 'kiorly.lab_orders';
export const FLAG_INTAKE = 'kiorly.lab_order_intake';
const ACTIVE_BOOKING = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'];
const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);

export interface IssueTest { code: string; loincNum?: string; nameEn: string; nameAr?: string; specimenType?: string; fasting?: boolean }
export interface IssueBody { labOrderId?: string; tests: IssueTest[]; priority?: string; collectionType?: string; clinicalInfo?: string; validDays?: number; prescriber?: Record<string, unknown> }

/** Canonical JSON (sorted keys): the digest must not depend on key order. The shared `canonicalJson` (one copy, @kiorly/platform 0.34.0); non-finite numbers stay `null` as before. */
export const canonicalJson = (v: unknown): string => sharedCanonicalJson(v, { nonFinite: 'null' });
export function orderDigest(s: { labOrderId: string; version: number; patientRef: string; clinicId: string; issuedAt: string; priority: string; collectionType: string; tests: IssueTest[]; prescriberId?: string }): string {
  return createHash('sha256').update(canonicalJson(s)).digest('hex');
}
export { consentTokenFor } from '@kiorly/platform/common/lab-order-token';

/** Short-lived code the patient shows an external doctor. It carries the patient reference signed with the platform secret; the doctor never learns a Kiorly account id. */
export function claimCodeFor(sub: string, ttlMs = 24 * 3_600_000, now = Date.now()): string {
  const body = `${Buffer.from(sub).toString('base64url')}.${Math.floor((now + ttlMs) / 1000)}`;
  return `kxlc1.${body}.${createHmac('sha256', cfg().recordShareSecret).update(`claim|${body}`).digest('base64url').slice(0, 24)}`;
}
export function subFromClaimCode(code: string, now = Date.now()): string | null {
  const m = /^kxlc1\.([A-Za-z0-9_-]+)\.(\d{9,12})\.([A-Za-z0-9_-]{24})$/.exec(code ?? '');
  if (!m) return null;
  const want = createHmac('sha256', cfg().recordShareSecret).update(`claim|${m[1]}.${m[2]}`).digest('base64url').slice(0, 24);
  const a = Buffer.from(want); const b = Buffer.from(m[3]);
  if (a.length !== b.length || !timingSafeEqual(a, b) || Number(m[2]) * 1000 < now) return null;
  return Buffer.from(m[1], 'base64url').toString();
}

/**
 * Electronic laboratory orders on Kiorly (L-04, L-26..L-30, ADR-079). Issuers: a doctor in Kiorly telemedicine (through the Clinic, product-key HMAC) and an external
 * doctor (partner HMAC intake). Both pass the same fail-closed gate: a prescriber whose licence is VERIFIED, a LIVE provider (telemedicine), a real patient, nothing chargeable
 * started automatically. The order is an immutable hashed snapshot per version; the patient chooses the lab and books exactly the ordered tests. FHIR R4 ServiceRequest is a
 * documented mapping only (Docs/DIAGNOSTICS_AND_WALLET.md), not conformance tested.
 */
@Injectable()
export class LabOrdersService {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly engagement: EngagementService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, @Inject(PROVIDER_OWNED_ACCESS) private readonly providerAccess: ProviderOwnedAccess, private readonly profiles: PatientProfileReads, @Optional() @Inject(OWNER_ACCESS_FLOW) private readonly ownerFlow?: OwnerAccessFlow, @Optional() @Inject(CONSENT_READ_PORT) private readonly consentPort?: ConsentReadPortLike) {}

  private async market(sub: string) { return (await this.profiles.marketOf(sub)) ?? 'EG'; }

  /** The practitioner gate. Fail closed: anything missing, unverified or unreadable is a refusal. */
  private gate(p: Record<string, unknown> | undefined): { id: string; name?: string; nameAr?: string; licenceNo: string; licenceVerified: true; profession?: string; specialty?: string; facility?: Record<string, unknown> } {
    const id = str(p?.id, 80); const licence = str(p?.licenceNo, 80);
    if (!p || !id || !licence || p.licenceVerified !== true) throw forbidden('PRESCRIBER_NOT_VERIFIED', 'A lab order needs a prescriber with a verified licence');
    const prof = str(p.profession, 40)?.toUpperCase();
    if (prof && !['PHYSICIAN', 'DENTIST'].includes(prof)) throw forbidden('PRESCRIBER_NOT_AUTHORISED', 'Only a physician or dentist can order laboratory tests');
    return { id, name: str(p.name, 200), nameAr: str(p.nameAr, 200), licenceNo: licence, licenceVerified: true, profession: prof, specialty: str(p.specialty, 80), facility: p.facility && typeof p.facility === 'object' ? (p.facility as Record<string, unknown>) : undefined };
  }
  private tests(raw: unknown): IssueTest[] {
    if (!Array.isArray(raw) || !raw.length || raw.length > 30) throw badRequest('INVALID_TESTS', '1-30 tests');
    const out = raw.map((t: any) => ({ code: str(t?.code, 60), loincNum: str(t?.loincNum, 20), nameEn: str(t?.nameEn, 200), nameAr: str(t?.nameAr, 200), specimenType: str(t?.specimenType, 60), fasting: typeof t?.fasting === 'boolean' ? t.fasting : undefined }));
    if (out.some((t) => !t.code || !t.nameEn)) throw badRequest('INVALID_TESTS', 'every test needs a code and an English name');
    if (new Set(out.map((t) => t.code)).size !== out.length) throw badRequest('INVALID_TESTS', 'duplicate test codes');
    return out as IssueTest[];
  }

  private async create(a: { sub: string; dependantId?: string | null; issuerKind: 'KIORLY_TELEMEDICINE' | 'EXTERNAL_DOCTOR'; clinicId: string; bookingId?: string; providerId?: string; externalSource?: string; body: IssueBody }) {
    const prescriber = this.gate(a.body.prescriber);
    const tests = this.tests(a.body.tests);
    const labOrderId = a.body.labOrderId ? (/^[A-Za-z0-9:_-]{6,80}$/.test(a.body.labOrderId) ? a.body.labOrderId : (() => { throw badRequest('INVALID_ORDER_ID', 'labOrderId'); })()) : newId('kx_lord');
    const priority = ['ROUTINE', 'URGENT', 'STAT'].includes(a.body.priority ?? '') ? a.body.priority! : 'ROUTINE';
    const collectionType = ['LAB_VISIT', 'HOME', 'EITHER'].includes(a.body.collectionType ?? '') ? a.body.collectionType! : 'EITHER';
    const days = Math.min(Math.max(Math.floor(a.body.validDays ?? 30), 1), 90);
    const prev = await this.providerAccess.labOrder().findFirst({ where: { labOrderId }, orderBy: { version: 'desc' } });
    if (prev && prev.sub !== a.sub) throw conflict('LAB_ORDER_ID_TAKEN', 'This order id belongs to another patient');
    if (prev && prev.issuerKind !== a.issuerKind) throw conflict('LAB_ORDER_ID_TAKEN', 'This order id belongs to another issuer');
    const version = (prev?.version ?? 0) + 1; const issuedAt = new Date();
    const digest = orderDigest({ labOrderId, version, patientRef: a.sub, clinicId: a.clinicId, issuedAt: issuedAt.toISOString(), priority, collectionType, tests, prescriberId: prescriber.id });
    // an identical re-send of the latest version (same tests) is idempotent: no new version, no second notification
    if (prev && prev.status === 'ISSUED' && canonicalJson(prev.tests) === canonicalJson(tests) && prev.priority === priority && prev.collectionType === collectionType) return { order: prev, created: false };
    if (prev && prev.labBookingId) {
      const b = await this.providerOwned.labBooking.findUnique({ where: { id: prev.labBookingId }, select: { status: true } });
      if (b && !['REJECTED', 'CANCELLED'].includes(b.status)) throw conflict('LAB_ORDER_IN_PROGRESS', 'The patient already booked this order: cancel it before amending');
    }
    const row = await runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      const id = newId('kx_lo');
      if (prev && ['ISSUED'].includes(prev.status)) await this.providerAccess.labOrder(tx).update({ where: { id: prev.id }, data: { status: 'SUPERSEDED', supersededBy: `${labOrderId}:v${version}` } });
      return this.providerAccess.labOrder(tx).create({ data: { id, labOrderId, version, sub: a.sub, dependantId: a.dependantId ?? null, issuerKind: a.issuerKind, clinicId: a.clinicId, bookingId: a.bookingId, providerId: a.providerId, priority, collectionType, tests: tests as never, clinicalInfoEnc: a.body.clinicalInfo ? encryptField(a.body.clinicalInfo.slice(0, 2000)) : null, prescriber: prescriber as never, digestSha256: digest, trustLevel: 'PLATFORM_ATTESTED', status: 'ISSUED', validUntil: new Date(issuedAt.getTime() + days * 86_400_000), issuedAt, externalSource: a.externalSource } });
    });
    await this.prisma.auditLog.create({ data: { actor: a.issuerKind === 'EXTERNAL_DOCTOR' ? `partner:${a.externalSource}` : `clinic:${a.clinicId}`, action: 'lab_order.issued', resource: 'LabOrder', resourceId: row.id, metadata: { version, tests: tests.length, issuerKind: a.issuerKind } } });
    await this.engagement.notify(a.sub, { kind: 'LAB_ORDER_ISSUED', dedupeKey: `LAB_ORDER_ISSUED:${row.labOrderId}:${version}` });
    return { order: row, created: true };
  }

  /** Kiorly Clinic (product-key HMAC) for a Kiorly telemedicine booking. */
  async issueFromTelemedicine(bookingId: string, body: IssueBody) {
    const b = await this.bookingReads.findUnique({ where: { id: bookingId } });
    if (!b) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    await this.flags.assertEnabled(FLAG_ORDERS, { market: await this.market(b.sub) });
    if (!b.telehealth) throw unprocessable('NOT_A_TELEMEDICINE_BOOKING', 'Lab orders from Kiorly come from video visits');
    if (!ACTIVE_BOOKING.includes(b.status)) throw conflict('BOOKING_NOT_ACTIVE', `Booking is ${b.status}`);
    const prov = await this.providerReads.findUnique({ where: { id: b.providerId }, select: { id: true, status: true } });
    if (!prov || prov.status !== 'LIVE') throw forbidden('PROVIDER_NOT_VERIFIED', 'The doctor is not a live verified provider');
    if (body.prescriber && str(body.prescriber.id, 80) && ![b.providerId, b.clinicianId].includes(String(body.prescriber.id))) throw forbidden('PRESCRIBER_MISMATCH', 'The prescriber is not the doctor of this booking');
    const r = await this.create({ sub: b.sub, dependantId: b.dependantId, issuerKind: 'KIORLY_TELEMEDICINE', clinicId: b.clinicId, bookingId: b.id, providerId: b.providerId, body });
    return this.present(r.order, { created: r.created });
  }

  /** External doctor intake (partner HMAC). The patient is addressed by a Kiorly patient reference the doctor was given by the patient (claim code), never by guesswork. */
  async intakeExternal(partnerKey: string, body: IssueBody & { patientRef?: string; facilityId?: string }) {
    const sub = subFromClaimCode(str(body.patientRef, 200) ?? '');
    if (!sub) throw badRequest('PATIENT_CODE_INVALID', 'patientRef must be the lab-order code the patient shows in the Kiorly app (it expires after 24 hours)');
    await this.flags.assertEnabled(FLAG_INTAKE, { market: await this.market(sub) });
    if (!(await this.profiles.exists(sub))) throw notFound('PATIENT_NOT_FOUND', 'Patient not found');
    const consent = await readConsentAllowed(this.consentPort, { sub, purpose: 'MARKETPLACE_PROCESSING' });
    if (!consent.allowed) throw forbidden('PATIENT_CONSENT_REQUIRED', 'The patient has not consented to marketplace processing');
    const r = await this.create({ sub, issuerKind: 'EXTERNAL_DOCTOR', clinicId: str(body.facilityId, 80) ?? `ext:${partnerKey}`, externalSource: partnerKey, body });
    return this.present(r.order, { created: r.created });
  }

  async cancelByIssuer(issuer: { kind: 'CLINIC' | 'PARTNER'; key: string }, labOrderId: string, reasonCode?: string) {
    const cur = await this.providerAccess.labOrder().findFirst({ where: { labOrderId }, orderBy: { version: 'desc' } });
    if (!cur || (issuer.kind === 'PARTNER' ? cur.externalSource !== issuer.key : cur.issuerKind !== 'KIORLY_TELEMEDICINE')) throw notFound('LAB_ORDER_NOT_FOUND', 'Lab order not found');
    if (cur.status === 'CANCELLED') return this.present(cur);
    if (cur.status === 'FULFILLED') throw conflict('LAB_ORDER_FULFILLED', 'Results were already released for this order');
    const code = ['ISSUED_IN_ERROR', 'CLINICAL_CHANGE', 'PATIENT_REQUEST', 'DUPLICATE', 'OTHER'].includes(reasonCode ?? '') ? reasonCode! : 'OTHER';
    const row = await this.providerAccess.labOrder().update({ where: { id: cur.id }, data: { status: 'CANCELLED', cancelReason: code } });
    await this.prisma.auditLog.create({ data: { actor: issuer.kind === 'PARTNER' ? `partner:${issuer.key}` : 'clinic', action: 'lab_order.cancelled', resource: 'LabOrder', resourceId: row.id, metadata: { code } } });
    return this.present(row);
  }

  // ───────────── patient side ─────────────

  present(o: { id: string; labOrderId: string; version: number; issuerKind: string; priority: string; collectionType: string; tests: unknown; status: string; validUntil: Date | null; issuedAt: Date; labBookingId: string | null; providerId: string | null; digestSha256: string; prescriber: unknown; trustLevel: string; bookingId?: string | null; dependantId?: string | null }, extra: Record<string, unknown> = {}) {
    const expired = o.status === 'ISSUED' && !!o.validUntil && o.validUntil <= new Date();
    const p = (o.prescriber ?? {}) as Record<string, unknown>;
    return {
      id: o.id, labOrderId: o.labOrderId, version: o.version, issuerKind: o.issuerKind, status: expired ? 'EXPIRED' : o.status, priority: o.priority, collectionType: o.collectionType, tests: o.tests, validUntil: o.validUntil?.toISOString() ?? null, issuedAt: o.issuedAt.toISOString(),
      digestSha256: o.digestSha256, trustLevel: o.trustLevel, prescriber: { name: p.name, nameAr: p.nameAr, specialty: p.specialty, licenceVerified: p.licenceVerified === true }, bookingId: o.labBookingId, dependantId: o.dependantId ?? null,
      followUp: o.providerId ? { providerId: o.providerId, path: `/doctors/${o.providerId}` } : null, ...extra,
    };
  }
  /** The patient generates this in the app and shows it to the external doctor. */
  claimCode(sub: string) { return { code: claimCodeFor(sub), expiresInHours: 24 }; }
  async list(sub: string) { return (await this.providerAccess.labOrder().findMany({ where: { sub, status: { not: 'SUPERSEDED' } }, orderBy: { issuedAt: 'desc' }, take: 50 })).map((o) => this.present(o)); }
  async get(sub: string, id: string) {
    const o = await this.providerAccess.labOrder().findUnique({ where: { id } });
    if (!o || o.sub !== sub) throw notFound('LAB_ORDER_NOT_FOUND', 'Lab order not found');
    return { ...this.present(o), clinicalInfo: o.clinicalInfoEnc ? decryptField(o.clinicalInfoEnc) : null };
  }
}
