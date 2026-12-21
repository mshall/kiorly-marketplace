import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@kiorly/prisma-client';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AgencyService } from './agency.service';
import { componentProblems, packagePrice, publicComponent, type PackageComponent } from './medical-travel.rules';
import { RouteService, type Pair } from './route.service';

type J = Prisma.InputJsonValue;
type Row = Prisma.TravelPackageGetPayload<object>;
export interface PackageInput {
  procedureId: string; market?: string; titleEn: string; titleAr: string; currency: string; options?: Pair[]; components?: PackageComponent[]; discountMinor?: number;
  priceValidTo?: string; cancellationTerms?: string; refundTerms?: string; accommodationCategory?: string; transportCategory?: string;
}
export const MARKETPLACE_MODES = new Set(['MARKETPLACE', 'WHITE_LABEL', 'ENTERPRISE']);

/** Agency package builder, publication review and patient comparison. Drafts may be incomplete; nothing invalid is published or shown. */
@Injectable()
export class PackageService {
  constructor(private readonly prisma: PrismaService, private readonly agencies: AgencyService, private readonly route: RouteService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  private data(input: Partial<PackageInput>) {
    return {
      ...(input.procedureId ? { procedureId: input.procedureId } : {}), ...(input.market ? { market: input.market } : {}),
      ...(input.titleEn !== undefined ? { titleEn: input.titleEn } : {}), ...(input.titleAr !== undefined ? { titleAr: input.titleAr } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
      ...(input.options ? { optionsJson: input.options.map((o) => ({ practitionerId: o.practitionerId, facilityId: o.facilityId })) as unknown as J } : {}),
      ...(input.components ? { componentsJson: input.components as unknown as J } : {}),
      ...(input.discountMinor !== undefined ? { discountMinor: input.discountMinor } : {}),
      ...(input.priceValidTo ? { priceValidTo: new Date(input.priceValidTo) } : {}),
      ...(input.cancellationTerms !== undefined ? { cancellationTerms: input.cancellationTerms } : {}), ...(input.refundTerms !== undefined ? { refundTerms: input.refundTerms } : {}),
      ...(input.accommodationCategory !== undefined ? { accommodationCategory: input.accommodationCategory } : {}), ...(input.transportCategory !== undefined ? { transportCategory: input.transportCategory } : {}),
    };
  }

  private async own(agencyId: string, id: string) {
    const row = await this.prisma.travelPackage.findFirst({ where: { id, agencyId } });
    if (!row) throw notFound('PACKAGE_NOT_FOUND', 'Package not found');
    return row;
  }

  async create(u: AuthUser, agencyId: string, input: PackageInput) {
    const components = input.components ?? [];
    return this.prisma.travelPackage.create({
      data: { ...this.data(input), procedureId: input.procedureId, titleEn: input.titleEn, titleAr: input.titleAr, currency: input.currency, packageRef: `pkg_${randomUUID()}`, agencyId, priceMinor: packagePrice(components, input.discountMinor ?? 0), createdBy: u.sub },
    });
  }

  async update(agencyId: string, id: string, input: Partial<PackageInput>) {
    const row = await this.own(agencyId, id);
    if (row.status !== 'DRAFT') throw conflict('PACKAGE_NOT_DRAFT', 'Only a draft is edited; create a new version');
    const components = input.components ?? (row.componentsJson as unknown as PackageComponent[]);
    return this.prisma.travelPackage.update({ where: { id }, data: { ...this.data(input), priceMinor: packagePrice(components, input.discountMinor ?? row.discountMinor) } });
  }

  /** A published version never changes: an edit starts the next version as a draft. */
  async newVersion(u: AuthUser, agencyId: string, id: string) {
    const row = await this.own(agencyId, id);
    const latest = await this.prisma.travelPackage.findFirstOrThrow({ where: { packageRef: row.packageRef }, orderBy: { version: 'desc' } });
    if (latest.status === 'DRAFT') return latest;
    const { id: _id, createdAt: _c, updatedAt: _u, publishedAt: _p, publishedBy: _b, submittedBy: _s, reviewNote: _n, ...copy } = latest;
    return this.prisma.travelPackage.create({ data: { ...copy, optionsJson: copy.optionsJson as J, componentsJson: copy.componentsJson as J, version: latest.version + 1, status: 'DRAFT', createdBy: u.sub } });
  }

  list(agencyId: string) {
    return this.prisma.travelPackage.findMany({ where: { agencyId }, orderBy: [{ updatedAt: 'desc' }], take: 200 });
  }

  /** Every reason this package may not be published now. */
  async problems(row: Row): Promise<string[]> {
    const out: string[] = [];
    const agency = await this.agencies.get(row.agencyId);
    if (agency.status !== 'APPROVED' || !agency.licenceValidTo || agency.licenceValidTo <= new Date()) out.push('AGENCY_NOT_APPROVED');
    if (!MARKETPLACE_MODES.has(agency.operatingMode)) out.push('AGENCY_NOT_MARKETPLACE_CONNECTED');
    const procedure = await this.prisma.surgicalProcedure.findUnique({ where: { procedureId: row.procedureId } });
    if (!procedure || procedure.publicationStatus !== 'PUBLISHED' || !procedure.marketsEnabled.includes(row.market)) out.push('PROCEDURE_NOT_PUBLISHED');
    const components = row.componentsJson as unknown as PackageComponent[];
    out.push(...componentProblems(components, row.agencyId));
    if (!row.priceValidTo || row.priceValidTo <= new Date()) out.push('PRICE_VALIDITY_REQUIRED');
    if (!row.cancellationTerms.trim()) out.push('CANCELLATION_TERMS_REQUIRED');
    if (!row.refundTerms.trim()) out.push('REFUND_TERMS_REQUIRED');
    if (row.priceMinor <= 0) out.push('PRICE_REQUIRED');
    const options = row.optionsJson as unknown as Pair[];
    if (!options.length) out.push('ELIGIBLE_OPTION_REQUIRED');
    for (const o of options) for (const r of await this.route.check(row.agencyId, o, row.procedureId, row.market)) out.push(`${r}:${o.practitionerId}@${o.facilityId}`);
    for (const c of components.filter((x) => x.responsibleKind === 'SUPPLIER' && x.supplierRef)) {
      const now = new Date();
      const contract = await this.prisma.travelSupplierContract.findFirst({ where: { agencyId: row.agencyId, supplierId: c.supplierRef, status: 'ACTIVE', validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] } });
      if (!contract) out.push(`SUPPLIER_CONTRACT_REQUIRED:${c.componentId}`);
    }
    return out;
  }

  async validate(agencyId: string, id: string) {
    return { problems: await this.problems(await this.own(agencyId, id)) };
  }

  async submit(u: AuthUser, agencyId: string, id: string) {
    const row = await this.own(agencyId, id);
    if (row.status !== 'DRAFT') throw conflict('PACKAGE_NOT_DRAFT', `Package is ${row.status}`);
    const problems = await this.problems(row);
    if (problems.length) throw badRequest('PACKAGE_INVALID', 'The package cannot be published yet', { problems });
    return this.prisma.travelPackage.update({ where: { id }, data: { status: 'SUBMITTED', submittedBy: u.sub, reviewNote: null } });
  }

  async withdraw(agencyId: string, id: string) {
    await this.own(agencyId, id);
    return this.prisma.travelPackage.update({ where: { id }, data: { status: 'WITHDRAWN' } });
  }

  reviewQueue() {
    return this.prisma.travelPackage.findMany({ where: { status: 'SUBMITTED' }, orderBy: { updatedAt: 'asc' }, take: 100 });
  }

  async review(u: AuthUser, id: string, input: { decision: 'PUBLISHED' | 'DRAFT'; note?: string }) {
    const row = await this.prisma.travelPackage.findUnique({ where: { id } });
    if (!row) throw notFound('PACKAGE_NOT_FOUND', 'Package not found');
    if (row.status !== 'SUBMITTED') throw conflict('PACKAGE_NOT_SUBMITTED', `Package is ${row.status}`);
    const member = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId: row.agencyId, sub: u.sub } } });
    if (member) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'An agency member cannot publish their own package');
    if (input.decision === 'PUBLISHED') {
      const problems = await this.problems(row);
      if (problems.length) throw conflict('PACKAGE_INVALID', 'The package is no longer valid', { problems });
    }
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.travelPackage.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: input.decision, reviewNote: input.note ?? null, ...(input.decision === 'PUBLISHED' ? { publishedBy: u.sub, publishedAt: new Date() } : {}) } });
      if (!res.count) throw conflict('PACKAGE_NOT_SUBMITTED', 'Package changed concurrently');
      if (input.decision === 'PUBLISHED') await tx.travelPackage.updateMany({ where: { packageRef: row.packageRef, status: 'PUBLISHED', id: { not: id } }, data: { status: 'SUPERSEDED' } });
      await tx.auditLog.create({ data: { actor: u.sub, action: `medical_travel.package_${input.decision === 'PUBLISHED' ? 'published' : 'returned'}`, resource: 'TravelPackage', resourceId: id } });
      return tx.travelPackage.findUniqueOrThrow({ where: { id } });
    });
  }

  // ── patient marketplace ───────────────────────────────────────────────────

  /**
   * Published offers as a patient sees them. Eligibility and the contractual route are re-checked at read time, so a lapsed licence, privilege or
   * agreement removes the option at once. Ordering is price then name; nothing is ranked by what Kiorly earns and nothing is sponsored.
   */
  private async present(rows: Row[]) {
    const out = [];
    for (const row of rows) {
      const agency = await this.agencies.get(row.agencyId);
      if (agency.status !== 'APPROVED' || !agency.licenceValidTo || agency.licenceValidTo <= new Date() || !MARKETPLACE_MODES.has(agency.operatingMode)) continue;
      const options = [];
      for (const o of row.optionsJson as unknown as Pair[]) if (!(await this.route.check(row.agencyId, o, row.procedureId, row.market)).length) options.push(o);
      if (!options.length) continue;
      const [practitioners, facilities, response] = await Promise.all([
        this.providerOwned.registryPractitioner.findMany({ where: { id: { in: options.map((o) => o.practitionerId) } } }),
        this.providerOwned.registryFacility.findMany({ where: { id: { in: options.map((o) => o.facilityId) } } }),
        this.medianResponseHours(row.agencyId),
      ]);
      const components = (row.componentsJson as unknown as PackageComponent[]).map(publicComponent);
      out.push({
        id: row.id, version: row.version, procedureId: row.procedureId, market: row.market, titleEn: row.titleEn, titleAr: row.titleAr, currency: row.currency,
        totalMinor: row.priceMinor, discountMinor: row.discountMinor, priceValidTo: row.priceValidTo, cancellationTerms: row.cancellationTerms, refundTerms: row.refundTerms,
        accommodationCategory: row.accommodationCategory, transportCategory: row.transportCategory,
        agency: { id: agency.id, nameEn: agency.nameEn, nameAr: agency.nameAr, languages: agency.languages, medianResponseHours: response },
        options: options.map((o) => {
          const p = practitioners.find((x) => x.id === o.practitionerId)!;
          const f = facilities.find((x) => x.id === o.facilityId)!;
          return { practitioner: { id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty }, facility: { id: f.id, nameEn: f.nameEn, nameAr: f.nameAr } };
        }),
        components, included: components.filter((c) => c.inclusion === 'INCLUDED').map((c) => c.kind), excluded: components.filter((c) => c.inclusion === 'EXCLUDED').map((c) => c.kind),
        reviews: null, sponsored: false, medicalOutcomeGuaranteed: false,
      });
    }
    return out.sort((a, b) => a.totalMinor - b.totalMinor || a.agency.nameEn.localeCompare(b.agency.nameEn));
  }

  /** Measured, not claimed: hours from inquiry to the first quotation. Null until there are three samples. */
  private async medianResponseHours(agencyId: string): Promise<number | null> {
    const quotes = await this.prisma.travelQuotation.findMany({ where: { agencyId, revision: 1 }, orderBy: { createdAt: 'desc' }, take: 50 });
    if (quotes.length < 3) return null;
    const inquiries = await this.prisma.travelInquiry.findMany({ where: { id: { in: quotes.map((q) => q.inquiryId) } } });
    const hours = quotes.map((q) => (q.createdAt.getTime() - (inquiries.find((i) => i.id === q.inquiryId)?.createdAt.getTime() ?? q.createdAt.getTime())) / 3_600_000).sort((a, b) => a - b);
    return Math.round(hours[Math.floor(hours.length / 2)] * 10) / 10;
  }

  async search(market: string, procedureId?: string, language?: string) {
    const rows = await this.prisma.travelPackage.findMany({ where: { market, status: 'PUBLISHED', priceValidTo: { gt: new Date() }, ...(procedureId ? { procedureId } : {}) }, take: 100 });
    const list = await this.present(rows);
    return language ? list.filter((p) => p.agency.languages.includes(language)) : list;
  }

  async compare(ids: string[]) {
    if (!ids.length || ids.length > 6) throw badRequest('COMPARE_SELECTION', 'Choose between 1 and 6 packages');
    return this.present(await this.prisma.travelPackage.findMany({ where: { id: { in: ids }, status: 'PUBLISHED', priceValidTo: { gt: new Date() } } }));
  }
}
