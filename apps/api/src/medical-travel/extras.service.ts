import { Inject, Injectable } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { SurgicalCareService } from '../surgical-care/surgical-care-public';
import { PROVIDER_REGISTRY, type ProviderRegistryPort } from '@kiorly/platform/common/ports/provider-registry.port';
import { PackageService } from './package.service';

const HOUR = 3_600_000;
const span = (from: string, to: string) => {
  const startsAt = new Date(from);
  const endsAt = new Date(to);
  if (!(endsAt > startsAt)) throw badRequest('TASK_TIMES_INVALID', 'the end must be after the start');
  return { startsAt, endsAt };
};

/** Coordinator shifts and coverage, supplier blackout dates, the white-label page and the hospital's own lists. */
@Injectable()
export class TravelExtrasService {
  constructor(private readonly prisma: PrismaService, private readonly surgical: SurgicalCareService, @Inject(PROVIDER_REGISTRY) private readonly registry: ProviderRegistryPort, private readonly packages: PackageService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  // ── coordinator shifts ────────────────────────────────────────────────────

  async addShift(u: AuthUser, agencyId: string, input: { sub: string; startsAt: string; endsAt: string; note?: string }) {
    const { startsAt, endsAt } = span(input.startsAt, input.endsAt);
    if (endsAt.getTime() - startsAt.getTime() > 24 * HOUR) throw badRequest('SHIFT_TOO_LONG', 'a shift is at most 24 hours');
    const m = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: input.sub } } });
    if (!m?.active || m.role === 'DRIVER') throw badRequest('COORDINATOR_NOT_MEMBER', 'The coordinator must be an active office member of the agency');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-shift:${agencyId}:${input.sub}`}))`;
      if (await tx.travelShift.findFirst({ where: { agencyId, sub: input.sub, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } })) throw conflict('SHIFT_OVERLAP', 'That person already has a shift at that time');
      return tx.travelShift.create({ data: { agencyId, sub: input.sub, startsAt, endsAt, note: input.note ?? '', createdBy: u.sub } });
    });
  }

  async removeShift(agencyId: string, id: string) {
    const res = await this.prisma.travelShift.deleteMany({ where: { id, agencyId } });
    if (!res.count) throw notFound('SHIFT_NOT_FOUND', 'Shift not found');
    return { id, removed: true };
  }

  /** Shifts of the coming week and every arrival or transfer in it that no shift covers. */
  async coverage(agencyId: string, now = new Date()) {
    const to = new Date(now.getTime() + 7 * 24 * HOUR);
    const [shifts, members, items, transfers] = await Promise.all([
      this.prisma.travelShift.findMany({ where: { agencyId, endsAt: { gt: now }, startsAt: { lt: to } }, orderBy: { startsAt: 'asc' }, take: 200 }),
      this.prisma.travelAgencyMember.findMany({ where: { agencyId, active: true, role: { not: 'DRIVER' } }, select: { sub: true, name: true, role: true } }),
      this.prisma.travelItineraryItem.findMany({ where: { agencyId, startsAt: { gte: now, lt: to }, status: { notIn: ['DONE', 'CANCELLED'] } }, select: { id: true, tripId: true, title: true, startsAt: true }, take: 300 }),
      this.prisma.travelDispatch.findMany({ where: { agencyId, startsAt: { gte: now, lt: to }, status: { notIn: ['COMPLETED', 'CANCELLED'] } }, select: { id: true, tripId: true, kind: true, startsAt: true }, take: 300 }),
    ]);
    const covered = (at: Date) => shifts.some((s) => s.startsAt <= at && s.endsAt > at);
    const gaps = [...items.map((i) => ({ id: i.id, tripId: i.tripId, title: i.title, startsAt: i.startsAt })), ...transfers.map((t) => ({ id: t.id, tripId: t.tripId, title: t.kind, startsAt: t.startsAt }))]
      .filter((x) => !covered(x.startsAt)).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    return { shifts, members, gaps };
  }

  // ── supplier availability ─────────────────────────────────────────────────

  private async ownSupplier(agencyId: string, supplierId: string) {
    if (!(await this.prisma.travelSupplier.findFirst({ where: { id: supplierId, agencyId } }))) throw notFound('SUPPLIER_NOT_FOUND', 'Supplier not found');
  }

  async blocks(agencyId: string, supplierId: string) {
    await this.ownSupplier(agencyId, supplierId);
    return this.prisma.travelSupplierBlock.findMany({ where: { agencyId, supplierId, endsAt: { gt: new Date() } }, orderBy: { startsAt: 'asc' }, take: 200 });
  }

  async addBlock(u: AuthUser, agencyId: string, supplierId: string, input: { startsAt: string; endsAt: string; reason?: string }) {
    await this.ownSupplier(agencyId, supplierId);
    return this.prisma.travelSupplierBlock.create({ data: { agencyId, supplierId, ...span(input.startsAt, input.endsAt), reason: input.reason ?? '', createdBy: u.sub } });
  }

  async removeBlock(agencyId: string, id: string) {
    const res = await this.prisma.travelSupplierBlock.deleteMany({ where: { id, agencyId } });
    if (!res.count) throw notFound('BLOCK_NOT_FOUND', 'Unavailable period not found');
    return { id, removed: true };
  }

  // ── white label ───────────────────────────────────────────────────────────

  portalSettings(agencyId: string) {
    return this.prisma.travelPortal.findUnique({ where: { agencyId } }).then((p) => p ?? {});
  }

  async savePortal(u: AuthUser, agencyId: string, input: { slug: string; published: boolean; headlineEn?: string; headlineAr?: string; aboutEn?: string; aboutAr?: string; accent?: string }) {
    const taken = await this.prisma.travelPortal.findUnique({ where: { slug: input.slug } });
    if (taken && taken.agencyId !== agencyId) throw conflict('PORTAL_SLUG_TAKEN', 'That address is already used');
    return this.prisma.travelPortal.upsert({ where: { agencyId }, update: { ...input, updatedBy: u.sub }, create: { ...input, agencyId, updatedBy: u.sub } });
  }

  async portal(slug: string) {
    const p = await this.prisma.travelPortal.findUnique({ where: { slug } });
    const a = p?.published ? await this.prisma.travelAgency.findUnique({ where: { id: p.agencyId } }) : null;
    // an unpublished page and a suspended or lapsed agency look the same: not there
    if (!p || !a || a.status !== 'APPROVED' || !a.licenceValidTo || a.licenceValidTo <= new Date()) throw notFound('PORTAL_NOT_FOUND', 'Page not found');
    const packages = (await this.packages.search(a.market)).filter((x) => (x as { agency?: { id?: string } }).agency?.id === a.id);
    return {
      slug: p.slug, headlineEn: p.headlineEn, headlineAr: p.headlineAr, aboutEn: p.aboutEn, aboutAr: p.aboutAr, accent: p.accent,
      agency: { id: a.id, nameEn: a.nameEn, nameAr: a.nameAr, supportContact: a.supportContact, languages: a.languages, market: a.market },
      packages,
    };
  }

  // ── hospital portal ───────────────────────────────────────────────────────

  async myFacilities(u: AuthUser) {
    const ids = await this.surgical.facilityScopes(u.sub);
    const rows = await this.providerOwned.registryFacility.findMany({ where: { id: { in: ids } }, select: { id: true, nameEn: true, nameAr: true, market: true } });
    return rows;
  }

  async affiliations(u: AuthUser, facilityId: string) {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    return this.registry.affiliationsFor(facilityId);
  }
}
