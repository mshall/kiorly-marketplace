import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads, PROVIDER_OWNED_ACCESS, type ProviderOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { SurgicalCareService } from '../surgical-care/surgical-care-public';
import { RouteService, type Combination } from './route.service';

/**
 * Domestic surgical marketplace: procedure-, surgeon- and hospital-first discovery over eligible combinations only, indicative facility offers,
 * and a booking request the facility itself confirms. Indicative is never shown as confirmed; nothing here judges medical suitability.
 */
@Injectable()
export class DiscoveryService {
  constructor(private readonly prisma: PrismaService, private readonly route: RouteService, private readonly surgical: SurgicalCareService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, @Inject(PROVIDER_OWNED_ACCESS) private readonly providerAccess: ProviderOwnedAccess) {}

  private async published(procedureId: string, market: string) {
    const proc = await this.prisma.surgicalProcedure.findUnique({ where: { procedureId } });
    if (!proc || proc.publicationStatus !== 'PUBLISHED' || !proc.marketsEnabled.includes(market)) throw notFound('PROCEDURE_NOT_PUBLISHED', 'Procedure is not discoverable in this market');
    return proc;
  }

  private async facilitiesOf(ids: string[]) {
    const rows = await this.providerOwned.registryFacility.findMany({ where: { id: { in: ids } } });
    return new Map(rows.map((f) => [f.id, { id: f.id, parentId: f.parentId, kind: f.kind, nameEn: f.nameEn, nameAr: f.nameAr, verified: f.status === 'VERIFIED' }]));
  }

  private async practitionersOf(ids: string[]) {
    const rows = await this.providerAccess.registryPractitioner().findMany({ where: { id: { in: ids } } });
    return new Map(rows.map((p) => [p.id, { id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, verified: p.status === 'VERIFIED' }]));
  }

  private offers(procedureId: string, market: string) {
    return this.prisma.surgicalDirectOffer.findMany({ where: { procedureId, market, status: 'PUBLISHED', OR: [{ priceValidTo: null }, { priceValidTo: { gt: new Date() } }] } });
  }

  private async present(procedureId: string, market: string, pairs: Combination[]) {
    const [p, f, offers] = await Promise.all([this.practitionersOf(pairs.map((x) => x.practitionerId)), this.facilitiesOf(pairs.map((x) => x.facilityId)), this.offers(procedureId, market)]);
    return pairs.map((x) => {
      const o = offers.find((y) => y.practitionerId === x.practitionerId && y.facilityId === x.facilityId);
      return {
        practitioner: p.get(x.practitionerId)!,
        facility: f.get(x.facilityId)!,
        indicativePrice: o ? { currency: o.currency, fromMinor: o.priceFromMinor, toMinor: o.priceToMinor, includes: o.includes, excludes: o.excludes, validTo: o.priceValidTo, basis: 'INDICATIVE_NOT_A_QUOTATION' } : null,
      };
    }).sort((a, b) => a.practitioner.nameEn.localeCompare(b.practitioner.nameEn) || a.facility.nameEn.localeCompare(b.facility.nameEn));
  }

  async byProcedure(procedureId: string, market: string) {
    const procedure = await this.published(procedureId, market);
    return { procedure: { procedureId, nameEn: procedure.nameEn, nameAr: procedure.nameAr, specialty: procedure.specialty }, combinations: await this.present(procedureId, market, await this.route.eligiblePairs(procedureId, market)) };
  }

  /** Surgeon- or hospital-first: the published procedures that surgeon / facility can really be booked for, with the allowed counterparts. */
  private async profile(market: string, narrow: { practitionerId?: string; facilityIds?: string[] }) {
    const procedures = await this.prisma.surgicalProcedure.findMany({ where: { publicationStatus: 'PUBLISHED', marketsEnabled: { has: market } }, orderBy: { nameEn: 'asc' }, take: 200 });
    const out = [];
    for (const proc of procedures) {
      const pairs = await this.route.eligiblePairs(proc.procedureId, market, narrow);
      if (pairs.length) out.push({ procedureId: proc.procedureId, nameEn: proc.nameEn, nameAr: proc.nameAr, combinations: await this.present(proc.procedureId, market, pairs) });
    }
    return out;
  }

