import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@kiorly/prisma-client';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { SurgicalCareService } from '../surgical-care/surgical-care-public';
import type { AgencyRole } from './medical-travel.policy';

type J = Prisma.InputJsonValue;
export interface AgencyProfileInput {
  country: string; legalName: string; nameEn: string; nameAr: string; licenceAuthority: string; licenceNumber: string; licenceScope?: string; licenceValidTo?: string;
  insuranceEvidenceRef?: string; languages?: string[]; sourceMarkets?: string[]; destinations?: string[]; services?: string[]; supportContact?: string; operatingMode?: string; market?: string;
}
export interface AgreementInput {
  counterpartyKind: 'PRACTITIONER' | 'FACILITY' | 'FACILITY_GROUP'; counterpartyId: string; coversPractitionerServices?: boolean; exclusive?: boolean; procedureIds?: string[];
  parties?: Array<{ partyKind: 'PRACTITIONER' | 'FACILITY'; partyId: string }>;
  priceTerms?: Record<string, unknown>; settlementSchedule?: string; cancellationPolicy?: string; validFrom: string; validTo?: string; agreementRef?: string;
}

/** Agency onboarding, members and clinical partner agreements. An account never approves itself; a counterparty accepts its own agreement. */
@Injectable()
export class AgencyService {
  constructor(private readonly prisma: PrismaService, private readonly surgical: SurgicalCareService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  private audit(actor: string, action: string, resource: string, resourceId: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `medical_travel.${action}`, resource, resourceId, metadata: metadata as J } });
  }

  async get(agencyId: string) {
    const a = await this.prisma.travelAgency.findUnique({ where: { id: agencyId } });
    if (!a) throw notFound('AGENCY_NOT_FOUND', 'Agency not found');
    return a;
  }

  async register(u: AuthUser, input: AgencyProfileInput) {
    const { licenceValidTo, ...rest } = input;
    const agency = await this.prisma.$transaction(async (tx) => {
      const a = await tx.travelAgency.create({ data: { ...rest, market: input.market ?? 'EG', licenceValidTo: licenceValidTo ? new Date(licenceValidTo) : null, createdBy: u.sub } });
      await tx.travelAgencyMember.create({ data: { agencyId: a.id, sub: u.sub, role: 'OWNER', name: u.name ?? '', addedBy: u.sub } });
      return a;
    });
    await this.audit(u.sub, 'agency_registered', 'TravelAgency', agency.id);
    return agency;
  }

  async mine(u: AuthUser) {
    const memberships = await this.prisma.travelAgencyMember.findMany({ where: { sub: u.sub, active: true } });
    const agencies = await this.prisma.travelAgency.findMany({ where: { id: { in: memberships.map((m) => m.agencyId) } } });
    return agencies.map((a) => ({ ...a, myRole: memberships.find((m) => m.agencyId === a.id)!.role }));
  }

  async updateProfile(u: AuthUser, agencyId: string, input: Partial<AgencyProfileInput>) {
    const a = await this.get(agencyId);
    const identity = ['legalName', 'licenceAuthority', 'licenceNumber', 'licenceValidTo', 'country'] as const;
    // changing what was verified sends the agency back for review
    const reverify = a.status === 'APPROVED' && identity.some((k) => input[k] !== undefined);
    const { licenceValidTo, ...rest } = input;
    const row = await this.prisma.travelAgency.update({ where: { id: agencyId }, data: { ...rest, ...(licenceValidTo ? { licenceValidTo: new Date(licenceValidTo) } : {}), ...(reverify ? { status: 'SUBMITTED', submittedAt: new Date() } : {}) } });
    await this.audit(u.sub, 'agency_updated', 'TravelAgency', agencyId, { reverify });
    return row;
  }

  async submit(u: AuthUser, agencyId: string) {
    const a = await this.get(agencyId);
    if (!['DRAFT', 'REJECTED'].includes(a.status)) throw conflict('AGENCY_NOT_SUBMITTABLE', `Agency is ${a.status}`);
    const missing = [
      !a.licenceValidTo || a.licenceValidTo <= new Date() ? 'licenceValidTo' : null, !a.insuranceEvidenceRef ? 'insuranceEvidenceRef' : null,
      !a.languages.length ? 'languages' : null, !a.destinations.length ? 'destinations' : null, !a.services.length ? 'services' : null, !a.supportContact ? 'supportContact' : null,
    ].filter(Boolean);
    if (missing.length) throw badRequest('AGENCY_PROFILE_INCOMPLETE', `Complete: ${missing.join(', ')}`, { details: missing });
    const row = await this.prisma.travelAgency.update({ where: { id: agencyId }, data: { status: 'SUBMITTED', submittedAt: new Date(), statusReason: null } });
    await this.audit(u.sub, 'agency_submitted', 'TravelAgency', agencyId);
    return row;
  }

  reviewQueue(status = 'SUBMITTED') {
    return this.prisma.travelAgency.findMany({ where: { status }, orderBy: { submittedAt: 'asc' }, take: 100 });
  }

  async decide(u: AuthUser, agencyId: string, input: { decision: 'APPROVED' | 'REJECTED' | 'SUSPENDED'; reason: string; agreementRef?: string }) {
    const a = await this.get(agencyId);
    const member = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: u.sub } } });
    if (a.createdBy === u.sub || member) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'An agency member cannot decide on their own agency');
    if (input.decision !== 'SUSPENDED' && a.status !== 'SUBMITTED') throw conflict('AGENCY_NOT_SUBMITTED', `Agency is ${a.status}`);
    const agreement = input.agreementRef ?? a.agreementRef;
    if (input.decision === 'APPROVED') {
      if (!agreement) throw badRequest('KIORLY_AGREEMENT_REQUIRED', 'Record the commercial agreement with Kiorly before approval');
      if (!a.licenceValidTo || a.licenceValidTo <= new Date()) throw conflict('AGENCY_LICENCE_EXPIRED', 'The tourism licence is expired');
    }
    const row = await this.prisma.travelAgency.update({ where: { id: agencyId }, data: { status: input.decision, statusReason: input.reason, agreementRef: agreement, decidedBy: u.sub, decidedAt: new Date() } });
    await this.audit(u.sub, `agency_${input.decision.toLowerCase()}`, 'TravelAgency', agencyId, { reason: input.reason });
    return row;
  }

  members(agencyId: string) {
    return this.prisma.travelAgencyMember.findMany({ where: { agencyId }, orderBy: { createdAt: 'asc' } });
  }

  async setMember(u: AuthUser, agencyId: string, input: { sub: string; role: AgencyRole; name?: string; languages?: string[]; active?: boolean }) {
    const actor = await this.prisma.travelAgencyMember.findUniqueOrThrow({ where: { agencyId_sub: { agencyId, sub: u.sub } } });
    const current = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: input.sub } } });
    if ((input.role === 'OWNER' || current?.role === 'OWNER') && actor.role !== 'OWNER') throw forbidden('AGENCY_OWNER_ONLY', 'Only an owner may change owners');
    const active = input.active ?? true;
    if (current?.role === 'OWNER' && (input.role !== 'OWNER' || !active)) {
      const owners = await this.prisma.travelAgencyMember.count({ where: { agencyId, role: 'OWNER', active: true } });
      if (owners <= 1) throw conflict('AGENCY_LAST_OWNER', 'An agency keeps at least one active owner');
    }
    const data = { role: input.role, active, ...(input.name !== undefined ? { name: input.name } : {}), ...(input.languages ? { languages: input.languages } : {}) };
    const row = await this.prisma.travelAgencyMember.upsert({ where: { agencyId_sub: { agencyId, sub: input.sub } }, update: data, create: { ...data, agencyId, sub: input.sub, addedBy: u.sub } });
    await this.audit(u.sub, 'agency_member_set', 'TravelAgency', agencyId, { sub: input.sub, role: input.role, active });
    return row;
  }

  // ── clinical partner agreements ───────────────────────────────────────────

  async assertApproved(agencyId: string) {
    const a = await this.get(agencyId);
    if (a.status !== 'APPROVED' || !a.licenceValidTo || a.licenceValidTo <= new Date()) throw conflict('AGENCY_NOT_APPROVED', 'The agency is not approved with a valid licence');
    return a;
  }

  async proposeAgreement(u: AuthUser, agencyId: string, input: AgreementInput) {
    await this.assertApproved(agencyId);
    const exists = input.counterpartyKind === 'PRACTITIONER'
      ? await this.providerOwned.registryPractitioner.findUnique({ where: { id: input.counterpartyId } })
      : await this.providerOwned.registryFacility.findUnique({ where: { id: input.counterpartyId } });
    if (!exists) throw badRequest('COUNTERPARTY_NOT_REGISTERED', 'Agreements reference a registered practitioner or facility');
    const parties = input.parties ?? [];
    for (const p of parties) {
      const found = p.partyKind === 'PRACTITIONER' ? await this.providerOwned.registryPractitioner.findUnique({ where: { id: p.partyId } }) : await this.providerOwned.registryFacility.findUnique({ where: { id: p.partyId } });
      if (!found || p.partyId === input.counterpartyId) throw badRequest('COUNTERPARTY_NOT_REGISTERED', 'Every further party is a registered practitioner or facility, listed once');
    }
    const validFrom = new Date(input.validFrom);
    const validTo = input.validTo ? new Date(input.validTo) : null;
    if (validTo && validTo <= validFrom) throw badRequest('AGREEMENT_DATES_INVALID', 'validTo must be after validFrom');
    // a new version of the same agreement keeps its reference; another agency's reference is never reused
    const previous = input.agreementRef ? await this.prisma.travelAgreement.findFirst({ where: { agreementRef: input.agreementRef, agencyId }, orderBy: { version: 'desc' } }) : null;
    if (input.agreementRef && !previous) throw notFound('AGREEMENT_NOT_FOUND', 'Agreement not found');
    if (previous && (previous.counterpartyId !== input.counterpartyId || previous.counterpartyKind !== input.counterpartyKind)) throw badRequest('AGREEMENT_COUNTERPARTY_FIXED', 'A new version keeps the same counterparty');
    const row = await this.prisma.travelAgreement.create({
      data: {
        agreementRef: previous?.agreementRef ?? `agr_${randomUUID()}`, version: (previous?.version ?? 0) + 1, agencyId, counterpartyKind: input.counterpartyKind, counterpartyId: input.counterpartyId,
        coversPractitionerServices: input.counterpartyKind !== 'PRACTITIONER' && !!input.coversPractitionerServices, exclusive: !!input.exclusive, procedureIds: input.procedureIds ?? [],
        priceTermsJson: (input.priceTerms ?? {}) as J, settlementSchedule: input.settlementSchedule ?? '', cancellationPolicy: input.cancellationPolicy ?? '', validFrom, validTo, proposedBy: u.sub,
      },
    });
    if (parties.length) await this.prisma.travelAgreementParty.createMany({ data: parties.map((p) => ({ ...p, agreementId: row.id, agencyId })), skipDuplicates: true });
    await this.audit(u.sub, 'agreement_proposed', 'TravelAgreement', row.id, { agencyId });
    return row;
  }

  async agreements(agencyId: string) {
    const rows = await this.prisma.travelAgreement.findMany({ where: { agencyId }, orderBy: [{ agreementRef: 'asc' }, { version: 'desc' }], take: 300 });
    const parties = await this.prisma.travelAgreementParty.findMany({ where: { agencyId, agreementId: { in: rows.map((r) => r.id) } } });
    return rows.map((r) => ({ ...r, parties: parties.filter((p) => p.agreementId === r.id) }));
  }

  async terminateAgreement(u: AuthUser, agencyId: string, id: string, reason: string) {
    const res = await this.prisma.travelAgreement.updateMany({ where: { id, agencyId, status: { in: ['PROPOSED', 'ACTIVE'] } }, data: { status: 'TERMINATED', endedReason: reason } });
    if (!res.count) throw notFound('AGREEMENT_NOT_FOUND', 'No open agreement with that id');
    await this.audit(u.sub, 'agreement_terminated', 'TravelAgreement', id, { reason });
    // ongoing cases are untouched: termination only stops new offers and quotations
    return { id, status: 'TERMINATED' };
  }

  /**
   * One counterparty or further party decides its own part. The agreement becomes ACTIVE only when everyone accepted; one refusal rejects it.
   */
  private async decideAs(u: AuthUser, row: { id: string; proposedBy: string; agencyId: string; agreementRef: string; counterpartyId: string }, partyId: string, decision: 'ACTIVE' | 'REJECTED') {
    const member = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId: row.agencyId, sub: u.sub } } });
    if (row.proposedBy === u.sub || member) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'The counterparty decides, not the agency');
    const status = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-agreement:${row.id}`}))`;
      const current = await tx.travelAgreement.findUniqueOrThrow({ where: { id: row.id } });
      if (current.status !== 'PROPOSED') throw conflict('AGREEMENT_ALREADY_DECIDED', 'Agreement already decided');
      const main = partyId === current.counterpartyId;
      if (main) {
        if (current.decidedBy) throw conflict('AGREEMENT_ALREADY_DECIDED', 'Agreement already decided');
      } else {
        const own = await tx.travelAgreementParty.updateMany({ where: { agreementId: row.id, partyId, status: 'PROPOSED' }, data: { status: decision === 'ACTIVE' ? 'ACCEPTED' : 'REJECTED', decidedBy: u.sub, decidedAt: new Date() } });
        if (!own.count) throw conflict('AGREEMENT_ALREADY_DECIDED', 'Agreement already decided');
      }
      const waiting = await tx.travelAgreementParty.count({ where: { agreementId: row.id, status: 'PROPOSED' } });
      const mainAccepted = main ? decision === 'ACTIVE' : !!current.decidedBy;
      const next = decision === 'REJECTED' ? 'REJECTED' : mainAccepted && !waiting ? 'ACTIVE' : 'PROPOSED';
      await tx.travelAgreement.update({ where: { id: row.id }, data: { status: next, ...(main ? { decidedBy: u.sub, decidedAt: new Date() } : {}) } });
      if (next === 'ACTIVE') await tx.travelAgreement.updateMany({ where: { agreementRef: row.agreementRef, status: 'ACTIVE', id: { not: row.id } }, data: { status: 'SUPERSEDED' } });
      return next;
    });
    await this.audit(u.sub, `agreement_${decision.toLowerCase()}`, 'TravelAgreement', row.id, { partyId });
    return { id: row.id, status };
  }

  /** Agreements where this party is the counterparty or a further party. */
  private async forParty(kinds: string[], partyKind: 'PRACTITIONER' | 'FACILITY', partyId: string) {
    const extra = await this.prisma.travelAgreementParty.findMany({ where: { partyKind, partyId }, select: { agreementId: true, status: true } });
    const rows = await this.prisma.travelAgreement.findMany({ where: { OR: [{ counterpartyId: partyId, counterpartyKind: { in: kinds } }, { id: { in: extra.map((e) => e.agreementId) } }] }, orderBy: { createdAt: 'desc' }, take: 200 });
    // "PROPOSED" means "waiting for you": a party that already answered sees WAITING_OTHERS until everyone has
    return this.withAgencyNames(rows.map((r) => {
      const mineDone = r.counterpartyId === partyId ? !!r.decidedBy : extra.find((e) => e.agreementId === r.id)?.status === 'ACCEPTED';
      return r.status === 'PROPOSED' && mineDone ? { ...r, status: 'WAITING_OTHERS' } : r;
    }));
  }

  private async withAgencyNames<T extends { agencyId: string }>(rows: T[]) {
    const agencies = await this.prisma.travelAgency.findMany({ where: { id: { in: rows.map((r) => r.agencyId) } } });
    return rows.map((r) => { const a = agencies.find((x) => x.id === r.agencyId); return { ...r, agency: a ? { nameEn: a.nameEn, nameAr: a.nameAr, status: a.status } : null }; });
  }

  async facilityAgreements(u: AuthUser, facilityId: string) {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    return this.forParty(['FACILITY', 'FACILITY_GROUP'], 'FACILITY', facilityId);
  }

  private async partyRow(id: string, kinds: string[], partyKind: string, partyId: string) {
    const row = await this.prisma.travelAgreement.findUnique({ where: { id } });
    const isMain = !!row && row.counterpartyId === partyId && kinds.includes(row.counterpartyKind);
    if (!row || (!isMain && !(await this.prisma.travelAgreementParty.findFirst({ where: { agreementId: id, partyKind, partyId } })))) throw notFound('AGREEMENT_NOT_FOUND', 'Agreement not found');
    return row;
  }

  async facilityDecide(u: AuthUser, facilityId: string, id: string, decision: 'ACTIVE' | 'REJECTED') {
    await this.surgical.assertFacilityPartner(u.sub, facilityId);
    return this.decideAs(u, await this.partyRow(id, ['FACILITY', 'FACILITY_GROUP'], 'FACILITY', facilityId), facilityId, decision);
  }

  private async myPractitioner(u: AuthUser) {
    const p = await this.providerOwned.registryPractitioner.findUnique({ where: { accountSub: u.sub } });
    if (!p) throw notFound('PRACTITIONER_NOT_LINKED', 'No practitioner record is linked to this account');
    return p;
  }

  async practitionerAgreements(u: AuthUser) {
    const p = await this.myPractitioner(u);
    return this.forParty(['PRACTITIONER'], 'PRACTITIONER', p.id);
  }

  async practitionerDecide(u: AuthUser, id: string, decision: 'ACTIVE' | 'REJECTED') {
    const p = await this.myPractitioner(u);
    return this.decideAs(u, await this.partyRow(id, ['PRACTITIONER'], 'PRACTITIONER', p.id), p.id, decision);
  }
}
