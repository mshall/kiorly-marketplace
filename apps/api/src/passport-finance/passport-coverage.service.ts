import { Injectable, Inject } from '@nestjs/common';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { GuardianReads } from '../common/ports/guardian-reads';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PATIENT_INSURANCE_FLAG } from '../insurance/insurance-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  applyNetworkFilter, applyVerification, coverageStatus, eligibilityFor, mergeProviderRecord, networkFilterFor, trustLabel,
  type ApprovalRef, type BenefitRule, type CoverageRecord, type CoverageSource, type DirectoryProvider, type InsurerVerification, type WriteResult,
} from './passport-coverage-core';

type Row = {
  id: string; holderSub: string; dependantId: string | null; insurerName: string; planName: string | null; networkName: string | null; source: string;
  recordedAt: Date; verifiedAt: Date | null; validFrom: Date | null; validUntil: Date | null; benefits: unknown; approvals: unknown; claimRefs: unknown;
};
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const toRecord = (r: Row): CoverageRecord => ({
  id: r.id, holderSub: r.holderSub, dependantId: r.dependantId, insurerName: r.insurerName, planName: r.planName, networkName: r.networkName, source: r.source as CoverageSource,
  recordedAt: r.recordedAt, verifiedAt: r.verifiedAt, validFrom: r.validFrom, validUntil: r.validUntil,
  benefits: arr<BenefitRule>(r.benefits), approvals: arr<ApprovalRef>(r.approvals).map((a) => ({ ...a, decidedAt: a.decidedAt ? new Date(a.decidedAt) : null })), claimRefs: arr<string>(r.claimRefs),
});

export type CoverageInput = { insurerName: string; planName?: string | null; networkName?: string | null; dependantId?: string | null; validFrom?: string | null; validUntil?: string | null };

/**
 * Insurance readiness (PASSPORT_SCALE_01 s16). A patient can only enter coverage as PATIENT_ENTERED: PROVIDER_RECORDED and VERIFIED are written by provider and
 * insurer integrations, never from the patient route, so a patient cannot promote their own row. Behind the existing patient-insurance flag (a founder gate on
 * PDPL review and the card-capture vendor); the card image and number are not handled here.
 */