  async surgeons(market: string, specialty?: string, q?: string) {
    const rows = await this.providerAccess.registryPractitioner().findMany({
      where: { market, status: 'VERIFIED', ...(specialty ? { specialty } : {}), ...(q ? { OR: [{ nameEn: { contains: q, mode: 'insensitive' } }, { nameAr: { contains: q } }] } : {}) },
      orderBy: { nameEn: 'asc' }, take: 100,
    });
    return rows.map((p) => ({ id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty }));
  }

  async surgeon(id: string, market: string) {
    const p = await this.providerAccess.registryPractitioner().findFirst({ where: { id, market, status: 'VERIFIED' } });
    if (!p) throw notFound('SURGEON_NOT_FOUND', 'Surgeon not found');
    return { id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, procedures: await this.profile(market, { practitionerId: id }) };
  }

  async hospitals(market: string, q?: string) {
    const rows = await this.providerOwned.registryFacility.findMany({
      where: { market, status: 'VERIFIED', ...(q ? { OR: [{ nameEn: { contains: q, mode: 'insensitive' } }, { nameAr: { contains: q } }] } : {}) },
      orderBy: { nameEn: 'asc' }, take: 100,
    });
    return rows.map((f) => ({ id: f.id, parentId: f.parentId, kind: f.kind, nameEn: f.nameEn, nameAr: f.nameAr }));
  }

  async hospital(id: string, market: string) {
    const f = await this.providerOwned.registryFacility.findFirst({ where: { id, market, status: 'VERIFIED' } });
    if (!f) throw notFound('HOSPITAL_NOT_FOUND', 'Hospital not found');
    const branches = await this.providerOwned.registryFacility.findMany({ where: { parentId: id, status: 'VERIFIED' }, orderBy: { nameEn: 'asc' } });
    return {
      id: f.id, kind: f.kind, nameEn: f.nameEn, nameAr: f.nameAr, capabilities: f.procedureCapabilities,
      branches: branches.map((b) => ({ id: b.id, nameEn: b.nameEn, nameAr: b.nameAr })),
      procedures: await this.profile(market, { facilityIds: [id, ...branches.map((b) => b.id)] }),
    };
  }

  // ── facility side ─────────────────────────────────────────────────────────

