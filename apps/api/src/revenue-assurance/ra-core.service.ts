import type { QuoteLine } from './ra-rules';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { EVIDENCE_CATEGORIES, FeeTerms, FeeType, SOURCE_KINDS, assertTerms, assessCompletion, liveEvidence, selectPolicy } from './ra-rules';
import { Db, assertSecondPerson, audit, coveredCaseIds, ensureRaCase, isStaff, lock, parseDate, partyRefs, record, requireParty, rule, surgicalCase } from './ra.shared';
import type * as D from './revenue-assurance.dto';

/** Layers 1, 2, 3, 6: attribution, case identity, contractual rights and multi-party completion evidence. */
/** Patient app destinations; offered as a choice, never as a clinical recommendation. */
export const PATIENT_SERVICES = ['appointments', 'records', 'passport', 'lab', 'imaging', 'pharmacy', 'dental', 'care', 'account/insurance', 'account/payments', 'notifications', 'help/cases'] as const;

@Injectable()
export class RaCoreService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Layer 2: case identity ──────────────────────────────────────────────
  async openCase(u: AuthUser, caseId: string, agencyRef?: string) {
    return this.prisma.$transaction(async (tx) => {
      const r = await ensureRaCase(tx, caseId, u.sub, agencyRef);
      await audit(tx, u.sub, 'ra.case_opened', 'RaCase', caseId, { agencyRef: r.agencyRef });
      return r;
    });
  }

  // ── Layer 1: attribution ────────────────────────────────────────────────
  current(db: Db, caseId: string) {
    return db.raAttribution.findFirst({ where: { caseId }, orderBy: { version: 'desc' } });
  }

  private async window(db: Db, c: { market: string }, source: string, orgRef: string | null, agreementKey: string | null, at: Date) {
    const rows = await db.raAttributionPolicy.findMany({ where: { market: c.market, status: 'APPROVED' } });
    const p = selectPolicy(rows, { market: c.market, partnerRef: orgRef, source, agreementKey, at });
    return p ? { policyId: p.id, windowDays: p.windowDays, windowEndsAt: new Date(at.getTime() + p.windowDays * 86_400_000) } : { policyId: null, windowDays: null, windowEndsAt: null };
  }

  async recordAttribution(u: AuthUser, caseId: string, input: D.AttributionDto) {
    const at = input.authoritativeAt ? parseDate(input.authoritativeAt, 'authoritativeAt') : new Date();
    if (at.getTime() > Date.now() + 60_000) throw badRequest('RA_FUTURE_ACQUISITION', 'authoritativeAt is in the future');
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:attr:${caseId}`);
      const c = await surgicalCase(tx, caseId);
      if (await this.current(tx, caseId)) throw conflict('RA_ATTRIBUTION_EXISTS', 'Attribution exists; use a correction request');
      if (input.source === 'AGENCY_DIRECT' && !input.originatingOrgRef) throw badRequest('RA_ORG_REQUIRED', 'agency attribution needs the agency organisation');
      await ensureRaCase(tx, caseId, u.sub, input.source === 'AGENCY_DIRECT' ? input.originatingOrgRef : undefined);
      const win = await this.window(tx, c, input.source, input.originatingOrgRef ?? null, input.agreementKey ?? null, at);
      const row = await tx.raAttribution.create({
        data: { caseId, version: 1, source: input.source, originatingOrgRef: input.originatingOrgRef, channel: input.channel, campaignRef: input.campaignRef, authoritativeAt: at, evidenceSource: input.evidenceSource, evidenceRef: input.evidenceRef, agreementKey: input.agreementKey, status: 'RECORDED', recordedBy: u.sub, ...win },
      });
      await audit(tx, u.sub, 'surgical.attribution.recorded', 'RaAttribution', caseId, { source: row.source, version: 1 });
      await record(tx, 'SurgicalAttributionRecorded', 'SurgicalCase', caseId, { caseId, version: 1 }, `${caseId}:1`);
      return row;
    });
  }

  async requestCorrection(u: AuthUser, caseId: string, input: D.CorrectionDto) {
    if (!isStaff(u)) await this.assertPartnerCase(u, caseId);
    const cur = await this.current(this.prisma, caseId);
    if (!cur) throw notFound('RA_NO_ATTRIBUTION', 'No attribution to correct');
    if (await this.prisma.raAttributionCorrection.findFirst({ where: { caseId, state: 'PENDING' } })) throw conflict('RA_CORRECTION_PENDING', 'A correction is already pending');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.raAttributionCorrection.create({ data: { caseId, fromVersion: cur.version, proposedSource: input.proposedSource, proposedOrgRef: input.proposedOrgRef, reason: input.reason, evidenceRef: input.evidenceRef, requestedBy: u.sub } });
      await audit(tx, u.sub, 'surgical.attribution.disputed', 'RaAttributionCorrection', r.id, { caseId, from: cur.source, to: input.proposedSource });
      return r;
    });
  }

  async decideCorrection(u: AuthUser, id: string, approve: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const req = await tx.raAttributionCorrection.findUnique({ where: { id } });
      if (!req) throw notFound('RA_CORRECTION_NOT_FOUND', 'Not found');
      await lock(tx, `ra:attr:${req.caseId}`);
      assertSecondPerson(req.requestedBy, u.sub);
      const done = await tx.raAttributionCorrection.updateMany({ where: { id, state: 'PENDING' }, data: { state: approve ? 'APPROVED' : 'REJECTED', decidedBy: u.sub, decidedAt: new Date() } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Already decided');
      await audit(tx, u.sub, approve ? 'surgical.attribution.corrected' : 'ra.attribution_correction_rejected', 'RaAttributionCorrection', id, { caseId: req.caseId });
      if (!approve) return { state: 'REJECTED' as const };
      const cur = (await this.current(tx, req.caseId))!;
      if (cur.version !== req.fromVersion) throw conflict('RA_STALE_CORRECTION', 'The attribution changed since this request');
      const c = await surgicalCase(tx, req.caseId);
      const win = await this.window(tx, c, req.proposedSource, req.proposedOrgRef, cur.agreementKey, cur.authoritativeAt);
      const next = await tx.raAttribution.create({
        data: { caseId: req.caseId, version: cur.version + 1, source: req.proposedSource, originatingOrgRef: req.proposedOrgRef, channel: cur.channel, campaignRef: cur.campaignRef, authoritativeAt: cur.authoritativeAt, evidenceSource: 'CORRECTION', evidenceRef: req.evidenceRef, agreementKey: cur.agreementKey, status: 'CORRECTED', reason: req.reason, recordedBy: req.requestedBy, approvedBy: u.sub, ...win },
      });
      if (req.proposedSource === 'AGENCY_DIRECT') await tx.raCase.update({ where: { caseId: req.caseId }, data: { agencyRef: req.proposedOrgRef } });
      await record(tx, 'SurgicalAttributionCorrected', 'SurgicalCase', req.caseId, { caseId: req.caseId, version: next.version }, `${req.caseId}:${next.version}`);
      return next;
    });
  }

  attributionHistory(caseId: string) {
    return this.prisma.raAttribution.findMany({ where: { caseId }, orderBy: { version: 'asc' } });
  }
  corrections(state?: string) {
    return this.prisma.raAttributionCorrection.findMany({ where: state ? { state } : {}, orderBy: { createdAt: 'desc' } });
  }

  async draftPolicy(u: AuthUser, input: D.PolicyDto) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.raAttributionPolicy.create({
        data: { market: input.market, partnerRef: input.partnerRef, serviceCategory: input.serviceCategory, caseType: input.caseType, source: input.source, agreementKey: input.agreementKey, windowDays: input.windowDays, effectiveFrom: parseDate(input.effectiveFrom, 'effectiveFrom'), effectiveTo: input.effectiveTo ? parseDate(input.effectiveTo, 'effectiveTo') : null, createdBy: u.sub },
      });
      await audit(tx, u.sub, 'ra.policy_drafted', 'RaAttributionPolicy', r.id, { windowDays: r.windowDays });
      return r;
    });
  }
  async approvePolicy(u: AuthUser, id: string, legalApprovalRef: string) {
    const r = await this.prisma.raAttributionPolicy.findUnique({ where: { id } });
    if (!r) throw notFound('RA_POLICY_NOT_FOUND', 'Not found');
    assertSecondPerson(r.createdBy, u.sub);
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raAttributionPolicy.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'APPROVED', approvedBy: u.sub, legalApprovalRef } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Not a draft');
      await audit(tx, u.sub, 'ra.policy_approved', 'RaAttributionPolicy', id, { legalApprovalRef });
      return tx.raAttributionPolicy.findUniqueOrThrow({ where: { id } });
    });
  }
  policies() {
    return this.prisma.raAttributionPolicy.findMany({ orderBy: { createdAt: 'desc' } });
  }

  // ── Existing patient exclusion (minimum evidence) ───────────────────────
  async claimExistingPatient(u: AuthUser, caseId: string, input: D.ExistingPatientDto) {
    await requireParty(this.prisma, u, input.claimantOrgRef);
    await this.assertPartnerCase(u, caseId);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.raExistingPatientClaim.create({ data: { caseId, claimantOrgRef: input.claimantOrgRef, relationshipSince: parseDate(input.relationshipSince, 'relationshipSince'), evidenceKind: input.evidenceKind, evidenceRef: input.evidenceRef, requestedBy: u.sub } });
      await audit(tx, u.sub, 'ra.existing_patient_claimed', 'RaExistingPatientClaim', r.id, { caseId });
      return r;
    });
  }
  async decideExistingPatient(u: AuthUser, id: string, approve: boolean) {
    const r = await this.prisma.raExistingPatientClaim.findUnique({ where: { id } });
    if (!r) throw notFound('RA_CLAIM_NOT_FOUND', 'Not found');
    assertSecondPerson(r.requestedBy, u.sub);
    const cur = await this.current(this.prisma, r.caseId);
    if (approve && cur && r.relationshipSince >= cur.authoritativeAt) throw badRequest('RA_RELATIONSHIP_NOT_PRIOR', 'The relationship does not predate the acquisition');
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raExistingPatientClaim.updateMany({ where: { id, state: 'PENDING' }, data: { state: approve ? 'APPROVED' : 'REJECTED', decidedBy: u.sub, decidedAt: new Date() } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Already decided');
      await audit(tx, u.sub, 'ra.existing_patient_decided', 'RaExistingPatientClaim', id, { approve });
      return tx.raExistingPatientClaim.findUniqueOrThrow({ where: { id } });
    });
  }

  // ── Layer 3: agreements ─────────────────────────────────────────────────
  async draftAgreement(u: AuthUser, input: D.RaAgreementDto) {
    const terms = input.terms as FeeTerms;
    rule(() => assertTerms(input.feeType as FeeType, terms, input.coveredSources, input.providerPartyRef, input.basisComponents ?? [], input.legalApprovalRef));
    if (input.providerPartyRef === input.payerPartyRef) throw badRequest('RA_SAME_PARTY', 'an agreement needs two parties');
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:agr:${input.agreementKey}`);
      const last = await tx.raAgreement.findFirst({ where: { agreementKey: input.agreementKey }, orderBy: { version: 'desc' } });
      if (last && (last.payerPartyRef !== input.payerPartyRef || last.providerPartyRef !== input.providerPartyRef)) throw badRequest('RA_PARTIES_FIXED', 'a new version keeps the same parties');
      const row = await tx.raAgreement.create({
        data: { agreementKey: input.agreementKey, version: (last?.version ?? 0) + 1, providerPartyRef: input.providerPartyRef, payerPartyRef: input.payerPartyRef, partnerKind: input.partnerKind, market: input.market, currency: input.currency, feeType: input.feeType, coveredSources: input.coveredSources, coveredProcedures: input.coveredProcedures ?? [], basisComponents: input.basisComponents ?? [], terms: input.terms as Prisma.InputJsonValue, signedDocumentRef: input.signedDocumentRef, signedDocumentHash: input.signedDocumentHash, legalApprovalRef: input.legalApprovalRef, effectiveFrom: parseDate(input.effectiveFrom, 'effectiveFrom'), effectiveTo: input.effectiveTo ? parseDate(input.effectiveTo, 'effectiveTo') : null, createdBy: u.sub },
      });
      await audit(tx, u.sub, 'ra.agreement_drafted', 'RaAgreement', row.id, { agreementKey: row.agreementKey, version: row.version });
      return row;
    });
  }
  async approveAgreement(u: AuthUser, id: string) {
    const a = await this.prisma.raAgreement.findUnique({ where: { id } });
    if (!a) throw notFound('RA_AGREEMENT_NOT_FOUND', 'Not found');
    assertSecondPerson(a.createdBy, u.sub);
    // a revision can never reach back over obligations already formed under the earlier version
    if (a.version > 1 && a.effectiveFrom.getTime() < Date.now() - 60_000) throw badRequest('RA_BACKDATED_REVISION', 'a revised agreement cannot take effect in the past');
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raAgreement.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'APPROVED', approvedBy: u.sub } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Not a draft');
      await audit(tx, u.sub, 'ra.agreement_approved', 'RaAgreement', id, { agreementKey: a.agreementKey, version: a.version });
      return tx.raAgreement.findUniqueOrThrow({ where: { id } });
    });
  }
  async terminateAgreement(u: AuthUser, id: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raAgreement.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'TERMINATED', effectiveTo: new Date() } });
      if (!done.count) throw conflict('RA_NOT_ACTIVE', 'Not an approved agreement');
      await audit(tx, u.sub, 'ra.agreement_terminated', 'RaAgreement', id, { reason });
      return { id, status: 'TERMINATED' };
    });
  }
  agreements(partyRef?: string) {
    return this.prisma.raAgreement.findMany({ where: partyRef ? { OR: [{ payerPartyRef: partyRef }, { providerPartyRef: partyRef }] } : {}, orderBy: [{ agreementKey: 'asc' }, { version: 'desc' }] });
  }

  // ── Layer 6: completion evidence ────────────────────────────────────────
  private async assertPartnerCase(u: AuthUser, caseId: string): Promise<{ partyRef: string; kind: 'HOSPITAL' | 'AGENCY' }> {
    const refs = await partyRefs(this.prisma, u.sub);
    for (const [list, kind] of [[refs.facility, 'HOSPITAL'], [refs.agency, 'AGENCY']] as const) {
      for (const partyRef of list) if ((await coveredCaseIds(this.prisma, partyRef, kind)).includes(caseId)) return { partyRef, kind };
    }
    // one answer for "not yours" and "does not exist": a partner cannot probe for cases
    throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
  }

  private async addEvidence(actorSub: string, caseId: string, input: D.RaEvidenceDto, sourceKind: string, sourceOrgRef: string | null) {
    if (!(EVIDENCE_CATEGORIES as readonly string[]).includes(input.category) || !(SOURCE_KINDS as readonly string[]).includes(sourceKind)) throw badRequest('RA_EVIDENCE_INVALID', 'unknown category or source');
    const occurredAt = parseDate(input.occurredAt, 'occurredAt');
    if (input.supersedesId) {
      const prev = await this.prisma.raEvidence.findUnique({ where: { id: input.supersedesId } });
      if (!prev || prev.caseId !== caseId || prev.sourceOrgRef !== sourceOrgRef || prev.sourceKind !== sourceKind) throw forbidden('RA_EVIDENCE_NOT_YOURS', 'only the same source can supersede its own evidence');
    }
    return this.prisma.$transaction(async (tx) => {
      await ensureRaCase(tx, caseId, actorSub);
      const row = await tx.raEvidence.create({ data: { caseId, category: input.category, sourceKind, sourceOrgRef, originRef: input.originRef, claim: input.claim ?? 'OCCURRED', occurredAt, evidenceRef: input.evidenceRef, supersedesId: input.supersedesId, revoked: input.revoked ?? false, actorSub } });
      await audit(tx, actorSub, 'surgical.completion.reported', 'RaEvidence', row.id, { caseId, category: row.category, sourceKind, claim: row.claim });
      return row;
    });
  }

  /** Staff record evidence from a system source (booking system, HIS export, financial record, payment event). */
  staffEvidence(u: AuthUser, caseId: string, input: D.RaEvidenceDto) {
    return this.addEvidence(u.sub, caseId, input, input.sourceKind ?? 'FINANCIAL_RECORD', input.sourceOrgRef ?? null);
  }
  async partnerEvidence(u: AuthUser, caseId: string, input: D.RaEvidenceDto) {
    const { partyRef, kind } = await this.assertPartnerCase(u, caseId);
    return this.addEvidence(u.sub, caseId, input, kind === 'HOSPITAL' ? 'HOSPITAL' : 'AGENCY', partyRef);
  }
  async clinicianEvidence(u: AuthUser, caseId: string, input: D.RaEvidenceDto) {
    const c = await surgicalCase(this.prisma, caseId);
    if (c.clinicianRef !== u.sub) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    return this.addEvidence(u.sub, caseId, input, 'SURGEON', c.facilityRef);
  }
  /** Layer 12: optional, never required for care. A patient answer is a report: on its own it creates no liability. */
  async patientConfirmation(u: AuthUser, caseId: string, input: D.PatientConfirmationDto) {
    const c = await surgicalCase(this.prisma, caseId);
    if (c.patientSub !== u.sub) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    const row = await this.addEvidence(u.sub, caseId, { category: input.category, occurredAt: new Date().toISOString(), originRef: `patient:${caseId}`, evidenceRef: `patient-answer:${caseId}`, claim: input.provided ? 'OCCURRED' : 'DID_NOT_OCCUR' }, 'PATIENT', null);
    return { id: row.id, recorded: true, needsAssistance: input.needsAssistance ?? false };
  }

  /** The patient's own view of their payments on this case. No commercial terms, no partner data. */
  async patientPaymentRecord(u: AuthUser, caseId: string) {
    const c = await surgicalCase(this.prisma, caseId);
    if (c.patientSub !== u.sub) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    const [entries, direct, q] = await Promise.all([
      this.prisma.surgicalPaymentEntry.findMany({ where: { caseId }, orderBy: { at: 'asc' }, select: { kind: true, amountMinor: true, currency: true, at: true } }),
      this.prisma.raDirectPayment.findMany({ where: { caseId }, orderBy: { paidOn: 'asc' }, select: { id: true, partyKind: true, amountMinor: true, currency: true, paidOn: true, method: true, state: true, patientAnswer: true } }),
      this.prisma.surgicalQuotation.findFirst({ where: { caseId, status: 'ACCEPTED' }, orderBy: { revision: 'desc' }, select: { patientPayableMinor: true, currency: true, quotationId: true } }),
    ]);
    return { caseId, acceptedQuotation: q, payments: entries, directPayments: direct };
  }

  /**
   * Layer 12: what the patient gets by keeping the journey here. Facts the patient is already entitled to, and the services they may
   * choose to open. Nothing is recommended and no commercial term is included.
   */
  async patientJourney(u: AuthUser, caseId: string) {
    const c = await surgicalCase(this.prisma, caseId);
    if (c.patientSub !== u.sub) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    const [q, reservations, answers] = await Promise.all([
      this.prisma.surgicalQuotation.findFirst({ where: { caseId, status: 'ACCEPTED' }, orderBy: { revision: 'desc' }, select: { linesJson: true, currency: true, patientPayableMinor: true } }),
      this.prisma.surgicalTravelReservation.findMany({ where: { caseId }, select: { id: true, kind: true, status: true, startsAt: true } }),
      this.prisma.raEvidence.count({ where: { caseId, sourceKind: 'PATIENT' } }),
    ]);
    const lines = (q?.linesJson ?? []) as unknown as QuoteLine[];
    return {
      caseId,
      coordinatorAssigned: !!c.coordinatorRef,
      package: q ? { currency: q.currency, patientPayableMinor: q.patientPayableMinor, lines: lines.map((l) => ({ item: l.componentId, kind: l.kind ?? null, quantity: l.quantity, inclusion: l.inclusion ?? 'INCLUDED' })) } : null,
      travel: reservations,
      confirmationRecorded: answers > 0,
      services: PATIENT_SERVICES,
    };
  }

  // ── Direct payments to a partner (S-077/078): reported, answered by the patient, verified by staff. No ledger posting ──
  async reportDirectPayment(u: AuthUser, caseId: string, input: D.DirectPaymentDto) {
    const { partyRef, kind } = await this.assertPartnerCase(u, caseId);
    const paidOn = parseDate(input.paidOn, 'paidOn');
    if (paidOn.getTime() > Date.now() + 60_000) throw badRequest('RA_FUTURE_PAYMENT', 'paidOn is in the future');
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:direct:${partyRef}:${input.reference}`);
      const prior = await tx.raDirectPayment.findUnique({ where: { partyRef_reference: { partyRef, reference: input.reference } } });
      if (prior) {
        if (prior.caseId !== caseId || prior.amountMinor !== input.amountMinor || prior.currency !== input.currency) throw conflict('RA_CONFLICTING_REPLAY', 'This reference was already recorded differently');
        return prior;
      }
      await ensureRaCase(tx, caseId, u.sub);
      const row = await tx.raDirectPayment.create({ data: { caseId, partyRef, partyKind: kind, amountMinor: input.amountMinor, currency: input.currency, method: input.method, reference: input.reference, paidOn, reportedBy: u.sub } });
      await audit(tx, u.sub, 'surgical.direct_payment.reported', 'RaDirectPayment', row.id, { caseId, amountMinor: row.amountMinor, currency: row.currency });
      return row;
    });
  }

  async answerDirectPayment(u: AuthUser, caseId: string, id: string, confirmed: boolean) {
    const c = await surgicalCase(this.prisma, caseId);
    if (c.patientSub !== u.sub) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raDirectPayment.updateMany({ where: { id, caseId, patientAnswer: null, state: 'REPORTED' }, data: { patientAnswer: confirmed ? 'CONFIRMED' : 'DENIED' } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Nothing to answer');
      await audit(tx, u.sub, 'surgical.direct_payment.answered', 'RaDirectPayment', id, { confirmed });
      return { id, patientAnswer: confirmed ? 'CONFIRMED' : 'DENIED' };
    });
  }

  async decideDirectPayment(u: AuthUser, id: string, approve: boolean) {
    const r = await this.prisma.raDirectPayment.findUnique({ where: { id } });
    if (!r) throw notFound('RA_PAYMENT_NOT_FOUND', 'Not found');
    assertSecondPerson(r.reportedBy, u.sub);
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raDirectPayment.updateMany({ where: { id, state: 'REPORTED' }, data: { state: approve ? 'VERIFIED' : 'REJECTED', decidedBy: u.sub, decidedAt: new Date() } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Already decided');
      await audit(tx, u.sub, 'surgical.direct_payment.decided', 'RaDirectPayment', id, { approve, patientAnswer: r.patientAnswer });
      return { id, state: approve ? 'VERIFIED' : 'REJECTED' };
    });
  }

  directPayments(state?: string) {
    return this.prisma.raDirectPayment.findMany({ where: state ? { state } : {}, orderBy: { createdAt: 'desc' } });
  }

  async caseEvidence(caseId: string) {
    const rows = await this.prisma.raEvidence.findMany({ where: { caseId }, orderBy: { createdAt: 'asc' } });
    return { items: rows, live: liveEvidence(rows).map((r) => r.id), procedure: assessCompletion(rows) };
  }

  // ── Partner access (ops) ────────────────────────────────────────────────
  async grantAgencyAccess(u: AuthUser, input: D.AccessDto) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.surgicalActorScope.upsert({ where: { sub_kind_ref: { sub: input.sub, kind: 'AGENCY', ref: input.agencyRef } }, create: { sub: input.sub, kind: 'AGENCY', ref: input.agencyRef, grantedBy: u.sub, active: input.active ?? true }, update: { active: input.active ?? true, grantedBy: u.sub } });
      await audit(tx, u.sub, 'ra.agency_access_granted', 'SurgicalActorScope', r.id, { agencyRef: input.agencyRef, active: r.active });
      return r;
    });
  }
}
