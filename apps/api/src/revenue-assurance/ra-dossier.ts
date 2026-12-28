import type { Db } from './ra.shared';
import { AuditReads, type AuditReadPort } from '../marketplace-audit/marketplace-audit-public';
import { EntitlementInput, FeeTerms, FeeType, QuoteLine, entitlement, liveEvidence, assessCompletion, confirmsCompletion } from './ra-rules';

/** Loads everything revenue assurance may know about ONE case. Only case-scoped queries: there is no search across other records. */
export async function loadCase(db: Db, caseId: string, audit?: Pick<AuditReadPort, 'findMany'>) {
  const c = await db.surgicalCase.findUnique({ where: { id: caseId } });
  if (!c) return null;
  const [raCase, attributions, evidence, quotations, fees, claims, disputes, statementLines, payments, facilityAudit] = await Promise.all([
    db.raCase.findUnique({ where: { caseId } }),
    db.raAttribution.findMany({ where: { caseId }, orderBy: { version: 'asc' } }),
    db.raEvidence.findMany({ where: { caseId }, orderBy: { createdAt: 'asc' } }),
    db.surgicalQuotation.findMany({ where: { caseId }, orderBy: { revision: 'asc' } }),
    db.raFee.findMany({ where: { caseId } }),
    db.raExistingPatientClaim.findMany({ where: { caseId } }),
    db.raDispute.findMany({ where: { caseId } }),
    db.raStatementLine.findMany({ where: { caseId } }),
    db.surgicalPaymentEntry.findMany({ where: { caseId }, orderBy: { at: 'asc' } }),
    (audit ?? new AuditReads(db as never)).findMany({ where: { resource: 'SurgicalCase', resourceId: caseId, action: 'surgical.facility_assigned' }, orderBy: { createdAt: 'asc' } }),
  ]);
  const accepted = [...quotations].reverse().find((q) => q.acceptedAt && q.status === 'ACCEPTED') ?? null;
  const parties = new Set([c.facilityRef, c.clinicianRef, raCase?.agencyRef, attributions.at(-1)?.originatingOrgRef].filter(Boolean) as string[]);
  const statements = statementLines.length ? await db.raStatement.findMany({ where: { id: { in: statementLines.map((l) => l.statementId) } } }) : [];
  return { c, raCase, attributions, evidence, quotations, accepted, fees, claims, disputes, statementLines, statements, payments, facilityAudit, parties };
}
export type CaseData = NonNullable<Awaited<ReturnType<typeof loadCase>>>;

/** The agreements that can create a fee on this case: the payer is a party to the case, or the platform owes a party of the case. */
export async function applicableAgreements(db: Db, d: CaseData) {
  const parties = [...d.parties];
  if (!parties.length) return [];
  const rows = await db.raAgreement.findMany({
    where: { status: { in: ['APPROVED', 'TERMINATED'] }, market: d.c.market, OR: [{ payerPartyRef: { in: parties } }, { payerPartyRef: 'KIOREX', providerPartyRef: { in: parties } }] },
    orderBy: [{ agreementKey: 'asc' }, { version: 'desc' }],
  });
  const at = d.accepted?.acceptedAt ?? new Date();
  const picked = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (picked.has(r.agreementKey)) continue;
    if (r.effectiveFrom <= at && (!r.effectiveTo || r.effectiveTo > at)) picked.set(r.agreementKey, r);
  }
  return [...picked.values()];
}

export type AgreementRow = Awaited<ReturnType<typeof applicableAgreements>>[number];
export type AgreementTerms = EntitlementInput['agreement'];

export const agreementTerms = (a: { feeType: string; terms: unknown; coveredSources: string[]; coveredProcedures: string[]; basisComponents: string[]; currency: string; effectiveFrom: Date | string; effectiveTo: Date | string | null }): AgreementTerms => ({
  feeType: a.feeType as FeeType, terms: a.terms as FeeTerms, coveredSources: a.coveredSources, coveredProcedures: a.coveredProcedures, basisComponents: a.basisComponents, currency: a.currency,
  effectiveFrom: new Date(a.effectiveFrom), effectiveTo: a.effectiveTo ? new Date(a.effectiveTo) : null,
});

export const isCancelled = (d: CaseData) => /CANCEL/.test(d.c.journeyStatus);
export const attributionDisputed = (d: CaseData) => d.disputes.some((x) => x.kind === 'ATTRIBUTION' && ['OPEN', 'UNDER_REVIEW', 'ESCALATED'].includes(x.state));

export function entitlementFor(d: CaseData, terms: AgreementTerms) {
  const a = d.attributions.at(-1) ?? null;
  return entitlement({
    caseCancelled: isCancelled(d),
    attribution: a ? { source: a.source, windowEndsAt: a.windowEndsAt, authoritativeAt: a.authoritativeAt } : null,
    attributionDisputed: attributionDisputed(d),
    existingPatientApproved: d.claims.some((x) => x.state === 'APPROVED'),
    existingPatientPending: d.claims.some((x) => x.state === 'PENDING'),
    agreement: terms,
    procedureId: d.c.procedureId,
    quotation: d.accepted ? { acceptedAt: d.accepted.acceptedAt!, currency: d.accepted.currency, lines: d.accepted.linesJson as unknown as QuoteLine[] } : null,
    evidence: d.evidence,
  });
}

/** Partners that had to report a confirmed completion by now and sent no statement line for this case. */
export function missingReports(d: CaseData, agreements: AgreementRow[], now: Date) {
  const done = assessCompletion(d.evidence);
  if (!confirmsCompletion(done.confidence)) return [];
  const completedAt = Math.min(...liveEvidence(d.evidence).filter((e) => e.category === 'PROCEDURE_COMPLETED' && e.claim === 'OCCURRED').map((e) => e.occurredAt.getTime()));
  const reported = new Set(d.statements.map((s) => s.partnerRef));
  const out: Array<{ partnerRef: string; dueSince: Date }> = [];
  for (const a of agreements) {
    const days = (a.terms as FeeTerms).reportingDays;
    if (days === undefined || a.payerPartyRef === 'KIOREX') continue;
    const due = new Date(completedAt + days * 86_400_000);
    if (due < now && !reported.has(a.payerPartyRef) && !out.some((x) => x.partnerRef === a.payerPartyRef)) out.push({ partnerRef: a.payerPartyRef, dueSince: due });
  }
  return out;
}
