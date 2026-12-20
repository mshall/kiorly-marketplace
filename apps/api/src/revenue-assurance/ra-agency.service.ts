import { Injectable } from '@nestjs/common';
import { businessMetrics } from '@kiorly/engines';
import type { Prisma } from '@kiorly/prisma-client';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { QuoteLine, supplierPriceIncreases, caseEconomics, twinSimulate } from './ra-rules';
import { assertSecondPerson, audit, partyRefs } from './ra.shared';
import type * as D from './revenue-assurance.dto';

const ACTIVE = (status: string) => !/CANCEL|COMPLETE|CLOSED/.test(status);

/**
 * Agency financial intelligence, action center and business twin (programme Part 24). Everything here is private to one agency: the caller must
 * hold that agency's scope; platform staff have no route to it. Unknown figures stay null.
 */
@Injectable()
export class RaAgencyService {
  constructor(private readonly prisma: PrismaService) {}

  private async agency(u: AuthUser, orgRef: string) {
    if (!(await partyRefs(this.prisma, u.sub)).agency.includes(orgRef)) throw forbidden('RA_PARTY_SCOPE', 'No scope for this organisation');
  }

  private async load(orgRef: string) {
    const ra = await this.prisma.raCase.findMany({ where: { agencyRef: orgRef } });
    const ids = ra.map((r) => r.caseId);
    const [cases, quotes, costs, fees, payments, attributions, travel] = await Promise.all([
      this.prisma.surgicalCase.findMany({ where: { id: { in: ids } } }),
      this.prisma.surgicalQuotation.findMany({ where: { caseId: { in: ids } }, orderBy: { revision: 'asc' } }),
      this.prisma.raCaseCost.findMany({ where: { orgRef, caseId: { in: ids } } }),
      this.prisma.raFee.findMany({ where: { OR: [{ payerPartyRef: orgRef }, { providerPartyRef: orgRef }] } }),
      this.prisma.surgicalPaymentEntry.findMany({ where: { caseId: { in: ids } } }),
      this.prisma.raAttribution.findMany({ where: { caseId: { in: ids } }, orderBy: { version: 'asc' } }),
      this.prisma.surgicalTravelReservation.findMany({ where: { caseId: { in: ids } } }),
    ]);
    const accepted = new Map(quotes.filter((q) => q.status === 'ACCEPTED').map((q) => [q.caseId, q]));
    return { ra, ids, cases, quotes, costs, fees, payments, attributions, travel, accepted };
  }

  private economics(orgRef: string, d: Awaited<ReturnType<RaAgencyService['load']>>) {
    return [...d.accepted.values()].map((q) => {
      // agency revenue only where the accepted quotation names the agency as recipient; never the total medical package value
      const own = (q.linesJson as unknown as QuoteLine[]).filter((l) => l.settlementRecipientRef === orgRef && (!l.inclusion || l.inclusion === 'INCLUDED'));
      return { templateId: q.templateId, ...caseEconomics({ caseId: q.caseId, currency: q.currency, grossPackageMinor: q.patientPayableMinor, agencyRevenueMinor: own.length ? own.reduce((a, l) => a + l.quantity * l.unitPriceMinor, 0) : null, costs: d.costs.filter((c) => c.caseId === q.caseId) }) };
    });
  }

