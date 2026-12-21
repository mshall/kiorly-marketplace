import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@kiorly/prisma-client';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { SurgicalCareService } from '../surgical-care/surgical-care-public';
import { AgencyService } from './agency.service';
import { normalizeContact, sha256 } from './medical-travel.rules';
import { MARKETPLACE_MODES } from './package.service';
import { RouteService, type Pair } from './route.service';

type J = Prisma.InputJsonValue;
export interface QuoteLine { description: string; kind: string; responsibleKind: string; quantity: number; unitPriceMinor: number; taxMinor?: number }
export interface QuoteInput extends Pair { currency: string; lines: QuoteLine[]; validUntil: string; cancellationTerms: string; refundTerms: string; amendmentReason?: string }

/** Patient requests to agencies, versioned agency quotations and acceptance, plus the agency's private CRM. */
@Injectable()
export class InquiryService {
  constructor(private readonly prisma: PrismaService, private readonly agencies: AgencyService, private readonly route: RouteService, private readonly surgical: SurgicalCareService) {}

  private audit(actor: string, action: string, resourceId: string, metadata: Record<string, unknown> = {}) {
    return this.prisma.auditLog.create({ data: { actor, action: `medical_travel.${action}`, resource: 'TravelInquiry', resourceId, metadata: metadata as J } });
  }

  // ── patient ───────────────────────────────────────────────────────────────

  /** One inquiry per agency, so each agency sees only its own and every quotation stays separate. */
  async request(u: AuthUser, input: { agencyIds: string[]; procedureId: string; packageId?: string; market?: string; sourceCountry: string; language?: string }) {
    const market = input.market ?? 'EG';
    const agencyIds = [...new Set(input.agencyIds)];
    if (input.packageId && agencyIds.length !== 1) throw badRequest('PACKAGE_ONE_AGENCY', 'A package inquiry goes to the agency that published it');
    const procedure = await this.prisma.surgicalProcedure.findUnique({ where: { procedureId: input.procedureId } });
    if (!procedure || procedure.publicationStatus !== 'PUBLISHED' || !procedure.marketsEnabled.includes(market)) throw badRequest('PROCEDURE_NOT_PUBLISHED', 'Procedure is not discoverable in this market');
    for (const id of agencyIds) {
      const a = await this.agencies.assertApproved(id);
      if (!MARKETPLACE_MODES.has(a.operatingMode)) throw conflict('AGENCY_NOT_AVAILABLE', 'This company does not accept marketplace requests');
    }
    if (input.packageId && !(await this.prisma.travelPackage.findFirst({ where: { id: input.packageId, agencyId: agencyIds[0], status: 'PUBLISHED', procedureId: input.procedureId } }))) throw notFound('PACKAGE_NOT_FOUND', 'Package not found');
    const groupRef = `grp_${randomUUID()}`;
    const rows = await this.prisma.$transaction(agencyIds.map((agencyId) => this.prisma.travelInquiry.create({
      data: { agencyId, origin: 'KIORLY_MARKETPLACE', patientSub: u.sub, packageId: input.packageId, procedureId: input.procedureId, market, sourceCountry: input.sourceCountry, language: input.language ?? 'en', groupRef },
    })));
    for (const r of rows) await this.audit(u.sub, 'inquiry_created', r.id, { agencyId: r.agencyId, origin: r.origin });
    return rows;
  }

  async mine(u: AuthUser) {
    const rows = await this.prisma.travelInquiry.findMany({ where: { patientSub: u.sub }, orderBy: { createdAt: 'desc' }, take: 100 });
    const [agencies, quotations] = await Promise.all([
      this.prisma.travelAgency.findMany({ where: { id: { in: rows.map((r) => r.agencyId) } } }),
      this.prisma.travelQuotation.findMany({ where: { inquiryId: { in: rows.map((r) => r.id) } }, orderBy: { revision: 'desc' } }),
    ]);
    return rows.map(({ coordinatorSub: _c, leadId: _l, ...r }) => {
      const a = agencies.find((x) => x.id === r.agencyId)!;
      return { ...r, agency: { id: a.id, nameEn: a.nameEn, nameAr: a.nameAr }, quotations: quotations.filter((q) => q.inquiryId === r.id).map(({ issuedBy: _i, ...q }) => q) };
    });
  }

  /** The patient may leave any agency at any time; care already in progress is not touched. */
  async cancel(u: AuthUser, inquiryId: string) {
    const res = await this.prisma.travelInquiry.updateMany({ where: { id: inquiryId, patientSub: u.sub, status: { in: ['OPEN', 'QUOTED'] } }, data: { status: 'CANCELLED' } });
    if (!res.count) throw notFound('INQUIRY_NOT_FOUND', 'No open inquiry with that id');
    await this.prisma.travelQuotation.updateMany({ where: { inquiryId, status: 'ISSUED' }, data: { status: 'WITHDRAWN' } });
    await this.audit(u.sub, 'inquiry_cancelled', inquiryId);
    return { id: inquiryId, status: 'CANCELLED' };
  }

