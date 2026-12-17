import { Injectable } from '@nestjs/common';
import { badRequest, notFound } from '../common/errors';
import { FlagsService } from '../control-plane/control-plane-public';
import { PATIENT_INSURANCE_FLAG } from '../insurance/insurance-public';
import { PrismaService } from '../prisma/prisma.service';
import {
  applyNetworkFilter, coverageStatus, eligibilityFor, networkFilterFor, trustLabel,
  type ApprovalRef, type BenefitRule, type CoverageRecord, type CoverageSource, type DirectoryProvider,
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
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService) {}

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
    if (b.dependantId) {
      const d = await this.prisma.dependant.findFirst({ where: { id: b.dependantId, guardianSub: sub, deletedAt: null }, select: { id: true } });
      if (!d) throw notFound('DEPENDANT_NOT_FOUND', 'Dependant not found'); // only a guardian's own dependant
    }
    const validFrom = this.day(b.validFrom); const validUntil = this.day(b.validUntil);
    if (validFrom && validUntil && validUntil < validFrom) throw badRequest('INVALID_PERIOD', 'validUntil is before validFrom');
    const r = await this.prisma.passportCoverage.create({ data: {
      holderSub: sub, dependantId: b.dependantId ?? null, insurerName: b.insurerName.trim(), planName: b.planName ?? null, networkName: b.networkName ?? null,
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
}
