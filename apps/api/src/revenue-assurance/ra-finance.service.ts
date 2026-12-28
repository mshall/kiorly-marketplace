import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { AuditReads, auditReadsFor, type AuditReadPort } from '../marketplace-audit/marketplace-audit-public';
import { reconcile } from '@kiorly/engines';
import type { Prisma } from '@kiorly/prisma-client';
import { PrismaService, Tx } from '@kiorly/platform/prisma/prisma.service';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { ledger, PayService, postLedgerTx, reverseLedgerTx } from '@kiorly/platform/pay/pay-public';
import type { FeeTerms } from './ra-rules';
import { AgreementRow, agreementTerms, applicableAgreements, entitlementFor, loadCase } from './ra-dossier';
import { assertSecondPerson, audit, coveredCaseIds, ensureRaCase, lock, parseDate, record, requireParty, sha256 } from './ra.shared';
import type * as D from './revenue-assurance.dto';

/** Credit-normal account of the canonical Kiorly Pay ledger for surgical service fees received through a payment rail. Not a second ledger. */
export const SURGICAL_FEE_ACCOUNT = 'SURGICAL_SERVICE_FEES';

/** What the Pay owner (the provider service) answers about a fee payment. */
export interface FeePaymentView { id: string; status: string; amountMinor: number; currency: string; purpose: string | null; orderRef: string | null; sub: string | null; refundedMinor: number; checkoutUrl: string | null }
/**
 * SVC.payOrder (DEFECT-24): with the provider split ON, Pay lives in the provider service, so a fee payment is created, read, posted and reversed THERE (fake checkout, intents, webhooks, receipts and refunds then reach the same owner).
 * Unbound (single-database topology, where this process embeds the only Pay), the same operations run on the local PayService and ledger as before.
 */
export interface PayOrderPort {
  createOrderIntent(i: { orderRef: string; sub: string; partnerId: string; amountMinor: number; collectedMinor: number; currency: string }): Promise<FeePaymentView>;
  getIntent(paymentId: string): Promise<FeePaymentView | null>;
  postFeeReceived(i: { feeId: string; paymentId: string; amountMinor: number }): Promise<{ ledgerKey: string; posted: boolean }>;
  reverseFeeLedger(i: { ledgerKey: string; reason?: string }): Promise<{ reversed: boolean }>;
}
const OPEN_STATES = ['ELIGIBLE', 'PENDING_APPROVAL', 'INVOICED', 'DISPUTED'];