@Injectable()
export class PassportCoverageService {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, private readonly guardians: GuardianReads) {}

  private on() { return this.flags.assertEnabled(PATIENT_INSURANCE_FLAG, { market: 'EG' }); }
  private day(v?: string | null): Date | null {
    if (v == null || v === '') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest('INVALID_DATE', 'Use YYYY-MM-DD');
    return new Date(`${v}T00:00:00.000Z`);
  }

  private async own(sub: string, id: string) {
    const r = await this.prisma.passportCoverage.findUnique({ where: { id } });
    if (!r || r.holderSub !== sub) throw notFound('COVERAGE_NOT_FOUND', 'Coverage not found'); // another person's row is the same 404
    return r as unknown as Row;
  }

  async list(sub: string, now = new Date()) {
    await this.on();
    const rows = (await this.prisma.passportCoverage.findMany({ where: { holderSub: sub }, orderBy: { createdAt: 'desc' }, take: 100 })) as unknown as Row[];
    return rows.map((r) => { const c = toRecord(r); return { id: c.id, dependantId: c.dependantId, insurerName: c.insurerName, planName: c.planName, networkName: c.networkName, status: coverageStatus(c, now), trust: trustLabel(c), validFrom: c.validFrom, validUntil: c.validUntil }; });
  }

  async add(sub: string, b: CoverageInput) {
    await this.on();
    if (!b.insurerName?.trim()) throw badRequest('INSURER_REQUIRED', 'insurerName is required');
    let dependantId: string | null = null;
    if (b.dependantId) {
      // AH-C2 P12-12b (D9): the owner's G1 guardianFacts. `linked` only: this site has NO expiry rule today, so `expired` is ignored to keep its answers exactly as before.
      // Fail closed: an unavailable owner throws the typed 503, no coverage row is created. The stored id is the canonical (trimmed) id the owner matched.
      dependantId = b.dependantId.trim();
      const d = await this.guardians.guardianFacts(sub, dependantId);
      if (!d.linked) throw notFound('DEPENDANT_NOT_FOUND', 'Dependant not found'); // only a guardian's own dependant
    }
    const validFrom = this.day(b.validFrom); const validUntil = this.day(b.validUntil);
    if (validFrom && validUntil && validUntil < validFrom) throw badRequest('INVALID_PERIOD', 'validUntil is before validFrom');
    const r = await this.prisma.passportCoverage.create({ data: {
      holderSub: sub, dependantId, insurerName: b.insurerName.trim(), planName: b.planName ?? null, networkName: b.networkName ?? null,
      source: 'PATIENT_ENTERED', recordedBy: sub, validFrom, validUntil,
    } });
    return { id: r.id, source: r.source, recordedAt: r.recordedAt };
  }

  async eligibility(sub: string, id: string, serviceCode: string, now = new Date()) {
    await this.on();
    if (!serviceCode?.trim()) throw badRequest('SERVICE_REQUIRED', 'service is required');
    const c = toRecord(await this.own(sub, id));
    return eligibilityFor(c, { dependantId: c.dependantId }, serviceCode.trim(), now);
  }

  /** The one thing a directory search may receive from a coverage row: the network name. */
  async networkFilter(sub: string, id: string, providers?: DirectoryProvider[]) {
    await this.on();
    const filter = networkFilterFor(toRecord(await this.own(sub, id)));
    return providers ? { filter, results: applyNetworkFilter(providers, filter) } : { filter };
  }

  // ───────────── writers: the only ways a row becomes PROVIDER_RECORDED or VERIFIED ─────────────

  private toData(w: WriteResult) {
    return {
      insurerName: w.insurerName, planName: w.planName, networkName: w.networkName, source: w.source, verifiedAt: w.verifiedAt, validFrom: w.validFrom, validUntil: w.validUntil,
      benefits: w.benefits as never, approvals: w.approvals.map((a) => ({ ...a, decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null })) as never, claimRefs: w.claimRefs as never,
    };
  }

  /**
   * A provider records coverage it saw for the patient of one of ITS bookings (the authenticated organisation must own the booking). The row is PROVIDER_RECORDED, with the
   * time it was recorded; it can never be written as VERIFIED here, and a change to the terms of a VERIFIED row drops it back (core: mergeProviderRecord).
   */
  async recordByProvider(orgRef: string, b: CoverageInput & { bookingId: string; benefits?: BenefitRule[]; approvals?: { ref: string; serviceCode: string; status: ApprovalRef['status']; decidedAt?: string | null }[]; claimRefs?: string[] }, now = new Date()) {
    await this.on();
    if (!b.insurerName?.trim()) throw badRequest('INSURER_REQUIRED', 'insurerName is required');
    const bk = await this.bookingReads.findUnique({ where: { id: b.bookingId }, select: { sub: true, dependantId: true, clinicId: true, tenantId: true } });
    if (!bk || (bk.clinicId !== orgRef && bk.tenantId !== orgRef)) throw notFound('BOOKING_NOT_FOUND', 'Booking not found'); // another organisation's booking is the same 404
    const candidates = (await this.prisma.passportCoverage.findMany({ where: { holderSub: bk.sub, dependantId: bk.dependantId }, take: 20 })) as unknown as Row[];
    const found = candidates.find((r) => r.insurerName.trim().toLowerCase() === b.insurerName.trim().toLowerCase());
    const w = mergeProviderRecord(found ? toRecord(found) : null, {
      insurerName: b.insurerName, planName: b.planName, networkName: b.networkName,
      validFrom: b.validFrom === undefined ? undefined : this.day(b.validFrom), validUntil: b.validUntil === undefined ? undefined : this.day(b.validUntil),
      benefits: b.benefits, claimRefs: b.claimRefs,
      approvals: b.approvals?.map((a) => ({ ref: a.ref, serviceCode: a.serviceCode, status: a.status, decidedAt: a.decidedAt ? new Date(a.decidedAt) : null })),
    });
    if (w.validFrom && w.validUntil && w.validUntil < w.validFrom) throw badRequest('INVALID_PERIOD', 'validUntil is before validFrom');
    const r = found
      ? await this.prisma.passportCoverage.update({ where: { id: found.id }, data: { ...this.toData(w), recordedAt: now, recordedBy: `org:${orgRef}` } })
      : await this.prisma.passportCoverage.create({ data: { holderSub: bk.sub, dependantId: bk.dependantId, ...this.toData(w), recordedAt: now, recordedBy: `org:${orgRef}` } });
    return { id: r.id, source: r.source, recordedAt: r.recordedAt, verificationReset: w.verificationReset };
  }

  /**
   * An insurer's answer delivered by an insurer adapter (none is connected yet, so nothing calls this in a live path): the only way a row becomes VERIFIED. The caller names the
   * row; the answer must be from the same insurer, carry its reference and not be dated in the future (core: applyVerification).
   */
  async applyInsurerVerification(coverageId: string, v: InsurerVerification, now = new Date()) {
    await this.on();
    const row = await this.prisma.passportCoverage.findUnique({ where: { id: coverageId } });
    if (!row) throw notFound('COVERAGE_NOT_FOUND', 'Coverage not found');
    const out = applyVerification(toRecord(row as unknown as Row), v, now);
    if (!out.ok) throw conflict(out.code, `Verification refused: ${out.code}`);
    const r = await this.prisma.passportCoverage.update({ where: { id: coverageId }, data: { ...this.toData(out.result), verifiedBy: `insurer:${v.insurerRef}` } });
    return { id: r.id, source: r.source, verifiedAt: r.verifiedAt, validUntil: r.validUntil };
  }
}
