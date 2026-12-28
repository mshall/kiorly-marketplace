import { OrganizationRegistryService } from '@kiorly/platform/organization-registry/organization-registry-public';
import { AuditReads, auditReadsFor, type AuditReadPort } from '../marketplace-audit/marketplace-audit-public';
import { AiGatewayService } from '../ai-gateway/ai-gateway-public';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import type { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { marketZone, zoneOffsetMinutes } from '@kiorly/platform/common/market-time';
import { FeeTerms, Finding, assessCompletion, confirmsCompletion, detectCase, leakageMetrics, liveEvidence, detectionQuality, partnerPatterns, ADVISOR_STEPS, reviewQueue, recurringWeaknesses, partnerRisk } from './ra-rules';
import { agreementTerms, applicableAgreements, entitlementFor, isCancelled, loadCase, missingReports } from './ra-dossier';
import { assertSecondPerson, audit, coveredCaseIds, lock, parseDate, partyRefs, record, requireParty } from './ra.shared';
import type * as D from './revenue-assurance.dto';

/** Forward-only investigation workflow (programme §76); CLOSED can be reopened when material evidence appears. */
export const INVESTIGATION_FLOW = ['DETECTED', 'EVIDENCE_COLLECTION', 'ASSIGNED', 'ENTITLEMENT_REVIEW', 'PARTIES_CONTACTED', 'EXPLANATION_RECEIVED', 'ASSESSED', 'RESOLUTION_PROPOSED', 'APPROVED', 'CORRECTION_EXECUTED', 'OUTCOME_VERIFIED', 'CLOSED'] as const;
export const TAXONOMY = ['MISSING_ATTRIBUTION', 'MISSING_COMPLETION_REPORT', 'MISSING_INVOICE', 'UNDERREPORTED_INVOICE', 'MISSING_FEE_POSTING', 'MISSING_PAYMENT_ALLOCATION', 'INCORRECT_FEE_CALCULATION', 'UNAUTHORIZED_DISCOUNT', 'DUPLICATE_FEE', 'DELAYED_SETTLEMENT', 'DISPUTED_ENTITLEMENT', 'CONFIRMED_CIRCUMVENTION', 'UNEXPLAINED_DISCREPANCY', 'LEGITIMATE_CANCELLATION', 'EXISTING_PATIENT_EXCLUSION', 'APPROVED_WAIVER', 'REFUND_RELATED_ADJUSTMENT'] as const;
export const DISPUTE_KINDS = ['ATTRIBUTION', 'EXISTING_PATIENT', 'SERVICE_COMPLETION', 'QUOTATION', 'FEE_CALCULATION', 'REFUND', 'SETTLEMENT', 'CONTRACT_INTERPRETATION'] as const;
export const REMEDY_KINDS = ['PAYMENT_REMINDER', 'CORRECTIVE_INVOICE', 'CONTRACT_ADJUSTMENT', 'PAYMENT_PLAN', 'SETTLEMENT_OFFSET', 'COMMERCIAL_WARNING', 'SUSPEND_NEW_CASES', 'TERMINATION'] as const;
/** Review deadline used when the agreement sets none. */
export const DEFAULT_DISPUTE_REVIEW_DAYS = 14;
const OPEN_DISPUTE = ['OPEN', 'UNDER_REVIEW', 'ESCALATED'];

/** Layers 9, 10, 11 and the operations workspace: detection, investigations, disputes, remedies and measurement. */
@Injectable()
export class RaOversightService {
  constructor(private readonly registry: OrganizationRegistryService, private readonly ai: AiGatewayService, private readonly prisma: PrismaService, @Optional() @Inject(SVC.organizationRegistry) private readonly registryHandle?: { resolveMapping(type: string, product: string, localId: string, sourceOrgRef?: string): Promise<string | null> }, @Optional() private readonly auditRd?: AuditReads) {} // DEFECT-18: the registry records are provider-owned; the trace reads the mapping through the handle
  private get reads(): AuditReadPort { return auditReadsFor(this.prisma, this.auditRd); }

  // ── Layer 9: detection ──────────────────────────────────────────────────
  async findingsFor(caseId: string, now = new Date()): Promise<Finding[]> {
    const d = await loadCase(this.prisma, caseId, this.reads);
    if (!d) return [];
    const agreements = await applicableAgreements(this.prisma, d);
    const posted = new Set(d.fees.map((f) => f.agreementKey));
    const missingFees = agreements.filter((a) => !posted.has(a.agreementKey)).flatMap((a) => {
      const e = entitlementFor(d, agreementTerms(a));
      return e.status === 'ELIGIBLE' ? [{ agreementKey: a.agreementKey, amountMinor: e.amountMinor, currency: e.currency }] : [];
    });
    const snaps = d.fees.length ? await this.prisma.raContractSnapshot.findMany({ where: { id: { in: d.fees.map((f) => f.snapshotId) } } }) : [];
    const miscalculatedFees = d.fees.filter((f) => !['REVERSED', 'WAIVED', 'WRITTEN_OFF'].includes(f.state)).flatMap<{ feeId: string; postedMinor: number; derivedMinor: number | null; reason: string; currency: string }>((f) => {
      const s = snaps.find((x) => x.id === f.snapshotId)!;
      const e = entitlementFor(d, agreementTerms(s.terms as unknown as Parameters<typeof agreementTerms>[0]));
      if (e.status === 'ELIGIBLE') return e.amountMinor === f.amountMinor ? [] : [{ feeId: f.id, postedMinor: f.amountMinor, derivedMinor: e.amountMinor, reason: 'AMOUNT_CHANGED', currency: f.currency }];
      return [{ feeId: f.id, postedMinor: f.amountMinor, derivedMinor: null, reason: e.reason, currency: f.currency }];
    });
    const events = d.fees.length ? await this.prisma.raFeeEvent.findMany({ where: { feeId: { in: d.fees.map((f) => f.id) }, kind: 'COLLECTED' } }) : [];
    const refs = events.map((e) => e.evidenceRef);
    const acceptedPayable = d.accepted;
    const first = d.attributions[0];
    const facilities = d.facilityAudit.filter((a) => first && a.createdAt > first.createdAt).map((a) => (a.metadata as { facilityRef?: string } | null)?.facilityRef);
    const facilityBefore = [...d.facilityAudit].reverse().find((a) => first && a.createdAt <= first.createdAt);
    const before = (facilityBefore?.metadata as { facilityRef?: string } | null)?.facilityRef;
    const payment = (d.c.domainStates as { payment?: string } | null)?.payment;
    return detectCase({
      caseId,
      cancelled: isCancelled(d),
      quotation: acceptedPayable ? { acceptedAt: acceptedPayable.acceptedAt!, currency: acceptedPayable.currency, patientPayableMinor: acceptedPayable.patientPayableMinor, quoteHash: acceptedPayable.quoteHash, acceptedHash: acceptedPayable.acceptedHash } : null,
      attributionVersions: d.attributions.map((a) => a.version),
      evidence: d.evidence,
      fees: d.fees,
      missingFees,
      invoiceLines: d.statementLines.flatMap((l) => {
        const s = d.statements.find((x) => x.id === l.statementId);
        return s && s.state !== 'REJECTED' ? [{ statementId: s.id, invoiceRef: l.invoiceRef, invoiceAmountMinor: l.invoiceAmountMinor, currency: s.currency, feeMinor: l.feeMinor, serviceCompleted: l.serviceCompleted }] : [];
      }),
      paymentDiscrepancy: payment === 'DISCREPANCY' || payment === 'RECONCILIATION_REQUIRED',
      duplicateFeeEntries: refs.length - new Set(refs).size,
      facilityChangedAfterAttribution: !!before && facilities.some((f) => f && f !== before),
      disputedAttributionCount: d.disputes.filter((x) => x.kind === 'ATTRIBUTION').length,
      miscalculatedFees,
      missingReports: missingReports(d, agreements, now),
      now,
    });
  }

  /** Re-runs the rules over every case that has commercial activity. Idempotent: one alert per rule and case; a cleared condition closes an untouched alert. */
  async scan(u: AuthUser) {
    const [quoted, opened] = await Promise.all([
      this.prisma.surgicalQuotation.findMany({ where: { status: 'ACCEPTED' }, select: { caseId: true }, distinct: ['caseId'] }),
      this.prisma.raCase.findMany({ select: { caseId: true } }),
    ]);
    const ids = [...new Set([...quoted, ...opened].map((r) => r.caseId))].sort();
    let raised = 0;
    let cleared = 0;
    for (const caseId of ids) {
      const findings = await this.findingsFor(caseId);
      const prints = findings.map((f) => `${f.key}:${caseId}`);
      const changed = await this.prisma.$transaction(async (tx) => {
        const stale = await tx.raAlert.updateMany({ where: { caseId, status: 'SUSPECTED', investigationId: null, fingerprint: { notIn: prints } }, data: { status: 'DISMISSED', resolvedAt: new Date() } });
        let added = 0;
        const partnerRef = (await tx.surgicalCase.findUnique({ where: { id: caseId }, select: { facilityRef: true } }))?.facilityRef ?? null;
        for (const f of findings) {
          const fingerprint = `${f.key}:${caseId}`;
          if (await tx.raAlert.findUnique({ where: { fingerprint } })) continue;
          const created = await tx.raAlert.createMany({ data: [{ ruleId: f.ruleId, severity: f.severity, category: f.category, caseId, partnerRef, fingerprint, evidence: f.evidence as Prisma.InputJsonValue, currency: f.currency, exposureMinor: f.exposureMinor }], skipDuplicates: true });
          if (created.count) {
            added += 1;
            await record(tx, 'SurgicalLeakageAlerted', 'SurgicalCase', caseId, { caseId, ruleId: f.ruleId, severity: f.severity }, fingerprint);
          }
        }
        if (stale.count || added) await audit(tx, u.sub, 'surgical.leakage.alerted', 'SurgicalCase', caseId, { raised: added, cleared: stale.count });
        return { added, dismissed: stale.count };
      });
      raised += changed.added;
      cleared += changed.dismissed;
    }
    await audit(this.prisma, u.sub, 'surgical.leakage.alerted', 'RaAlert', 'scan', { cases: ids.length, raised, cleared });
    return { casesScanned: ids.length, raised, cleared };
  }

  alerts(where: { status?: string; severity?: string; caseId?: string; partnerRef?: string } = {}) {
    return this.prisma.raAlert.findMany({ where, orderBy: [{ detectedAt: 'desc' }] });
  }

  /** Layer 9 / §74: a rule-based summary of the evidence. It decides nothing and changes nothing. */
  async caseSummary(caseId: string) {
    const d = await loadCase(this.prisma, caseId, this.reads);
    if (!d) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    const done = assessCompletion(d.evidence);
    const findings = await this.findingsFor(caseId);
    const rank = { CRITICAL: 0, HIGH: 1, ANALYTICAL: 2 };
    return {
      basis: 'RULE_BASED_SUMMARY_NOT_AI',
      completion: done,
      liveEvidence: liveEvidence(d.evidence).length,
      findings: findings.sort((a, b) => rank[a.severity] - rank[b.severity]),
      suggestedSteps: [
        ...(d.attributions.length ? [] : ['RECORD_ATTRIBUTION']),
        ...(done.confidence === 'CONTRADICTED' ? ['REQUEST_FACILITY_CONFIRMATION'] : []),
        ...(confirmsCompletion(done.confidence) ? [] : ['COLLECT_AUTHORITATIVE_COMPLETION_EVIDENCE']),
        ...(findings.length ? ['OPEN_INVESTIGATION'] : []),
      ],
    };
  }

  /**
   * §74 advisor: explains, orders and suggests from deterministic results; the optional model only rewords them. It writes nothing but
   * its own usage record: no accusation, attribution change, posting, deduction or restriction can happen here.
   */
  async advise(u: AuthUser, caseId: string, lang: 'en' | 'ar') {
    const summary = await this.caseSummary(caseId);
    const steps = [...new Set([...summary.findings.map((f) => ADVISOR_STEPS[f.ruleId] ?? 'OPEN_INVESTIGATION'), ...summary.suggestedSteps])];
    // only codes, counts and minor-unit amounts leave this service: no names, references or free text
    const facts = JSON.stringify({ completion: summary.completion.confidence, liveEvidence: summary.liveEvidence, findings: summary.findings.map((f) => ({ rule: f.ruleId, severity: f.severity, exposureMinor: f.exposureMinor, currency: f.currency })), steps });
    const narrative = await this.ai.narrateOps(u.sub, 'kiorly.revenue_advisor_ai', facts, lang);
    return { ...summary, steps, narrative, basis: narrative ? 'RULES_WITH_AI_WORDING' : 'RULE_BASED_SUMMARY_NOT_AI', decides: false };
  }

  async advisorQueue() {
    const open = await this.prisma.raAlert.findMany({ where: { status: { in: ['SUSPECTED', 'UNDER_REVIEW'] } } });
    const all = await this.prisma.raAlert.findMany({ where: { status: { not: 'DISMISSED' } }, select: { ruleId: true, category: true } });
    return { queue: reviewQueue(open).slice(0, 50).map((a) => ({ ...a, suggestedStep: ADVISOR_STEPS[a.ruleId] ?? 'OPEN_INVESTIGATION' })), openCount: open.length, recurring: recurringWeaknesses(all) };
  }

  /** §85: every number on the workspace can be traced to these rows. */
  async trace(caseId: string) {
    const d = await loadCase(this.prisma, caseId, this.reads);
    if (!d) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    const feeIds = d.fees.map((f) => f.id);
    const [snapshots, feeEvents, alerts] = await Promise.all([
      this.prisma.raContractSnapshot.findMany({ where: { caseId } }),
      this.prisma.raFeeEvent.findMany({ where: { feeId: { in: feeIds } }, orderBy: { at: 'asc' } }),
      this.prisma.raAlert.findMany({ where: { caseId } }),
    ]);
    const investigations = await this.prisma.raInvestigation.findMany({ where: { alertId: { in: alerts.map((a) => a.id) } } });
    return {
      case: { id: d.c.id, externalRef: d.raCase?.externalRef ?? null, journeyStatus: d.c.journeyStatus, market: d.c.market, facilityRef: d.c.facilityRef, clinicianRef: d.c.clinicianRef, agencyRef: d.raCase?.agencyRef ?? null, procedureId: d.c.procedureId },
      attribution: d.attributions,
      quotations: d.quotations.map((q) => ({ quotationId: q.quotationId, revision: q.revision, status: q.status, currency: q.currency, patientPayableMinor: q.patientPayableMinor, issuedAt: q.issuedAt, acceptedAt: q.acceptedAt, lines: q.linesJson })),
      directPayments: await this.prisma.raDirectPayment.findMany({ where: { caseId } }),
      parties: await this.lineage(d.c.facilityRef, d.raCase?.agencyRef ?? null),
      snapshots, evidence: d.evidence, fees: d.fees, feeEvents, statementLines: d.statementLines, payments: d.payments, alerts, investigations, disputes: d.disputes,
    };
  }

  /** I-109: the canonical registry id behind each opaque partner ref, following merges. Null means nobody has mapped it yet. */
  private async lineage(facilityRef: string | null, agencyRef: string | null) {
    const refs = [
      ...(facilityRef ? [{ ref: facilityRef, kind: 'FACILITY' as const, product: 'SURGICAL_CARE' }] : []),
      ...(agencyRef ? [{ ref: agencyRef, kind: 'ORGANIZATION' as const, product: 'MEDICAL_TRAVEL' }] : []),
    ];
    return Promise.all(refs.map(async (r) => ({ ref: r.ref, kind: r.kind, canonicalId: await (this.registryHandle ? this.registryHandle.resolveMapping(r.kind, r.product, r.ref) : this.registry.resolveMapping(r.kind, r.product, r.ref)) })));
  }

  // ── Layer 10: investigations ────────────────────────────────────────────
  private timeline(db: Prisma.TransactionClient | PrismaService, subjectKind: string, subjectId: string, fromState: string | null, toState: string, actorSub: string, note: string, evidenceRef?: string) {
    return db.raTimeline.create({ data: { subjectKind, subjectId, fromState, toState, actorSub, note, evidenceRef } });
  }

  async openInvestigation(u: AuthUser, alertId: string, note: string) {
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:alert:${alertId}`);
      const alert = await tx.raAlert.findUnique({ where: { id: alertId } });
      if (!alert) throw notFound('RA_ALERT_NOT_FOUND', 'Not found');
      if (alert.investigationId) throw conflict('RA_INVESTIGATION_EXISTS', 'This alert already has an investigation');
      const inv = await tx.raInvestigation.create({ data: { alertId, caseId: alert.caseId } });
      await tx.raAlert.update({ where: { id: alertId }, data: { status: 'UNDER_REVIEW', investigationId: inv.id } });
      await this.timeline(tx, 'INVESTIGATION', inv.id, null, 'DETECTED', u.sub, note);
      await audit(tx, u.sub, 'ra.investigation_opened', 'RaInvestigation', inv.id, { alertId });
      return inv;
    });
  }

  async advance(u: AuthUser, id: string, input: D.AdvanceDto) {
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:inv:${id}`);
      const inv = await tx.raInvestigation.findUnique({ where: { id } });
      if (!inv) throw notFound('RA_INVESTIGATION_NOT_FOUND', 'Not found');
      const next = inv.state === 'REOPENED' ? 'EVIDENCE_COLLECTION' : INVESTIGATION_FLOW[INVESTIGATION_FLOW.indexOf(inv.state as never) + 1];
      const reopening = input.to === 'REOPENED';
      if (reopening ? inv.state !== 'CLOSED' || !input.evidenceRef : input.to !== next) throw conflict('RA_BAD_TRANSITION', reopening ? 'only a closed investigation reopens, with new evidence' : `next step is ${next ?? 'none'}`);
      const data: Prisma.RaInvestigationUpdateInput = { state: input.to };
      if (input.to === 'ASSIGNED') data.assigneeSub = input.assigneeSub ?? u.sub;
      if (input.to === 'RESOLUTION_PROPOSED') {
        if (!input.outcome || !input.category || !(TAXONOMY as readonly string[]).includes(input.category)) throw badRequest('RA_OUTCOME_REQUIRED', 'outcome and category are required');
        Object.assign(data, { proposedOutcome: input.outcome, proposedCategory: input.category, proposedBy: u.sub });
      }
      if (input.to === 'APPROVED') {
        assertSecondPerson(inv.proposedBy, u.sub);
        data.approvedBy = u.sub;
        await tx.raAlert.update({ where: { id: inv.alertId }, data: { status: inv.proposedOutcome!, category: inv.proposedCategory!, resolvedAt: new Date() } });
      }
      if (input.to === 'CORRECTION_EXECUTED') {
        if ((input.recoveryMinor ?? 0) > 0 && !input.evidenceRef) throw badRequest('RA_EVIDENCE_REQUIRED', 'a recovery needs evidence');
        Object.assign(data, { recoveryMinor: input.recoveryMinor ?? 0, recoveryCostMinor: input.recoveryCostMinor });
      }
      if (input.to === 'CLOSED') data.closedAt = new Date();
      if (reopening) { Object.assign(data, { closedAt: null, approvedBy: null, proposedBy: null }); await tx.raAlert.update({ where: { id: inv.alertId }, data: { status: 'UNDER_REVIEW', resolvedAt: null } }); }
      data.version = { increment: 1 };
      const updated = await tx.raInvestigation.update({ where: { id }, data });
      await this.timeline(tx, 'INVESTIGATION', id, inv.state, input.to, u.sub, input.note, input.evidenceRef);
      await audit(tx, u.sub, 'ra.investigation_advanced', 'RaInvestigation', id, { from: inv.state, to: input.to });
      if (input.to === 'CLOSED') await record(tx, 'SurgicalInvestigationResolved', 'RaInvestigation', id, { investigationId: id, outcome: updated.proposedOutcome }, `${id}:${updated.version}`);
      return updated;
    });
  }

  investigations(state?: string) {
    return this.prisma.raInvestigation.findMany({ where: state ? { state } : {}, orderBy: { openedAt: 'desc' } });
  }
  history(kind: string, id: string) {
    return this.prisma.raTimeline.findMany({ where: { subjectKind: kind, subjectId: id }, orderBy: { at: 'asc' } });
  }

  // ── §77 disputes ────────────────────────────────────────────────────────
  async raiseDispute(u: AuthUser, input: D.DisputeDto) {
    const { kind } = await requireParty(this.prisma, u, input.partnerRef);
    if (!(await coveredCaseIds(this.prisma, input.partnerRef, kind)).includes(input.caseId)) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:disp:${input.caseId}`);
      let days = DEFAULT_DISPUTE_REVIEW_DAYS;
      if (input.feeId) {
        const f = await tx.raFee.findUnique({ where: { id: input.feeId } });
        if (!f || f.caseId !== input.caseId || ![f.payerPartyRef, f.providerPartyRef].includes(input.partnerRef)) throw forbidden('RA_CASE_SCOPE', 'No scope for this fee');
        const snap = await tx.raContractSnapshot.findUniqueOrThrow({ where: { id: f.snapshotId } });
        days = (snap.terms as { terms?: FeeTerms & { disputeReviewDays?: number } }).terms?.disputeReviewDays ?? days;
        if (['ELIGIBLE', 'PENDING_APPROVAL', 'INVOICED'].includes(f.state)) {
          await tx.raFee.update({ where: { id: f.id }, data: { state: 'DISPUTED', version: { increment: 1 } } });
          await tx.raFeeEvent.create({ data: { feeId: f.id, entryKey: `disputed:${f.id}:${f.version}`, kind: 'DISPUTED', actorSub: u.sub, evidenceRef: input.evidenceRef } });
        }
      }
      const r = await tx.raDispute.create({ data: { kind: input.kind, caseId: input.caseId, feeId: input.feeId, raisedByOrgRef: input.partnerRef, evidenceRef: input.evidenceRef, description: input.description, reviewDueAt: new Date(Date.now() + days * 86_400_000), raisedBy: u.sub } });
      await this.timeline(tx, 'DISPUTE', r.id, null, 'OPEN', u.sub, input.description, input.evidenceRef);
      await audit(tx, u.sub, 'surgical.dispute.opened', 'RaDispute', r.id, { kind: r.kind, caseId: r.caseId });
      await record(tx, 'SurgicalDisputeChanged', 'SurgicalCase', r.caseId, { caseId: r.caseId, disputeId: r.id, state: 'OPEN' }, `${r.id}:OPEN`);
      return r;
    });
  }

  async decideDispute(u: AuthUser, id: string, input: D.DisputeDecisionDto) {
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:dispid:${id}`);
      const r = await tx.raDispute.findUnique({ where: { id } });
      if (!r) throw notFound('RA_DISPUTE_NOT_FOUND', 'Not found');
      if (!OPEN_DISPUTE.includes(r.state)) throw conflict('RA_NOT_PENDING', 'Already decided');
      const final = input.decision === 'UPHELD' || input.decision === 'REJECTED';
      if (final) assertSecondPerson(r.raisedBy, u.sub);
      const updated = await tx.raDispute.update({ where: { id }, data: { state: input.decision, ownerSub: r.ownerSub ?? u.sub, ...(final ? { decidedBy: u.sub, decidedAt: new Date() } : {}) } });
      if (final && r.feeId) {
        const f = await tx.raFee.findUniqueOrThrow({ where: { id: r.feeId } });
        if (f.state === 'DISPUTED') {
          // upheld: the fee stays disputed until finance reverses or waives it through the two-person adjustment; rejected: it returns to where it was
          if (input.decision === 'REJECTED') {
            const state = (await tx.raFeeEvent.findFirst({ where: { feeId: f.id, kind: 'INVOICED' } })) ? 'INVOICED' : 'ELIGIBLE';
            await tx.raFee.update({ where: { id: f.id }, data: { state, version: { increment: 1 } } });
          }
        }
      }
      await this.timeline(tx, 'DISPUTE', id, r.state, input.decision, u.sub, input.note);
      await audit(tx, u.sub, final ? 'surgical.dispute.resolved' : 'ra.dispute_progressed', 'RaDispute', id, { decision: input.decision });
      await record(tx, 'SurgicalDisputeChanged', 'SurgicalCase', r.caseId, { caseId: r.caseId, disputeId: id, state: input.decision }, `${id}:${input.decision}`);
      return updated;
    });
  }
  disputes(where: { state?: string; raisedByOrgRef?: string } = {}) {
    return this.prisma.raDispute.findMany({ where, orderBy: { reviewDueAt: 'asc' } });
  }

  // ── §78 remedies: recorded and approved by two people; nothing is executed by the system ─────
  async proposeRemedy(u: AuthUser, input: D.RemedyDto) {
    const inv = await this.prisma.raInvestigation.findUnique({ where: { id: input.investigationId } });
    if (!inv || inv.proposedOutcome !== 'CONFIRMED' || !inv.approvedBy) throw conflict('RA_NOT_CONFIRMED', 'A remedy needs an approved, confirmed investigation');
    const agreement = await this.prisma.raAgreement.findFirst({ where: { agreementKey: input.agreementKey, status: 'APPROVED', payerPartyRef: input.partnerRef }, orderBy: { version: 'desc' } });
    if (!agreement || !((agreement.terms as FeeTerms).remedies ?? []).includes(input.kind)) throw forbidden('RA_REMEDY_NOT_CONTRACTED', 'The agreement does not grant this remedy');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.raRemedy.create({ data: { agreementKey: input.agreementKey, partnerRef: input.partnerRef, kind: input.kind, investigationId: input.investigationId, proposedBy: u.sub } });
      await audit(tx, u.sub, 'ra.remedy_proposed', 'RaRemedy', r.id, { kind: r.kind });
      return r;
    });
  }
  async decideRemedy(u: AuthUser, id: string, approve: boolean) {
    const r = await this.prisma.raRemedy.findUnique({ where: { id } });
    if (!r) throw notFound('RA_REMEDY_NOT_FOUND', 'Not found');
    assertSecondPerson(r.proposedBy, u.sub);
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raRemedy.updateMany({ where: { id, state: 'PROPOSED' }, data: { state: approve ? 'APPROVED' : 'REJECTED', approvedBy: u.sub } });
      if (!done.count) throw conflict('RA_NOT_PENDING', 'Already decided');
      await audit(tx, u.sub, 'ra.remedy_decided', 'RaRemedy', id, { approve });
      return { id, state: approve ? 'APPROVED' : 'REJECTED', executed: false };
    });
  }
  remedies() { return this.prisma.raRemedy.findMany({ orderBy: { createdAt: 'desc' } }); }

  // ── §73 partner indicators ──────────────────────────────────────────────
  async partnerIndicators(partnerRef: string, kind: 'HOSPITAL' | 'AGENCY', minSample = 20) {
    const ids = await coveredCaseIds(this.prisma, partnerRef, kind);
    const [evidence, statements, fees, alerts, disputes, corrections] = await Promise.all([
      this.prisma.raEvidence.findMany({ where: { caseId: { in: ids } }, select: { caseId: true }, distinct: ['caseId'] }),
      this.prisma.raStatementLine.findMany({ where: { caseId: { in: ids } }, select: { caseId: true }, distinct: ['caseId'] }),
      this.prisma.raFee.findMany({ where: { payerPartyRef: partnerRef } }),
      this.prisma.raAlert.findMany({ where: { caseId: { in: ids } } }),
      this.prisma.raDispute.findMany({ where: { raisedByOrgRef: partnerRef } }),
      this.prisma.raAttributionCorrection.count({ where: { caseId: { in: ids }, state: 'APPROVED' } }),
    ]);
    const now = new Date();
    const [cases, quotes, submitted] = await Promise.all([
      this.prisma.surgicalCase.findMany({ where: { id: { in: ids } }, select: { id: true, createdAt: true, journeyStatus: true } }),
      this.prisma.surgicalQuotation.findMany({ where: { caseId: { in: ids }, status: 'ACCEPTED' }, select: { caseId: true } }),
      this.prisma.raStatement.findMany({ where: { partnerRef }, select: { id: true, periodEnd: true, createdAt: true, reconciliation: true } }),
    ]);
    const accepted = new Set(quotes.map((q) => q.caseId));
    return {
      partnerRef,
      patterns: partnerPatterns({
        cases: cases.map((c) => ({ id: c.id, createdAt: c.createdAt, cancelled: /CANCEL/.test(c.journeyStatus), accepted: accepted.has(c.id) })),
        statements: submitted.map((s) => ({ id: s.id, periodEnd: s.periodEnd, createdAt: s.createdAt, differing: (s.reconciliation as { amountDiffers?: unknown[] } | null)?.amountDiffers?.length ?? 0 })),
        fees, now,
      }),
      ...partnerRisk({
        cases: ids.length, casesWithEvidence: evidence.length, statementsExpected: ids.length, statementsReceived: statements.length,
        overdueObligations: fees.filter((f) => f.state === 'INVOICED' && f.dueAt && f.dueAt < now).length,
        confirmedDiscrepancies: alerts.filter((a) => a.status === 'CONFIRMED').length,
        openDisputes: disputes.filter((d) => OPEN_DISPUTE.includes(d.state)).length,
        resolvedDisputes: disputes.filter((d) => !OPEN_DISPUTE.includes(d.state)).length,
        corrections, minSample,
      }),
    };
  }

  // ── Part 23: operations workspace ───────────────────────────────────────
  /** Local midnight of a YYYY-MM-DD in the market zone. */
  private dayStart(day: string, field: string): Date {
    const utc = parseDate(`${day.slice(0, 10)}T00:00:00Z`, field);
    return new Date(utc.getTime() - zoneOffsetMinutes(marketZone(), utc, 120) * 60_000);
  }

  async workspace(q: D.WorkspaceQuery) {
    const created: Prisma.DateTimeFilter = {};
    if (q.from) created.gte = this.dayStart(q.from, 'from');
    if (q.to) created.lt = new Date(this.dayStart(q.to, 'to').getTime() + 86_400_000);
    const cases = await this.prisma.surgicalCase.findMany({
      where: { ...(q.from || q.to ? { createdAt: created } : {}), ...(q.market ? { market: q.market } : {}), ...(q.facilityRef ? { facilityRef: q.facilityRef } : {}), ...(q.clinicianRef ? { clinicianRef: q.clinicianRef } : {}), ...(q.procedureId ? { procedureId: q.procedureId } : {}) },
      select: { id: true, market: true, facilityRef: true, clinicianRef: true, procedureId: true, journeyStatus: true, createdAt: true },
    });
    let ids = cases.map((c) => c.id);
    const raCases = await this.prisma.raCase.findMany({ where: { caseId: { in: ids } } });
    if (q.agencyRef) ids = raCases.filter((r) => r.agencyRef === q.agencyRef).map((r) => r.caseId);
    const attributions = await this.prisma.raAttribution.findMany({ where: { caseId: { in: ids } }, orderBy: { version: 'asc' } });
    const source = new Map(attributions.map((a) => [a.caseId, a.source]));
    if (q.source) ids = ids.filter((id) => (source.get(id) ?? 'NOT_RECORDED') === q.source);
    let fees = await this.prisma.raFee.findMany({ where: { caseId: { in: ids } } });
    if (q.feeState) { fees = fees.filter((f) => f.state === q.feeState); ids = [...new Set(fees.map((f) => f.caseId))]; }
    let alerts = await this.prisma.raAlert.findMany({ where: { caseId: { in: ids } } });
    let investigations = await this.prisma.raInvestigation.findMany({ where: { caseId: { in: ids } } });
    if (q.investigationState) {
      investigations = investigations.filter((i) => i.state === q.investigationState);
      ids = [...new Set(investigations.map((i) => i.caseId!).filter(Boolean))];
      fees = fees.filter((f) => ids.includes(f.caseId));
      alerts = alerts.filter((a) => a.caseId && ids.includes(a.caseId));
    }
    const inScope = new Set(ids);
    const [quotes, evidence, lines] = await Promise.all([
      this.prisma.surgicalQuotation.findMany({ where: { caseId: { in: ids }, status: 'ACCEPTED' } }),
      this.prisma.raEvidence.findMany({ where: { caseId: { in: ids } }, select: { caseId: true }, distinct: ['caseId'] }),
      this.prisma.raStatementLine.findMany({ where: { caseId: { in: ids } }, select: { caseId: true }, distinct: ['caseId'] }),
    ]);
    const count = (key: (id: string) => string | null | undefined) => ids.reduce<Record<string, number>>((m, id) => { const k = key(id) ?? 'UNASSIGNED'; m[k] = (m[k] ?? 0) + 1; return m; }, {});
    const byId = new Map(cases.map((c) => [c.id, c]));
    const ra = new Map(raCases.map((r) => [r.caseId, r]));
    const currencies = [...new Set([...fees.map((f) => f.currency), ...quotes.map((x) => x.currency), ...alerts.map((a) => a.currency).filter(Boolean) as string[]])].sort();
    const now = new Date();
    const covered = new Set(quotes.map((x) => x.caseId));
    const observable = [...new Set([...evidence, ...lines].map((x) => x.caseId))].filter((id) => covered.has(id)).length;
    const money = currencies.map((currency) => ({
      ...leakageMetrics({
        currency,
        fees: fees.filter((f) => f.currency === currency),
        alerts: alerts.filter((a) => a.currency === currency || a.currency === null),
        recoveries: investigations.filter((i) => (i.recoveryMinor ?? 0) > 0 && alerts.find((a) => a.id === i.alertId)?.currency === currency).map((i) => ({ recoveredMinor: i.recoveryMinor!, costMinor: i.recoveryCostMinor })),
        coveredCases: covered.size, observableCases: observable, statementsExpected: covered.size, statementsReceived: lines.filter((l) => covered.has(l.caseId)).length, now,
      }),
      quotationValueMinor: quotes.filter((x) => x.currency === currency).reduce((a, x) => a + x.patientPayableMinor, 0),
    }));
    const soon = new Date(now.getTime() + 60 * 86_400_000);
    const [agreements, statements, disputes] = await Promise.all([
      this.prisma.raAgreement.findMany({ where: { status: 'APPROVED', effectiveTo: { not: null, lte: soon } } }),
      this.prisma.raStatement.findMany({ where: { state: 'SUBMITTED' } }),
      this.prisma.raDispute.findMany({ where: { state: { in: OPEN_DISPUTE }, caseId: { in: ids } } }),
    ]);
    return {
      timezone: marketZone(),
      detectionQuality: detectionQuality(alerts),
      cases: { total: ids.length, active: ids.filter((id) => !/CANCEL|COMPLETE|CLOSED/.test(byId.get(id)!.journeyStatus)).length, bySource: count((id) => source.get(id) ?? 'NOT_RECORDED'), bySurgeon: count((id) => byId.get(id)!.clinicianRef), byHospital: count((id) => byId.get(id)!.facilityRef), byAgency: count((id) => ra.get(id)?.agencyRef) },
      money,
      queues: {
        exceptions: alerts.filter((a) => a.status === 'SUSPECTED' || a.status === 'UNDER_REVIEW'),
        investigations: investigations.filter((i) => i.state !== 'CLOSED'),
        disputes,
        statements,
        settlementDeadlines: fees.filter((f) => f.state === 'INVOICED' && f.dueAt).sort((a, b) => a.dueAt!.getTime() - b.dueAt!.getTime()).map((f) => ({ feeId: f.id, caseId: f.caseId, dueAt: f.dueAt, outstandingMinor: f.amountMinor - f.collectedMinor, currency: f.currency })),
        contractExpiry: agreements.map((a) => ({ id: a.id, agreementKey: a.agreementKey, effectiveTo: a.effectiveTo })),
      },
      caseList: ids.map((id) => ({ caseId: id, externalRef: ra.get(id)?.externalRef ?? null, source: source.get(id) ?? null, journeyStatus: byId.get(id)!.journeyStatus, facilityRef: byId.get(id)!.facilityRef, feeCount: fees.filter((f) => f.caseId === id && inScope.has(id)).length })),
    };
  }

  /** Layer 11: what a partner sees about its own commercial position. Only rows it is a party to. */
  async partnerOverview(u: AuthUser, partyRef: string) {
    const { kind } = await requireParty(this.prisma, u, partyRef);
    const ids = await coveredCaseIds(this.prisma, partyRef, kind);
    const [cases, fees, agreements, disputes] = await Promise.all([
      this.prisma.raCase.findMany({ where: { caseId: { in: ids } }, select: { caseId: true, externalRef: true } }),
      this.prisma.raFee.findMany({ where: { caseId: { in: ids }, OR: [{ payerPartyRef: partyRef }, { providerPartyRef: partyRef }] } }),
      this.prisma.raAgreement.findMany({ where: { OR: [{ payerPartyRef: partyRef }, { providerPartyRef: partyRef }], status: { not: 'DRAFT' } } }),
      this.prisma.raDispute.findMany({ where: { raisedByOrgRef: partyRef } }),
    ]);
    return { partyRef, kind, parties: await partyRefs(this.prisma, u.sub).then((r) => r.all), cases, fees, agreements, disputes };
  }
}
