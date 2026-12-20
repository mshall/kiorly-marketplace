import { Injectable } from '@nestjs/common';
import type { Prisma } from '@kiorly/prisma-client';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { PassportPartnerAuth } from '@kiorly/platform/passport/passport-public';

export const COORDINATION_PRODUCTS = ['CLINIC', 'NURSE', 'LAB', 'RADIOLOGY', 'PHARMACY', 'DENTAL'] as const;
export const COORDINATION_SERVICES = ['CONSULTATION', 'LAB_TEST', 'IMAGING', 'MEDICINE_FULFILMENT', 'NURSING_VISIT', 'DENTAL_VISIT'] as const;
/** The product that signs for a coordination: Nurse is part of the Clinic product. */
const signerOf = (product: string) => (product === 'NURSE' ? 'CLINIC' : product);

/** Products where one registration serves many centres: the signed call must name the centre (X-Kiorly-Org-Ref), and only that centre's rows are visible. */
const MULTI_CENTRE = ['DENTAL', 'RADIOLOGY'];

/**
 * Agency to provider coordination across the healthcare products. The agency asks; the patient agrees; only then does the provider see it.
 * Only a service category, a preferred time and the patient's name travel; no diagnosis, result or document in either direction.
 */
@Injectable()
export class CoordinationService {
  constructor(private readonly prisma: PrismaService) {}

  private log(actor: string, action: string, id: string, meta: Record<string, unknown>) {
    return this.prisma.auditLog.create({ data: { actor, action: `medical_travel.${action}`, resource: 'TravelCoordination', resourceId: id, metadata: meta as Prisma.InputJsonValue } });
  }

  async create(u: AuthUser, agencyId: string, tripId: string, input: { product: string; providerOrgRef: string; service: string; preferredAt?: string }) {
    const trip = await this.prisma.travelTrip.findUnique({ where: { id: tripId } });
    if (!trip || trip.agencyId !== agencyId) throw notFound('TRIP_NOT_FOUND', 'Trip not found');
    if (!trip.patientSub) throw badRequest('COORDINATION_NEEDS_PATIENT', 'The trip has no patient account to ask for consent');
    if (trip.status === 'CANCELLED' || trip.status === 'CLOSED') throw conflict('TRIP_CLOSED', 'The trip is closed');
    const row = await this.prisma.travelCoordination.create({ data: { agencyId, tripId, patientSub: trip.patientSub, product: input.product, providerOrgRef: input.providerOrgRef, service: input.service, preferredAt: input.preferredAt ? new Date(input.preferredAt) : null, createdBy: u.sub } });
    await this.log(u.sub, 'coordination_requested', row.id, { agencyId, product: row.product, providerOrgRef: row.providerOrgRef });
    return this.view(row);
  }

  private view(r: { id: string; tripId: string; product: string; providerOrgRef: string; service: string; preferredAt: Date | null; status: string; scheduledAt: Date | null }) {
    return { id: r.id, tripId: r.tripId, product: r.product, providerOrgRef: r.providerOrgRef, service: r.service, preferredAt: r.preferredAt, status: r.status, scheduledAt: r.scheduledAt };
  }

  async forAgency(agencyId: string) {
    return (await this.prisma.travelCoordination.findMany({ where: { agencyId }, orderBy: { createdAt: 'desc' }, take: 200 })).map((r) => this.view(r));
  }

  async mine(u: AuthUser) {
    const rows = await this.prisma.travelCoordination.findMany({ where: { patientSub: u.sub }, orderBy: { createdAt: 'desc' }, take: 100 });
    const agencies = await this.prisma.travelAgency.findMany({ where: { id: { in: rows.map((r) => r.agencyId) } }, select: { id: true, nameEn: true, nameAr: true } });
    return rows.map((r) => ({ ...this.view(r), agency: agencies.find((a) => a.id === r.agencyId) ?? null }));
  }

  /** The patient agrees (the provider may now see it) or withdraws, at any point before completion. */
  async decide(u: AuthUser, id: string, agree: boolean) {
    const row = await this.prisma.travelCoordination.findUnique({ where: { id } });
    if (!row || row.patientSub !== u.sub) throw notFound('COORDINATION_NOT_FOUND', 'Request not found');
    const from = agree ? ['AWAITING_PATIENT'] : ['AWAITING_PATIENT', 'REQUESTED', 'ACCEPTED'];
    const res = await this.prisma.travelCoordination.updateMany({ where: { id, status: { in: from } }, data: agree ? { status: 'REQUESTED', consentedAt: new Date() } : { status: 'CANCELLED' } });
    if (!res.count) throw conflict('COORDINATION_STATE', `The request is ${row.status}`);
    await this.log(u.sub, agree ? 'coordination_consented' : 'coordination_withdrawn', id, {});
    return { id, status: agree ? 'REQUESTED' : 'CANCELLED' };
  }

  private scope(a: PassportPartnerAuth) {
    const products = COORDINATION_PRODUCTS.filter((x) => signerOf(x) === a.product);
    if (a.tenantOrgRef && !MULTI_CENTRE.includes(a.product)) throw forbidden('PARTNER_ORG_MISMATCH', 'A partner can only act for its own organisation');
    return { providerOrgRef: a.tenantOrgRef ?? a.orgRef, product: { in: [...products] }, consentedAt: { not: null } };
  }

  async forProvider(a: PassportPartnerAuth) {
    const rows = await this.prisma.travelCoordination.findMany({ where: { ...this.scope(a), status: { in: ['REQUESTED', 'ACCEPTED'] } }, orderBy: { createdAt: 'asc' }, take: 100 });
    const [agencies, people] = await Promise.all([
      this.prisma.travelAgency.findMany({ where: { id: { in: rows.map((r) => r.agencyId) } }, select: { id: true, nameEn: true, nameAr: true, supportContact: true } }),
      this.prisma.patientProfile.findMany({ where: { sub: { in: rows.map((r) => r.patientSub) } }, select: { sub: true, nameEn: true } }),
    ]);
    return rows.map((r) => ({ ...this.view(r), agency: agencies.find((x) => x.id === r.agencyId) ?? null, patientName: people.find((x) => x.sub === r.patientSub)?.nameEn ?? null }));
  }

  async respond(a: PassportPartnerAuth, id: string, input: { status: string; scheduledAt?: string }) {
    const row = await this.prisma.travelCoordination.findFirst({ where: { id, ...this.scope(a) } });
    if (!row) throw notFound('COORDINATION_NOT_FOUND', 'Request not found');
    const from = input.status === 'COMPLETED' ? ['ACCEPTED'] : ['REQUESTED'];
    const res = await this.prisma.travelCoordination.updateMany({ where: { id, status: { in: from } }, data: { status: input.status, ...(input.scheduledAt ? { scheduledAt: new Date(input.scheduledAt) } : {}) } });
    if (!res.count) throw conflict('COORDINATION_STATE', `The request is ${row.status}`);
    await this.log(`partner:${a.product}:${a.tenantOrgRef ?? a.orgRef}`, 'coordination_response', id, { status: input.status });
    return { id, status: input.status };
  }

  async setEntitlement(u: AuthUser, agencyId: string, active: boolean, reason: string) {
    const res = await this.prisma.travelAgency.updateMany({ where: { id: agencyId }, data: { entitlementRevokedAt: active ? null : new Date() } });
    if (!res.count) throw notFound('AGENCY_NOT_FOUND', 'Agency not found');
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: `medical_travel.entitlement_${active ? 'restored' : 'revoked'}`, resource: 'TravelAgency', resourceId: agencyId, metadata: { reason } } });
    return { id: agencyId, active };
  }
}