/** Layers 4, 5, 7, 8: quotation-bound entitlement, fee lifecycle, ledger posting and partner statement reconciliation. */
@Injectable()
export class RaFinanceService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly pay: PayService, @Optional() @Inject(SVC.payOrder) private readonly payOrder?: PayOrderPort, @Optional() private readonly auditRd?: AuditReads) {}
  private get reads(): AuditReadPort { return auditReadsFor(this.prisma, this.auditRd); }

  onModuleInit() {
    // With the Pay owner remote (payOrder bound) the capture happens in the provider service, which reports it through SVC.raFeeCapture (RaFeeCaptureHandle); this process registers no Pay handler then.
    if (!this.payOrder) this.pay.onOrderCaptured('SURGICAL_FEE', async (p) => { await this.onPaymentCaptured(p); });
  }

  /**
   * A captured fee payment arrives (local handler, or the provider's report). Applies it to the fee exactly once per payment and answers whether the money was applied; a fee that was waived, reversed or already settled
   * keeps the money held for finance to refund and nothing is forced into it. A replay answers what the first call did.
   */
  async onPaymentCaptured(p: { paymentId: string; orderRef: string; amountMinor: number }): Promise<{ applied: boolean }> {
    const prior = await this.prisma.raFeeEvent.findUnique({ where: { entryKey: `collect:${p.paymentId}` } });
    if (prior) return { applied: prior.feeId === p.orderRef && prior.amountMinor === p.amountMinor };
    const f = await this.prisma.raFee.findUnique({ where: { id: p.orderRef } });
    if (!f || f.state !== 'INVOICED' || f.collectedMinor + p.amountMinor > f.amountMinor) {
      if (f) await audit(this.prisma, 'system', 'surgical.fee.payment_unapplied', 'RaFee', f.id, { paymentId: p.paymentId, state: f.state });
      return { applied: false };
    }
    await this.collect({ sub: 'system' } as AuthUser, f.id, { paymentId: p.paymentId, amountMinor: p.amountMinor, evidenceRef: `pay:${p.paymentId}` }, false);
    return { applied: true };
  }

  /** Layer 5: the paying partner settles an invoiced fee through Kiorly Pay. The capture is what records the collection. */
  async checkout(u: AuthUser, partyRef: string, feeId: string) {
    await requireParty(this.prisma, u, partyRef);
    const f = await this.prisma.raFee.findUnique({ where: { id: feeId } });
    if (!f || f.payerPartyRef !== partyRef) throw notFound('RA_FEE_NOT_FOUND', 'Fee not found');
    if (f.state !== 'INVOICED') throw conflict('RA_BAD_STATE', 'Only an invoiced fee can be paid');
    const open = { orderRef: f.id, sub: u.sub, partnerId: `ra:${f.id}`, amountMinor: f.amountMinor - f.collectedMinor, currency: f.currency };
    const intent = this.payOrder ? await this.payOrder.createOrderIntent({ ...open, collectedMinor: f.collectedMinor }) : await this.pay.createOrderIntent({ ...open, purpose: 'SURGICAL_FEE' });
    await audit(this.prisma, u.sub, 'surgical.fee.checkout_opened', 'RaFee', f.id, { paymentId: intent.id });
    return { paymentId: intent.id, status: intent.status, amountMinor: intent.amountMinor, currency: intent.currency, checkoutUrl: intent.checkoutUrl };
  }

  private async data(caseId: string) {
    const d = await loadCase(this.prisma, caseId, this.reads);
    if (!d) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
    return d;
  }

  /** Read-only preview: what each applicable agreement would owe, or why nothing is owed. Estimates are not revenue. */
  async evaluate(caseId: string) {
    const d = await this.data(caseId);
    const agreements = await applicableAgreements(this.prisma, d);
    return {
      caseId,
      label: 'PREVIEW_NOT_REVENUE',
      results: agreements.map((a) => {
        const fee = d.fees.find((f) => f.agreementKey === a.agreementKey);
        return { agreementKey: a.agreementKey, agreementVersion: a.version, payerPartyRef: a.payerPartyRef, posted: fee ? { id: fee.id, state: fee.state, amountMinor: fee.amountMinor } : null, entitlement: entitlementFor(d, agreementTerms(a)) };
      }),
    };
  }

  /** Posts the one fee obligation of (case, agreement) together with the immutable snapshot of the terms used. Replays return the existing row. */
  async postFee(u: AuthUser, caseId: string, agreementKey: string) {
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:fee:${caseId}:${agreementKey}`);
      const existing = await tx.raFee.findUnique({ where: { caseId_agreementKey: { caseId, agreementKey } } });
      if (existing) return existing;
      const d = await loadCase(tx, caseId, this.reads);
      if (!d) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
      const a: AgreementRow | undefined = (await applicableAgreements(tx, d)).find((x) => x.agreementKey === agreementKey);
      if (!a) throw badRequest('RA_AGREEMENT_NOT_APPLICABLE', 'No approved agreement applies to this case');
      const e = entitlementFor(d, agreementTerms(a));
      if (e.status !== 'ELIGIBLE') throw conflict('RA_NOT_ELIGIBLE', 'No fee is owed on this evidence', { reason: e.reason, status: e.status });
      await ensureRaCase(tx, caseId, u.sub);
      const attribution = d.attributions.at(-1)!;
      const terms = { feeType: a.feeType, terms: a.terms, coveredSources: a.coveredSources, coveredProcedures: a.coveredProcedures, basisComponents: a.basisComponents, currency: a.currency, effectiveFrom: a.effectiveFrom.toISOString(), effectiveTo: a.effectiveTo?.toISOString() ?? null, quoteHash: d.accepted!.quoteHash, signedDocumentHash: a.signedDocumentHash };
      const snap = await tx.raContractSnapshot.create({ data: { caseId, quotationId: d.accepted!.quotationId, quotationRevision: d.accepted!.revision, agreementKey, agreementVersion: a.version, attributionVersion: attribution.version, terms: terms as Prisma.InputJsonValue, hash: sha256(terms), createdBy: u.sub } });
      const fee = await tx.raFee.create({ data: { caseId, agreementKey, snapshotId: snap.id, payerPartyRef: a.payerPartyRef, providerPartyRef: a.providerPartyRef, currency: e.currency, basisMinor: e.basisMinor, amountMinor: e.amountMinor, state: 'ELIGIBLE', preparedBy: u.sub, explanation: e.reasons as Prisma.InputJsonValue } });
      await this.event(tx, fee.id, `posted:${caseId}:${agreementKey}`, 'POSTED', e.amountMinor, u.sub);
      await audit(tx, u.sub, 'surgical.fee.eligible', 'RaFee', fee.id, { caseId, agreementKey, amountMinor: e.amountMinor, currency: e.currency });
      await record(tx, 'SurgicalFeeStateChanged', 'SurgicalCase', caseId, { caseId, feeId: fee.id, state: 'ELIGIBLE' }, `${fee.id}:ELIGIBLE`);
      return fee;
    });
  }

  private event(tx: Tx, feeId: string, entryKey: string, kind: string, amountMinor: number, actorSub: string, extra: { reason?: string; evidenceRef?: string; ledgerKey?: string } = {}) {
    return tx.raFeeEvent.create({ data: { feeId, entryKey, kind, amountMinor, actorSub, ...extra } });
  }

  private async lockedFee(tx: Tx, id: string) {
    await lock(tx, `ra:feeid:${id}`);
    const f = await tx.raFee.findUnique({ where: { id } });
    if (!f) throw notFound('RA_FEE_NOT_FOUND', 'Fee not found');
    return f;
  }

  private async move(tx: Tx, id: string, version: number, data: Prisma.RaFeeUpdateManyMutationInput) {
    const r = await tx.raFee.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
    if (!r.count) throw conflict('RA_STALE', 'The fee changed meanwhile');
    const f = await tx.raFee.findUniqueOrThrow({ where: { id } });
    await record(tx, 'SurgicalFeeStateChanged', 'SurgicalCase', f.caseId, { caseId: f.caseId, feeId: f.id, state: f.state }, `${f.id}:${f.state}:${f.version}`);
    return f;
  }

  async proposeInvoice(u: AuthUser, id: string, invoiceRef: string) {
    return this.prisma.$transaction(async (tx) => {
      const f = await this.lockedFee(tx, id);
      if (f.state !== 'ELIGIBLE') throw conflict('RA_BAD_STATE', 'Only an eligible fee can be invoiced');
      await this.event(tx, id, `invoice-proposed:${id}:${f.version}`, 'INVOICE_PROPOSED', f.amountMinor, u.sub, { evidenceRef: invoiceRef });
      return this.move(tx, id, f.version, { state: 'PENDING_APPROVAL', invoiceRef, preparedBy: u.sub });
    });
  }

  async approveInvoice(u: AuthUser, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const f = await this.lockedFee(tx, id);
      if (f.state !== 'PENDING_APPROVAL') throw conflict('RA_BAD_STATE', 'No invoice is awaiting approval');
      assertSecondPerson(f.preparedBy, u.sub);
      const snap = await tx.raContractSnapshot.findUniqueOrThrow({ where: { id: f.snapshotId } });
      const days = (snap.terms as { terms?: FeeTerms }).terms?.settlementDays;
      await this.event(tx, id, `invoiced:${id}`, 'INVOICED', f.amountMinor, u.sub, { evidenceRef: f.invoiceRef ?? undefined });
      await audit(tx, u.sub, 'surgical.fee.invoiced', 'RaFee', id, { invoiceRef: f.invoiceRef });
      // no settlement term in the agreement means no due date: nothing is ever reported overdue by assumption
      return this.move(tx, id, f.version, { state: 'INVOICED', dueAt: days === undefined ? null : new Date(Date.now() + days * 86_400_000) });
    });
  }

  /**
   * Records money received. With `paymentId` the money is a captured Kiorly Pay payment made for this fee and is posted to the canonical ledger;
   * with only a bank reference it is recorded for manual reconciliation and no ledger entry is claimed.
   */
  async collect(u: AuthUser, id: string, input: D.CollectDto, postFeeLegs = true) {
    const key = `collect:${input.paymentId ?? sha256([input.evidenceRef])}`;
    // the Pay owner is remote: its payment is read over the port before the fee transaction (a transaction never crosses services)
    const remote = input.paymentId && this.payOrder ? await this.payOrder.getIntent(input.paymentId) : undefined;
    const out = await this.prisma.$transaction(async (tx) => {
      const f = await this.lockedFee(tx, id);
      const prior = await tx.raFeeEvent.findUnique({ where: { entryKey: key } });
      if (prior) {
        if (prior.feeId !== id || prior.amountMinor !== input.amountMinor) throw conflict('RA_CONFLICTING_REPLAY', 'This payment was already recorded differently');
        return { fee: f, ledgerKey: prior.ledgerKey ?? undefined };
      }
      if (f.state !== 'INVOICED') throw conflict('RA_BAD_STATE', 'Only an invoiced fee can be collected');
      if (f.collectedMinor + input.amountMinor > f.amountMinor) throw badRequest('RA_OVERCOLLECTION', 'More than the outstanding amount');
      let ledgerKey: string | undefined;
      if (input.paymentId) {
        const p = this.payOrder ? remote : await tx.paymentIntent.findUnique({ where: { id: input.paymentId } });
        if (!p || p.status !== 'CAPTURED' || p.purpose !== 'SURGICAL_FEE' || p.orderRef !== id) throw conflict('RA_PAYMENT_NOT_FOR_FEE', 'No captured payment for this fee');
        if (p.currency !== f.currency || p.amountMinor !== input.amountMinor) throw conflict('RA_PAYMENT_MISMATCH', 'Payment amount or currency differs');
        ledgerKey = `ra-fee:${id}:${p.id}`;
        if (!this.payOrder) { // single database: this process holds the payment, so the ledger legs commit with the fee
          const lp = p as unknown as { id: string; operatingModel: string | null; clinicId: string; merchantId: string | null };
          await postLedgerTx(tx, { key: ledgerKey, kind: 'SURGICAL_FEE_RECEIVED', paymentId: lp.id, currency: f.currency, // the capture already booked PSP receivable -> held; collecting only moves held funds to fee revenue
          postings: [{ account: ledger.bookFor(lp.operatingModel, lp.clinicId, lp.merchantId).held, debit: input.amountMinor, credit: 0 }, { account: SURGICAL_FEE_ACCOUNT, debit: 0, credit: input.amountMinor }] });
        }
      }
      await this.event(tx, id, key, 'COLLECTED', input.amountMinor, u.sub, { evidenceRef: input.evidenceRef, ledgerKey });
      await audit(tx, u.sub, 'surgical.fee.collected', 'RaFee', id, { amountMinor: input.amountMinor, ledgerPosted: !!ledgerKey });
      const collected = f.collectedMinor + input.amountMinor;
      return { fee: await this.move(tx, id, f.version, { collectedMinor: collected, state: collected >= f.amountMinor ? 'COLLECTED' : 'INVOICED' }), ledgerKey };
    });
    // the Pay owner posts the fee legs on ITS ledger, keyed per (fee, payment): a replay of a collection whose first post failed completes it
    if (postFeeLegs && this.payOrder && input.paymentId && out.ledgerKey) await this.payOrder.postFeeReceived({ feeId: id, paymentId: input.paymentId, amountMinor: input.amountMinor });
    return out.fee;
  }

  async proposeAdjustment(u: AuthUser, id: string, input: D.AdjustDto) {
    return this.prisma.$transaction(async (tx) => {
      const f = await this.lockedFee(tx, id);
      if (!this.adjustable(f.state, input.kind)) throw conflict('RA_BAD_STATE', 'This adjustment is not possible in the current state');
      await this.event(tx, id, `adjust-proposed:${id}:${f.version}`, `PROPOSED_${input.kind}`, 0, u.sub, { reason: input.reason });
      return this.move(tx, id, f.version, {});
    });
  }
  private adjustable(state: string, kind: string) {
    if (kind === 'REVERSE') return [...OPEN_STATES, 'COLLECTED'].includes(state);
    return OPEN_STATES.includes(state); // WAIVE / WRITE_OFF only what has not been collected
  }
  async approveAdjustment(u: AuthUser, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const f = await this.lockedFee(tx, id);
      const events = await tx.raFeeEvent.findMany({ where: { feeId: id }, orderBy: { at: 'asc' } });
      const proposal = [...events].reverse().find((e) => e.kind.startsWith('PROPOSED_'));
      if (!proposal || events.some((e) => e.entryKey === `adjusted:${proposal.entryKey}`)) throw conflict('RA_NOT_PENDING', 'No adjustment is awaiting approval');
      assertSecondPerson(proposal.actorSub, u.sub);
      const kind = proposal.kind.slice('PROPOSED_'.length);
      if (!this.adjustable(f.state, kind)) throw conflict('RA_BAD_STATE', 'The fee changed since the proposal');
      if (kind === 'REVERSE') for (const e of events) if (e.ledgerKey) { // the legs live on the Pay owner's ledger when it is remote; a keyed, replay-safe reversal inside the lock (a failure rolls the approval back)
        if (this.payOrder) await this.payOrder.reverseFeeLedger({ ledgerKey: e.ledgerKey, reason: proposal.reason ?? 'surgical fee reversed' });
        else await reverseLedgerTx(tx, e.ledgerKey, proposal.reason ?? 'surgical fee reversed');
      }
      const state = kind === 'WAIVE' ? 'WAIVED' : kind === 'REVERSE' ? 'REVERSED' : 'WRITTEN_OFF';
      await this.event(tx, id, `adjusted:${proposal.entryKey}`, state, f.amountMinor, u.sub, { reason: proposal.reason ?? undefined });
      await audit(tx, u.sub, `surgical.fee.${state.toLowerCase()}`, 'RaFee', id, { reason: proposal.reason });
      return this.move(tx, id, f.version, { state });
    });
  }

  fees(where: { state?: string; payerPartyRef?: string; caseId?: string } = {}) {
    return this.prisma.raFee.findMany({ where, orderBy: { createdAt: 'asc' } });
  }
  feeEvents(feeId: string) {
    return this.prisma.raFeeEvent.findMany({ where: { feeId }, orderBy: { at: 'asc' } });
  }

  // ── Layer 7: partner statements ─────────────────────────────────────────
  async submitStatement(u: AuthUser, input: D.StatementDto) {
    const { kind } = await requireParty(this.prisma, u, input.partnerRef);
    const periodStart = parseDate(input.periodStart, 'periodStart');
    const periodEnd = parseDate(input.periodEnd, 'periodEnd');
    if (periodEnd <= periodStart) throw badRequest('RA_PERIOD_INVALID', 'periodEnd must follow periodStart');
    const sum = (k: 'feeMinor' | 'refundMinor' | 'paidMinor') => input.lines.reduce((a, l) => a + (l[k] ?? 0), 0);
    if (input.openingMinor + sum('feeMinor') - sum('refundMinor') - sum('paidMinor') !== input.closingMinor) throw badRequest('RA_STATEMENT_UNBALANCED', 'closing must equal opening plus fees minus refunds minus payments');
    const fileHash = sha256({ ...input, lines: input.lines });
    // data minimisation: a line is kept only when it names a case this partner is already party to; anything else is counted and dropped
    const covered = new Set(await coveredCaseIds(this.prisma, input.partnerRef, kind));
    const refs = await this.prisma.raCase.findMany({ where: { externalRef: { in: input.lines.map((l) => l.caseRef) } } });
    const byRef = new Map(refs.filter((r) => covered.has(r.caseId)).map((r) => [r.externalRef, r.caseId]));
    const kept = input.lines.filter((l) => byRef.has(l.caseRef));
    if (new Set(kept.map((l) => l.caseRef)).size !== kept.length) throw badRequest('RA_DUPLICATE_LINE', 'a case appears twice');
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:stmt:${input.partnerRef}`);
      if (await tx.raStatement.findUnique({ where: { partnerRef_fileHash: { partnerRef: input.partnerRef, fileHash } } })) throw conflict('RA_DUPLICATE_STATEMENT', 'This statement was already submitted');
      const version = (await tx.raStatement.count({ where: { partnerRef: input.partnerRef, periodStart } })) + 1;
      const s = await tx.raStatement.create({ data: { partnerRef: input.partnerRef, partnerKind: kind, currency: input.currency, periodStart, periodEnd, fileHash, version, openingMinor: input.openingMinor, closingMinor: input.closingMinor, rejectedLines: input.lines.length - kept.length, submittedBy: u.sub } });
      await tx.raStatementLine.createMany({ data: kept.map((l, i) => ({ statementId: s.id, lineNo: i + 1, caseId: byRef.get(l.caseRef)!, serviceCompleted: l.serviceCompleted, completedOn: l.completedOn ? parseDate(l.completedOn, 'completedOn') : null, invoiceRef: l.invoiceRef, invoiceAmountMinor: l.invoiceAmountMinor, feeMinor: l.feeMinor ?? 0, refundMinor: l.refundMinor ?? 0, paidMinor: l.paidMinor ?? 0 })) });
      await audit(tx, u.sub, 'ra.statement_submitted', 'RaStatement', s.id, { partnerRef: s.partnerRef, version, rejectedLines: s.rejectedLines });
      return s;
    });
  }

  async statements(partnerRef?: string) {
    return this.prisma.raStatement.findMany({ where: partnerRef ? { partnerRef } : {}, orderBy: { createdAt: 'desc' } });
  }
  async partnerStatements(u: AuthUser, partnerRef: string) {
    await requireParty(this.prisma, u, partnerRef);
    return this.statements(partnerRef);
  }

  /** Checker: matches the statement against the posted obligations. It records completion reports; it posts no money. */
  async decideStatement(u: AuthUser, id: string, approve: boolean) {
    return this.prisma.$transaction(async (tx) => {
      await lock(tx, `ra:stmtid:${id}`);
      const s = await tx.raStatement.findUnique({ where: { id } });
      if (!s) throw notFound('RA_STATEMENT_NOT_FOUND', 'Not found');
      assertSecondPerson(s.submittedBy, u.sub);
      if (s.state !== 'SUBMITTED') throw conflict('RA_NOT_PENDING', 'Already decided');
      if (!approve) return tx.raStatement.update({ where: { id }, data: { state: 'REJECTED', approvedBy: u.sub, approvedAt: new Date() } });
      const lines = await tx.raStatementLine.findMany({ where: { statementId: id } });
      const fees = await tx.raFee.findMany({ where: { payerPartyRef: s.partnerRef, currency: s.currency, state: { notIn: ['REVERSED', 'WAIVED'] } } });
      const refs = new Map((await tx.raCase.findMany({ where: { caseId: { in: [...fees.map((f) => f.caseId), ...lines.map((l) => l.caseId)] } } })).map((r) => [r.caseId, r.externalRef]));
      const day = (x: Date) => x.toISOString().slice(0, 10);
      const result = reconcile.reconcile(
        fees.map((f) => ({ id: f.id, amountMinor: f.amountMinor, reference: refs.get(f.caseId)!, date: day(f.createdAt) })),
        lines.filter((l) => l.feeMinor > 0).map((l) => ({ id: l.id, amountMinor: l.feeMinor, reference: refs.get(l.caseId)!, date: day(l.completedOn ?? s.periodEnd) })),
        3650,
      );
      const amountDiffers = result.matches.filter((m) => fees.find((f) => f.id === m.ledgerId)!.amountMinor !== lines.find((l) => l.id === m.lineId)!.feeMinor);
      for (const l of lines.filter((x) => x.serviceCompleted)) {
        await tx.raEvidence.create({ data: { caseId: l.caseId, category: s.partnerKind === 'AGENCY' ? 'AGENCY_SERVICE_FULFILLED' : 'PROCEDURE_COMPLETED', sourceKind: s.partnerKind === 'AGENCY' ? 'AGENCY' : 'HOSPITAL', sourceOrgRef: s.partnerRef, originRef: l.invoiceRef ? `invoice:${l.invoiceRef}` : `statement:${id}:${l.lineNo}`, claim: 'OCCURRED', occurredAt: l.completedOn ?? s.periodEnd, evidenceRef: `statement:${id}:${l.lineNo}`, actorSub: s.submittedBy } });
      }
      await audit(tx, u.sub, 'surgical.reconciliation.completed', 'RaStatement', id, { matched: result.matches.length, differing: amountDiffers.length });
      return tx.raStatement.update({ where: { id }, data: { state: 'APPROVED', approvedBy: u.sub, approvedAt: new Date(), reconciliation: { ...result, amountDiffers } as unknown as Prisma.InputJsonValue } });
    });
  }
}