  async upsertOffer(u: AuthUser, facilityId: string, input: { practitionerId: string; procedureId: string; market: string; currency: string; priceFromMinor?: number; priceToMinor?: number; includes?: string[]; excludes?: string[]; priceValidTo?: string; withdraw?: boolean }) {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    const key = { facilityId_practitionerId_procedureId: { facilityId, practitionerId: input.practitionerId, procedureId: input.procedureId } };
    if (!input.withdraw) {
      const ok = (await this.route.eligiblePairs(input.procedureId, input.market, { practitionerId: input.practitionerId, facilityIds: [facilityId] })).length > 0;
      if (!ok) throw badRequest('COMBINATION_NOT_ELIGIBLE', 'This surgeon cannot be offered at this facility for this procedure');
      if (input.priceFromMinor !== undefined && input.priceToMinor !== undefined && input.priceToMinor < input.priceFromMinor) throw badRequest('PRICE_RANGE_INVALID', 'priceTo is below priceFrom');
    }
    const data = {
      market: input.market, currency: input.currency, priceFromMinor: input.priceFromMinor ?? null, priceToMinor: input.priceToMinor ?? null,
      includes: input.includes ?? [], excludes: input.excludes ?? [], priceValidTo: input.priceValidTo ? new Date(input.priceValidTo) : null, status: input.withdraw ? 'WITHDRAWN' : 'PUBLISHED',
    };
    const row = await this.prisma.surgicalDirectOffer.upsert({ where: key, update: data, create: { ...data, facilityId, practitionerId: input.practitionerId, procedureId: input.procedureId, createdBy: u.sub } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: `surgical.offer_${input.withdraw ? 'withdrawn' : 'published'}`, resource: 'SurgicalDirectOffer', resourceId: row.id } });
    return row;
  }

  async facilityOffers(u: AuthUser, facilityId: string) {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    return this.prisma.surgicalDirectOffer.findMany({ where: { facilityId }, orderBy: { updatedAt: 'desc' }, take: 200 });
  }

  // ── booking ───────────────────────────────────────────────────────────────

  async requestBooking(u: AuthUser, input: { practitionerId: string; facilityId: string; procedureId: string; market: string; preferredLanguage?: string }) {
    await this.published(input.procedureId, input.market);
    const ok = (await this.route.eligiblePairs(input.procedureId, input.market, { practitionerId: input.practitionerId, facilityIds: [input.facilityId] })).length > 0;
    if (!ok) throw badRequest('COMBINATION_NOT_ELIGIBLE', 'This surgeon is not bookable at this facility for this procedure');
    const created = await this.surgical.createInquiry(u, { market: input.market, procedureId: input.procedureId, operatingModel: 'MEDICAL_ONLY', preferredLanguage: input.preferredLanguage });
    return this.prisma.surgicalBookingRequest.create({ data: { caseId: created.id, patientSub: u.sub, facilityId: input.facilityId, practitionerId: input.practitionerId, procedureId: input.procedureId } });
  }

  private async withNames<T extends { practitionerId: string; facilityId: string }>(rows: T[]) {
    const [p, f] = await Promise.all([this.practitionersOf(rows.map((r) => r.practitionerId)), this.facilitiesOf(rows.map((r) => r.facilityId))]);
    return rows.map((r) => ({ ...r, practitioner: p.get(r.practitionerId) ?? null, facility: f.get(r.facilityId) ?? null }));
  }

  async myBookings(u: AuthUser) {
    return this.withNames(await this.prisma.surgicalBookingRequest.findMany({ where: { patientSub: u.sub }, orderBy: { createdAt: 'desc' }, take: 50 }));
  }

  async facilityBookings(u: AuthUser, facilityId: string) {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    const rows = await this.prisma.surgicalBookingRequest.findMany({ where: { facilityId }, orderBy: { createdAt: 'desc' }, take: 100 });
    // the facility sees what was asked for, never the patient's account id or intake
    return (await this.withNames(rows)).map(({ patientSub: _p, ...r }) => r);
  }

  async decideBooking(u: AuthUser, facilityId: string, bookingId: string, decision: 'ACCEPTED' | 'DECLINED', reason?: string) {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    const row = await this.prisma.surgicalBookingRequest.findFirst({ where: { id: bookingId, facilityId } });
    if (!row) throw notFound('BOOKING_NOT_FOUND', 'Booking request not found');
    let clinicianRef: string | null = null;
    if (decision === 'ACCEPTED') {
      const c = await this.prisma.surgicalCase.findUniqueOrThrow({ where: { id: row.caseId } });
      const ok = (await this.route.eligiblePairs(row.procedureId, c.market, { practitionerId: row.practitionerId, facilityIds: [facilityId] })).length > 0;
      if (!ok) throw conflict('COMBINATION_NOT_ELIGIBLE', 'The surgeon is no longer eligible at this facility');
      clinicianRef = (await this.providerAccess.registryPractitioner().findUniqueOrThrow({ where: { id: row.practitionerId } })).accountSub;
      if (!clinicianRef) throw conflict('SURGEON_ACCOUNT_NOT_LINKED', 'The surgeon has no linked account yet');
      if (clinicianRef === u.sub) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'A surgeon cannot confirm their own booking');
    }
    const claimed = await this.prisma.surgicalBookingRequest.updateMany({ where: { id: bookingId, status: 'REQUESTED' }, data: { status: decision, decidedBy: u.sub, reason: reason ?? null } });
    if (!claimed.count) throw conflict('BOOKING_ALREADY_DECIDED', 'Booking request already decided');
    if (decision === 'ACCEPTED') {
      await this.surgical.assignFacility(u, row.caseId, facilityId, facilityId);
      await this.surgical.assignClinician(u, row.caseId, clinicianRef!, 'facility confirmed the booking request');
    }
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: `surgical.booking_${decision.toLowerCase()}`, resource: 'SurgicalBookingRequest', resourceId: bookingId } });
    return { id: bookingId, status: decision };
  }
}