  async addCost(u: AuthUser, orgRef: string, input: D.CostDto) {
    await this.agency(u, orgRef);
    if (!(await this.prisma.raCase.findFirst({ where: { caseId: input.caseId, agencyRef: orgRef } }))) throw forbidden('RA_CASE_SCOPE', 'No scope for this case');
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.raCaseCost.create({ data: { orgRef, caseId: input.caseId, kind: input.kind, amountMinor: input.amountMinor, currency: input.currency, basis: input.basis, sourceRef: input.sourceRef, recordedBy: u.sub } });
      await audit(tx, u.sub, 'ra.cost_recorded', 'RaCaseCost', r.id, { orgRef, kind: r.kind });
      return r;
    });
  }

  async commandCenter(u: AuthUser, orgRef: string) {
    await this.agency(u, orgRef);
    const d = await this.load(orgRef);
    const eco = this.economics(orgRef, d);
    const currencies = [...new Set([...eco.map((e) => e.currency), ...d.fees.map((f) => f.currency)])].sort();
    const by = <T>(xs: T[], key: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => { m[key(x)] = (m[key(x)] ?? 0) + 1; return m; }, {});
    const money = currencies.map((currency) => {
      const e = eco.filter((x) => x.currency === currency);
      const receivable = d.fees.filter((f) => f.currency === currency && f.providerPartyRef === orgRef && f.state === 'INVOICED');
      const payable = d.fees.filter((f) => f.currency === currency && f.payerPartyRef === orgRef && f.state === 'INVOICED');
      const dated = receivable.filter((f) => f.dueAt);
      const complete = e.filter((x) => x.contributionMarginMinor !== null);
      const costOf = (kind: string) => { const rows = d.costs.filter((c) => c.currency === currency && c.kind === kind); return rows.length ? rows.reduce((a, c) => a + c.amountMinor, 0) : null; };
      return {
        currency,
        grossPackageValueMinor: e.reduce((a, x) => a + (x.grossPackageMinor ?? 0), 0),
        agencyRevenueMinor: e.some((x) => x.agencyRevenueMinor !== null) ? e.reduce((a, x) => a + (x.agencyRevenueMinor ?? 0), 0) : null,
        casesWithoutAgencyRevenue: e.filter((x) => x.agencyRevenueMinor === null).length,
        feeCollectionsMinor: d.fees.filter((f) => f.currency === currency && f.providerPartyRef === orgRef).reduce((a, f) => a + f.collectedMinor, 0),
        outstandingReceivablesMinor: receivable.reduce((a, f) => a + f.amountMinor - f.collectedMinor, 0),
        receivableAgeing: businessMetrics.ageReceivables(dated.map((f) => ({ balanceMinor: f.amountMinor - f.collectedMinor, currency, dueDate: f.dueAt!.toISOString().slice(0, 10) })), new Date().toISOString().slice(0, 10), currency).buckets,
        platformAndPartnerFeesPayableMinor: payable.reduce((a, f) => a + f.amountMinor - f.collectedMinor, 0),
        supplierLiabilitiesMinor: null,
        contributionMarginMinor: complete.length ? complete.reduce((a, x) => a + x.contributionMarginMinor!, 0) : null,
        casesWithIncompleteCosts: e.length - complete.length,
        costs: { surgeon: costOf('SURGEON'), hospital: costOf('HOSPITAL'), accommodation: costOf('ACCOMMODATION'), transport: costOf('TRANSPORT'), coordinator: costOf('COORDINATOR_LABOUR'), marketing: costOf('MARKETING') },
        refundsMinor: -d.payments.filter((p) => p.currency === currency && p.amountMinor < 0).reduce((a, p) => a + p.amountMinor, 0),
      };
    });
    const packages = Object.values(eco.reduce<Record<string, { templateId: string; currency: string; cases: number; completeCases: number; marginMinor: number }>>((m, e) => {
      const k = `${e.templateId}:${e.currency}`;
      const p = (m[k] ??= { templateId: e.templateId, currency: e.currency, cases: 0, completeCases: 0, marginMinor: 0 });
      p.cases += 1;
      if (e.contributionMarginMinor !== null) { p.completeCases += 1; p.marginMinor += e.contributionMarginMinor; }
      return m;
    }, {})).map((p) => ({ ...p, marginMinor: p.completeCases ? p.marginMinor : null }));
    return {
      orgRef,
      leads: d.cases.length,
      conversionBps: d.cases.length ? Math.floor((d.accepted.size * 10_000) / d.cases.length) : null,
      activeCases: d.cases.filter((c) => ACTIVE(c.journeyStatus)).length,
      acquisitionSources: by(d.ids, (id) => [...d.attributions].reverse().find((a) => a.caseId === id)?.source ?? 'NOT_RECORDED'),
      coordinatorLoad: by(d.cases.filter((c) => ACTIVE(c.journeyStatus)), (c) => c.coordinatorRef ?? 'UNASSIGNED'),
      partnerPerformance: by(d.cases, (c) => c.facilityRef ?? 'UNASSIGNED'),
      operationalExceptions: d.travel.filter((t) => ['REQUESTED', 'HOLD'].includes(t.status)).length,
      money,
      packages,
      caseEconomics: eco,
    };
  }

  // ── Action center: Detect → … → Verify ───────────────────────────────────
  async refreshActions(u: AuthUser, orgRef: string, input: D.RefreshDto) {
    await this.agency(u, orgRef);
    const d = await this.load(orgRef);
    const now = Date.now();
    const stale = input.stalledCaseDays ?? 14;
    const load = input.maxActiveCasesPerCoordinator;
    const found: Array<{ ruleId: string; ref: string; category: businessMetrics.DetectedIssue['category']; severity: 'P0' | 'P1' | 'P2'; evidence: string[]; recommendation: string }> = [];
    const add = (ruleId: string, ref: string, category: businessMetrics.DetectedIssue['category'], severity: 'P0' | 'P1' | 'P2', evidence: string[], recommendation: string) => found.push({ ruleId, ref, category, severity, evidence, recommendation });
    for (const e of this.economics(orgRef, d)) if (e.contributionMarginMinor !== null && e.contributionMarginMinor < 0) add('UNPROFITABLE_PACKAGE', e.caseId, 'financial', 'P1', [`case:${e.caseId}`, `package:${e.templateId}`], 'Review supplier costs and package price');
    for (const f of d.fees) if (f.providerPartyRef === orgRef && f.state === 'INVOICED' && f.dueAt && f.dueAt.getTime() < now) add('DELAYED_COLLECTION', f.id, 'financial', 'P1', [`fee:${f.id}`], 'Follow the agreed collection process');
    for (const t of d.travel) {
      if (!['REQUESTED', 'HOLD'].includes(t.status) || !t.startsAt || t.startsAt.getTime() - now > 48 * 3_600_000) continue;
      add(t.kind === 'TRANSPORT' ? 'TRANSFER_NOT_CONFIRMED' : 'ACCOMMODATION_NOT_CONFIRMED', t.id, 'operational', 'P0', [`reservation:${t.id}`], 'Confirm with the supplier or arrange an alternative');
    }
    if (load !== undefined) {
      const counts = d.cases.filter((c) => ACTIVE(c.journeyStatus) && c.coordinatorRef).reduce<Record<string, number>>((m, c) => { m[c.coordinatorRef!] = (m[c.coordinatorRef!] ?? 0) + 1; return m; }, {});
      for (const [ref, n] of Object.entries(counts)) if (n > load) add('COORDINATOR_OVERLOAD', ref, 'operational', 'P2', [`coordinator:${ref}`, `active:${n}`], 'Rebalance cases between coordinators');
    }
    for (const c of d.cases) if (ACTIVE(c.journeyStatus) && now - c.updatedAt.getTime() > stale * 86_400_000) add('CASE_STALLED', c.id, 'operational', 'P2', [`case:${c.id}`], 'Contact the patient and the facility about the next step');
    const contracts = await this.prisma.travelSupplierContract.findMany({ where: { agencyId: orgRef }, select: { supplierId: true, version: true, ratesJson: true } });
    for (const p of supplierPriceIncreases(contracts)) add('SUPPLIER_PRICE_INCREASE', `${p.supplierId}:v${p.version}:${p.key}`, 'financial', 'P2', [`supplier:${p.supplierId}`, `rate:${p.key}`, `from:${p.fromMinor}`, `to:${p.toMinor}`, p.currency], 'Review the new supplier rate against package prices');
    const cancelled = d.cases.filter((c) => /CANCEL/.test(c.journeyStatus));
    if (input.cancellationAlertCount !== undefined && cancelled.length >= input.cancellationAlertCount) add('REPEATED_CANCELLATIONS', orgRef, 'customer', 'P2', cancelled.map((c) => `case:${c.id}`), 'Review cancellation reasons; cancellation is not fraud');
    const alerts = await this.prisma.raAlert.findMany({ where: { caseId: { in: d.ids }, status: { in: ['SUSPECTED', 'UNDER_REVIEW', 'CONFIRMED'] } } });
    for (const a of alerts) add(a.ruleId === 'MISSING_PARTNER_REPORT' ? 'MISSING_PARTNER_STATEMENT' : 'UNRESOLVED_REVENUE_EXCEPTION', a.id, 'financial', a.severity === 'CRITICAL' ? 'P0' : 'P1', [`alert:${a.id}`], 'Review the evidence and open or follow the investigation');

    let created = 0;
    for (const f of found) {
      const issue = businessMetrics.detectIssue({ issueId: `${f.ruleId}:${f.ref}`, category: f.category, severity: f.severity, ruleId: f.ruleId, orgRef, detectedAt: new Date().toISOString(), evidence: f.evidence, requiresApproval: f.severity === 'P0' });
      const r = await this.prisma.raAction.createMany({ data: [{ orgRef, ruleId: issue.ruleId, issueKey: `${orgRef}:${issue.issueId}`, category: issue.category, severity: issue.severity, evidence: issue.evidence, recommendation: f.recommendation, status: issue.status }], skipDuplicates: true });
      created += r.count;
    }
    return { detected: found.length, created };
  }

  async actions(u: AuthUser, orgRef: string) {
    await this.agency(u, orgRef);
    return this.prisma.raAction.findMany({ where: { orgRef }, orderBy: [{ severity: 'asc' }, { createdAt: 'desc' }] });
  }

  async transition(u: AuthUser, orgRef: string, id: string, input: D.ActionDto) {
    await this.agency(u, orgRef);
    const a = await this.prisma.raAction.findFirst({ where: { id, orgRef } });
    if (!a) throw notFound('RA_ACTION_NOT_FOUND', 'Not found');
    if (!businessMetrics.canTransitionAction(a.status as businessMetrics.ActionStatus, input.to as businessMetrics.ActionStatus)) throw conflict('RA_BAD_TRANSITION', `cannot move from ${a.status} to ${input.to}`);
    const data: Prisma.RaActionUpdateInput = { status: input.to };
    if (input.to === 'ASSIGNED') data.assigneeSub = input.assigneeSub ?? u.sub;
    if (input.to === 'APPROVED') { assertSecondPerson(a.assigneeSub, u.sub); data.approvedBy = u.sub; }
    if (input.to === 'VERIFIED') {
      // completing is not value: only a measured outcome checked by someone else counts
      if (!input.measuredOutcome) throw badRequest('RA_OUTCOME_REQUIRED', 'a measured outcome is required');
      assertSecondPerson(a.assigneeSub, u.sub);
      Object.assign(data, { measuredOutcome: input.measuredOutcome, verifiedBy: u.sub });
    }
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.raAction.updateMany({ where: { id, status: a.status }, data: data as Prisma.RaActionUpdateManyMutationInput });
      if (!done.count) throw conflict('RA_STALE', 'The action changed meanwhile');
      await audit(tx, u.sub, 'ra.action_transition', 'RaAction', id, { from: a.status, to: input.to });
      return tx.raAction.findUniqueOrThrow({ where: { id } });
    });
  }

  /** Simulation on figures the agency supplies; nothing is stored or executed. */
  async twin(u: AuthUser, orgRef: string, input: D.TwinDto) {
    await this.agency(u, orgRef);
    return twinSimulate(input.baseline, input.change);
  }
}
