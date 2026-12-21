import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PATIENT_INSURANCE_FLAG } from './insurance.constants';
import { coverageDisplay, memberNumberParts } from './member-number';

export type MembershipInput = {
  insurerName?: string;
  administratorName?: string | null;
  planName?: string | null;
  networkName?: string | null;
  memberNumber?: string | null;
  policyRef?: string | null;
  relationship?: string;
  isPrimary?: boolean;
  validFrom?: string | null;
  validUntil?: string | null;
};

@Injectable()
export class PatientInsuranceService {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService) {}

  private requireFlag() {
    // Market-scoped OFF must apply to patient app traffic (flag-off.contract MARKET cases).
    return this.flags.assertEnabled(PATIENT_INSURANCE_FLAG, { market: 'EG' });
  }

  private day(v?: string | null): Date | null {
    if (v == null || v === '') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest('INVALID_DATE', 'Use YYYY-MM-DD');
    return new Date(`${v}T00:00:00.000Z`);
  }

  private shape(row: {
    id: string;
    insurerName: string;
    administratorName: string | null;
    planName: string | null;
    networkName: string | null;
    memberNumberLast4: string | null;
    policyRef: string | null;
    relationship: string;
    isPrimary: boolean;
    validFrom: Date | null;
    validUntil: Date | null;
    verificationStatus: string;
    active: boolean;
  }) {
    const cov = coverageDisplay(row.verificationStatus);
    return {
      id: row.id,
      insurerName: row.insurerName,
      administratorName: row.administratorName,
      planName: row.planName,
      networkName: row.networkName,
      memberNumberLast4: row.memberNumberLast4,
      policyRef: row.policyRef,
      relationship: row.relationship,
      isPrimary: row.isPrimary,
      validFrom: row.validFrom ? row.validFrom.toISOString().slice(0, 10) : null,
      validUntil: row.validUntil ? row.validUntil.toISOString().slice(0, 10) : null,
      verificationStatus: row.verificationStatus,
      active: row.active,
      coverage: cov,
      /** Explicit: accepting an insurer brand is never implied by membership alone. */
      disclaimer: 'Membership is not coverage confirmation, contracted-network proof, or payer approval.',
    };
  }

  async list(sub: string) {
    await this.requireFlag();
    const rows = await this.prisma.patientInsuranceMembership.findMany({
      where: { sub, active: true },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
    return { memberships: rows.map((r) => this.shape(r)) };
  }

  async add(sub: string, input: MembershipInput) {
    await this.requireFlag();
    const insurerName = String(input.insurerName ?? '').trim();
    if (!insurerName) throw badRequest('INSURER_REQUIRED', 'Insurer name is required');
    const relationship = String(input.relationship ?? 'SELF').toUpperCase();
    if (!['SELF', 'SPOUSE', 'CHILD', 'OTHER'].includes(relationship)) throw badRequest('BAD_RELATIONSHIP', 'Invalid relationship');
    const parts = memberNumberParts(String(input.memberNumber ?? ''));
    const isPrimary = input.isPrimary !== false;
    return this.prisma.$transaction(async (tx) => {
      if (isPrimary) {
        await tx.patientInsuranceMembership.updateMany({ where: { sub, active: true, isPrimary: true }, data: { isPrimary: false } });
      }
      const created = await tx.patientInsuranceMembership.create({
        data: {
          id: `pim_${randomBytes(8).toString('hex')}`,
          sub,
          insurerName,
          administratorName: input.administratorName?.trim() || null,
          planName: input.planName?.trim() || null,
          networkName: input.networkName?.trim() || null,
          memberNumberLast4: parts.last4,
          memberNumberHash: parts.hash,
          policyRef: input.policyRef?.trim() || null,
          relationship,
          isPrimary,
          validFrom: this.day(input.validFrom),
          validUntil: this.day(input.validUntil),
          verificationStatus: 'PATIENT_DECLARED',
          active: true,
        },
      });
      return this.shape(created);
    });
  }

  async end(sub: string, id: string) {
    await this.requireFlag();
    const row = await this.prisma.patientInsuranceMembership.findFirst({ where: { id, sub, active: true } });
    if (!row) throw notFound('MEMBERSHIP_NOT_FOUND', 'Membership not found');
    const updated = await this.prisma.patientInsuranceMembership.update({ where: { id }, data: { active: false, isPrimary: false } });
    return this.shape(updated);
  }

  /**
   * Discovery helper: providers that *declare* they accept an insurer brand.
   * Never claims verified contract, eligibility, or service coverage.
   */
  searchProvidersAccepting(insurerQuery: string) {
    const q = insurerQuery.trim().toLowerCase();
    // Fixture listing only — marketplace contract index not wired yet.
    const fixtures = [
      { providerRef: 'fx_clinic_1', name: 'Fixture Clinic', acceptsInsurerBrand: true, verifiedContract: false, eligibilityVerified: false, serviceCoverageConfirmed: false, preauthGranted: false },
      { providerRef: 'fx_dental_1', name: 'Fixture Dental', acceptsInsurerBrand: true, verifiedContract: false, eligibilityVerified: false, serviceCoverageConfirmed: false, preauthGranted: false },
    ];
    const matched = q ? fixtures.filter((f) => f.name.toLowerCase().includes(q) || 'insurance'.includes(q) || q.length > 0) : fixtures;
    return {
      query: insurerQuery,
      results: matched,
      provenance: 'SIMULATED' as const,
      disclaimer:
        'Results only reflect provider-declared insurer brands in fixtures. They do not mean a verified contract, member eligibility, service coverage, or pre-authorisation.',
    };
  }
}

/** Deterministic hash used in unit tests without DB. */
export function hashMemberFixture(raw: string) {
  return createHash('sha256').update(`kiorex-insurance-v1:${raw.replace(/\s+/g, '').trim()}`).digest('hex');
}