  /** The patient turns an offer down; the request reopens so the company may send a new revision. */
  async reject(u: AuthUser, quotationId: string) {
    const q = await this.prisma.travelQuotation.findUnique({ where: { id: quotationId } });
    const inquiry = q ? await this.prisma.travelInquiry.findUnique({ where: { id: q.inquiryId } }) : null;
    if (!q || !inquiry || inquiry.patientSub !== u.sub) throw notFound('QUOTATION_NOT_FOUND', 'Quotation not found');
    if (q.status === 'REJECTED') return { quotationId, status: 'REJECTED' };
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-accept:${inquiry.id}`}))`;
      const res = await tx.travelQuotation.updateMany({ where: { id: quotationId, status: 'ISSUED' }, data: { status: 'REJECTED' } });
      if (!res.count) throw conflict('QUOTATION_NOT_ISSUED', 'Only an open offer can be declined');
      await tx.travelInquiry.updateMany({ where: { id: inquiry.id, status: 'QUOTED' }, data: { status: 'OPEN' } });
    });
    await this.audit(u.sub, 'quotation_rejected', inquiry.id, { quotationId, agencyId: inquiry.agencyId });
    return { quotationId, status: 'REJECTED' };
  }

  async accept(u: AuthUser, quotationId: string) {
    const q = await this.prisma.travelQuotation.findUnique({ where: { id: quotationId } });
    const inquiry = q ? await this.prisma.travelInquiry.findUnique({ where: { id: q.inquiryId } }) : null;
    if (!q || !inquiry || inquiry.patientSub !== u.sub) throw notFound('QUOTATION_NOT_FOUND', 'Quotation not found');
    if (q.status === 'ACCEPTED' && q.acceptedBy === u.sub) {
      // the first call claims before the case exists: a retry in that window must not be told it succeeded without a case
      if (!inquiry.surgicalCaseId) throw conflict('QUOTATION_ACCEPT_IN_PROGRESS', 'Acceptance is still being processed; retry');
      return { quotationId, surgicalCaseId: inquiry.surgicalCaseId, idempotent: true };
    }
    if (q.status !== 'ISSUED') throw conflict('QUOTATION_NOT_ISSUED', `Quotation is ${q.status}`);
    if (q.validUntil <= new Date()) throw conflict('QUOTATION_EXPIRED', 'Quotation validity ended');
    if (this.hash(q) !== q.quoteHash) throw conflict('QUOTATION_INTEGRITY_FAILED', 'Quotation content does not match what was issued');
    const agency = await this.agencies.assertApproved(inquiry.agencyId);
    await this.route.assertSellable(inquiry.agencyId, q, inquiry.procedureId, inquiry.market);

    // claim first (one winner), then create the clinical case; release the claim if the case cannot be opened
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-accept:${inquiry.id}`}))`;
      const res = await tx.travelQuotation.updateMany({ where: { id: quotationId, status: 'ISSUED' }, data: { status: 'ACCEPTED', acceptedBy: u.sub, acceptedAt: new Date() } });
      const claimed = await tx.travelInquiry.updateMany({ where: { id: inquiry.id, status: 'QUOTED' }, data: { status: 'ACCEPTED' } });
      if (!res.count || !claimed.count) throw conflict('QUOTATION_STATE_CHANGED', 'Quotation changed concurrently; retry');
    });
    // if anything below fails, remove the half-made case and release the claim, so the patient can try again
    let caseId = '';
    try {
      const created = await this.surgical.createInquiry(u, { market: inquiry.market, procedureId: inquiry.procedureId, operatingModel: inquiry.sourceCountry === inquiry.market ? 'DOMESTIC_ASSISTED' : 'INTERNATIONAL_TRAVEL', preferredLanguage: inquiry.language === 'ar' ? 'ar' : 'en' });
      caseId = created.id;
      const person = await this.prisma.patientProfile.findUnique({ where: { sub: u.sub } });
      await this.prisma.$transaction([
        this.prisma.travelInquiry.update({ where: { id: inquiry.id }, data: { surgicalCaseId: caseId, practitionerId: q.practitionerId, facilityId: q.facilityId } }),
        // the hospital still has to confirm: an accepted package is not a facility reservation or a surgical acceptance
        this.prisma.surgicalBookingRequest.create({ data: { caseId, patientSub: u.sub, facilityId: q.facilityId, practitionerId: q.practitionerId, procedureId: inquiry.procedureId } }),
        this.prisma.travelTrip.create({ data: { agencyId: inquiry.agencyId, reference: `TRP-${caseId.slice(-8).toUpperCase()}`, inquiryId: inquiry.id, surgicalCaseId: caseId, patientSub: u.sub, travellerName: person?.nameEn ?? u.name ?? 'Traveller', language: inquiry.language, coordinatorSub: inquiry.coordinatorSub, createdBy: u.sub } }),
      ]);
    } catch (e) {
      if (caseId) await this.surgical.discardUnusedCase(caseId, u.sub);
      await this.prisma.$transaction([
        this.prisma.travelQuotation.update({ where: { id: quotationId }, data: { status: 'ISSUED', acceptedBy: null, acceptedAt: null } }),
        this.prisma.travelInquiry.update({ where: { id: inquiry.id }, data: { status: 'QUOTED' } }),
      ]);
      throw e;
    }
    await this.audit(u.sub, 'quotation_accepted', inquiry.id, { quotationId, hash: q.quoteHash, caseId, agencyId: agency.id });
    return { quotationId, surgicalCaseId: caseId, idempotent: false };
  }

  // ── agency side ───────────────────────────────────────────────────────────

  private async own(agencyId: string, id: string) {
    const row = await this.prisma.travelInquiry.findFirst({ where: { id, agencyId } });
    if (!row) throw notFound('INQUIRY_NOT_FOUND', 'Inquiry not found');
    return row;
  }

  async inbox(agencyId: string) {
    const rows = await this.prisma.travelInquiry.findMany({ where: { agencyId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const [people, quotes] = await Promise.all([
      this.prisma.patientProfile.findMany({ where: { sub: { in: rows.map((r) => r.patientSub!).filter(Boolean) } }, select: { sub: true, nameEn: true } }),
      this.prisma.travelQuotation.findMany({ where: { agencyId, inquiryId: { in: rows.map((r) => r.id) } }, orderBy: { revision: 'desc' } }),
    ]);
    // the agency gets the name of the person who asked, never their account id or any clinical record
    return rows.map(({ patientSub, ...r }) => ({ ...r, patientName: people.find((p) => p.sub === patientSub)?.nameEn ?? null, quotations: quotes.filter((q) => q.inquiryId === r.id) }));
  }

  async assign(agencyId: string, id: string, coordinatorSub: string) {
    await this.own(agencyId, id);
    const m = await this.prisma.travelAgencyMember.findUnique({ where: { agencyId_sub: { agencyId, sub: coordinatorSub } } });
    if (!m?.active || m.role === 'DRIVER') throw badRequest('COORDINATOR_NOT_MEMBER', 'The coordinator must be an active office member of the agency');
    return this.prisma.travelInquiry.update({ where: { id }, data: { coordinatorSub } });
  }

  private hash(q: { inquiryId: string; revision: number; currency: string; linesJson: unknown; totalMinor: number; practitionerId: string; facilityId: string; validUntil: Date; cancellationTerms: string; refundTerms: string }) {
    return sha256({ inquiryId: q.inquiryId, revision: q.revision, currency: q.currency, lines: q.linesJson, totalMinor: q.totalMinor, practitionerId: q.practitionerId, facilityId: q.facilityId, validUntil: q.validUntil.toISOString(), cancellationTerms: q.cancellationTerms, refundTerms: q.refundTerms });
  }

  async quote(u: AuthUser, agencyId: string, inquiryId: string, input: QuoteInput) {
    const inquiry = await this.own(agencyId, inquiryId);
    if (!['OPEN', 'QUOTED'].includes(inquiry.status)) throw conflict('INQUIRY_NOT_OPEN', `Inquiry is ${inquiry.status}`);
    await this.agencies.assertApproved(agencyId);
    await this.route.assertSellable(agencyId, input, inquiry.procedureId, inquiry.market);
    const validUntil = new Date(input.validUntil);
    if (!(validUntil > new Date())) throw badRequest('QUOTATION_VALIDITY_PAST', 'validUntil must be in the future');
    const lines = input.lines.map((l) => ({ description: l.description, kind: l.kind, responsibleKind: l.responsibleKind, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, taxMinor: l.taxMinor ?? 0 }));
    const totalMinor = lines.reduce((s, l) => s + l.quantity * l.unitPriceMinor + l.taxMinor, 0);
    if (totalMinor <= 0) throw badRequest('QUOTATION_EMPTY', 'A quotation needs priced lines');
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`travel-accept:${inquiryId}`}))`;
      const previous = await tx.travelQuotation.findFirst({ where: { inquiryId }, orderBy: { revision: 'desc' } });
      const moved = await tx.travelInquiry.updateMany({ where: { id: inquiryId, status: { in: ['OPEN', 'QUOTED'] } }, data: { status: 'QUOTED' } });
      if (!moved.count) throw conflict('INQUIRY_NOT_OPEN', 'The inquiry changed; reload');
      await tx.travelQuotation.updateMany({ where: { inquiryId, status: 'ISSUED' }, data: { status: 'WITHDRAWN' } });
      const base = { inquiryId, agencyId, revision: (previous?.revision ?? 0) + 1, currency: input.currency, linesJson: lines as unknown as J, totalMinor, practitionerId: input.practitionerId, facilityId: input.facilityId, validUntil, cancellationTerms: input.cancellationTerms, refundTerms: input.refundTerms };
      return tx.travelQuotation.create({ data: { ...base, amendmentReason: input.amendmentReason ?? null, quoteHash: this.hash({ ...base, linesJson: lines }), issuedBy: u.sub } });
    });
    await this.audit(u.sub, 'quotation_issued', inquiryId, { quotationId: row.id, revision: row.revision });
    return row;
  }

  // ── private CRM ───────────────────────────────────────────────────────────

  private async lead(agencyId: string, id: string) {
    const row = await this.prisma.travelLead.findFirst({ where: { id, agencyId } });
    if (!row) throw notFound('LEAD_NOT_FOUND', 'Lead not found');
    return row;
  }

  private async duplicatesOf(agencyId: string, contactKey: string | null, except?: string) {
    if (!contactKey) return [];
    return this.prisma.travelLead.findMany({ where: { agencyId, contactKey, ...(except ? { id: { not: except } } : {}) }, select: { id: true, name: true, status: true } });
  }

  async createLead(u: AuthUser, agencyId: string, input: { name: string; phone?: string; email?: string; source?: string; referralSource?: string; language?: string; preferredChannel?: string }) {
    const contactKey = normalizeContact(input.phone, input.email);
    const row = await this.prisma.travelLead.create({ data: { ...input, agencyId, contactKey, createdBy: u.sub } });
    return { ...row, possibleDuplicates: await this.duplicatesOf(agencyId, contactKey, row.id) };
  }

  async updateLead(u: AuthUser, agencyId: string, id: string, input: { status?: string; coordinatorSub?: string; lostReason?: string; qualification?: string; preferredChannel?: string }) {
    const row = await this.lead(agencyId, id);
    if (input.status === 'LOST' && !input.lostReason && !row.lostReason) throw badRequest('LOST_REASON_REQUIRED', 'Say why the opportunity was lost');
    const next = await this.prisma.travelLead.update({ where: { id }, data: input });
    if (input.status && input.status !== row.status) await this.prisma.travelLeadActivity.create({ data: { agencyId, leadId: id, kind: 'STATUS', note: `${row.status} -> ${input.status}`, actorSub: u.sub } });
    return next;
  }

  async leads(agencyId: string, status?: string) {
    const [rows, funnel] = await Promise.all([
      this.prisma.travelLead.findMany({ where: { agencyId, ...(status ? { status } : {}) }, orderBy: { updatedAt: 'desc' }, take: 300 }),
      this.prisma.travelLead.groupBy({ by: ['status'], where: { agencyId }, _count: { _all: true } }),
    ]);
    return { leads: rows, funnel: Object.fromEntries(funnel.map((f) => [f.status, f._count._all])) };
  }

  async leadDetail(agencyId: string, id: string) {
    const row = await this.lead(agencyId, id);
    const [activities, trips, possibleDuplicates] = await Promise.all([
      this.prisma.travelLeadActivity.findMany({ where: { agencyId, leadId: id }, orderBy: { createdAt: 'desc' }, take: 200 }),
      this.prisma.travelTrip.findMany({ where: { agencyId, leadId: id } }),
      this.duplicatesOf(agencyId, row.contactKey, id),
    ]);
    return { ...row, activities, trips, possibleDuplicates };
  }

  async addActivity(u: AuthUser, agencyId: string, leadId: string, input: { kind: string; note?: string; dueAt?: string }) {
    await this.lead(agencyId, leadId);
    return this.prisma.travelLeadActivity.create({ data: { agencyId, leadId, kind: input.kind, note: input.note ?? '', dueAt: input.dueAt ? new Date(input.dueAt) : null, actorSub: u.sub } });
  }

  async completeActivity(agencyId: string, id: string) {
    const res = await this.prisma.travelLeadActivity.updateMany({ where: { id, agencyId, doneAt: null }, data: { doneAt: new Date() } });
    if (!res.count) throw notFound('ACTIVITY_NOT_FOUND', 'No open task with that id');
    return { id, done: true };
  }
}
