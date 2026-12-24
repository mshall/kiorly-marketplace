import { Injectable, Inject } from '@nestjs/common';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest, conflict, notFound, unavailable } from '@kiorly/platform/common/errors';
import { PayControlPlaneService, PayOrchestratorService, type PayFact } from '@kiorly/platform/pay/pay-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PAY_OWNER_IS_REMOTE, PAY_READS, type PayReads } from '../common/pay-reads-provider';
import { PassportFinanceService } from './passport-finance.service';
import { planTotals, remainingFor, splitInstallments, validatePlanRequest, type PaymentFact, type PlanKind } from './passport-finance-core';

export type IssuePlanInput = { bookingId: string; idempotencyKey: string; kind: PlanKind; totalMinor: number; sellerName: string; currency?: string; count?: number; firstDueAt: string; intervalDays?: number; serviceLabel?: string };
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const PLAN_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Plan issuing by the provider and payment links bound to an instalment (PASSPORT_SCALE_01 s15, ps-06 phase 2). Issuing states an obligation and creates no charge. A
 * charge exists only when the patient (or the named family payer) asks for a payment link for one instalment: it is an ordinary Kiorly Pay payment link, created through the
 * orchestrator, and its payment is recorded on that instalment. The provider is the authenticated organisation and must own the booking the plan is for.
 */
@Injectable()
export class PassportFinanceIssueService {
  constructor(private readonly prisma: PrismaService, private readonly fin: PassportFinanceService, private readonly pay: PayOrchestratorService, private readonly cp: PayControlPlaneService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, @Inject(PAY_READS) private readonly payReads: PayReads, @Inject(PAY_OWNER_IS_REMOTE) private readonly payOwnerIsRemote: boolean) {}

  async issue(orgRef: string, b: IssuePlanInput, now = new Date()): Promise<ReturnType<PassportFinanceIssueService['providerShape']>> {
    if (!b.idempotencyKey || b.idempotencyKey.length < 8 || b.idempotencyKey.length > 120) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey (8-120 characters) is required');
    if (!b.sellerName?.trim() || b.sellerName.length > 120) throw badRequest('SELLER_NAME_REQUIRED', 'sellerName is required (up to 120 characters)');
    const booking = await this.bookingReads.findUnique({ where: { id: b.bookingId } });
    if (!booking || (booking.clinicId !== orgRef && booking.tenantId !== orgRef)) throw notFound('BOOKING_NOT_FOUND', 'Booking not found'); // another organisation's booking is the same 404
    const firstDueAt = new Date(b.firstDueAt);
    const req = { kind: b.kind, currency: b.currency ?? booking.currency, totalMinor: b.totalMinor, count: b.count ?? 1, firstDueAt, intervalDays: b.intervalDays ?? 30 };
    const v = validatePlanRequest(req, now);
    if (!v.ok) throw badRequest(v.code, `Plan refused: ${v.code}`);
    const prior = await this.prisma.passportPaymentPlan.findUnique({ where: { sellerOrgId_idempotencyKey: { sellerOrgId: orgRef, idempotencyKey: b.idempotencyKey } }, include: { installments: { orderBy: { seq: 'asc' } } } });
    if (prior) {
      if (prior.bookingId !== b.bookingId || prior.totalMinor !== b.totalMinor || prior.kind !== b.kind) throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotencyKey was used for a different plan');
      return this.providerShape(prior);
    }
    const dep = booking.dependantId ? await this.prisma.dependant.findUnique({ where: { id: booking.dependantId }, select: { nameEn: true } }) : null;
    const rows = splitInstallments(b.totalMinor, req.count, firstDueAt, req.intervalDays);
    try {
      const plan = await this.prisma.passportPaymentPlan.create({
        data: {
          sellerOrgId: orgRef, sellerName: b.sellerName.trim(), patientSub: booking.sub, forName: dep?.nameEn ?? null, currency: req.currency, totalMinor: b.totalMinor, kind: b.kind,
          status: b.kind === 'QUOTE' ? 'QUOTE' : 'ISSUED', serviceLabel: b.serviceLabel?.slice(0, 160) ?? null, bookingId: b.bookingId, idempotencyKey: b.idempotencyKey,
          installments: { create: rows.map((r) => ({ seq: r.seq, dueAt: r.dueAt, amountMinor: r.amountMinor })) },
        },
        include: { installments: { orderBy: { seq: 'asc' } } },
      });
      return this.providerShape(plan);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return this.issue(orgRef, b, now); // a concurrent request with the same key won the race
      throw e;
    }
  }

  private providerShape(p: { id: string; kind: string; status: string; currency: string; totalMinor: number; installments: { seq: number; dueAt: Date; amountMinor: number }[] }) {
    return { id: p.id, kind: p.kind, status: p.status, currency: p.currency, totalMinor: p.totalMinor, installments: p.installments.map((i) => ({ seq: i.seq, dueAt: i.dueAt, amountMinor: i.amountMinor })) };
  }

  /**
   * The payer's own payments list, receipts and refunds: the Pay owner attaches the subject to a payment that has none (SVC.payReads claimSub; never overwrites; the same subject again is a success).
   * Pay in this process: a payment already held by another subject is left alone, as before. Pay owned by another service: FAIL CLOSED. A claim that conflicts (another payer holds it) or finds no payment
   * at the owner (the link was opened by this service's own orchestrator, which is not yet routed to the owner) is an error and no link is returned.
   */
  private async claimPayer(intentId: string, sub: string) {
    try { await this.payReads.claimSub({ intentId, sub }); } catch (e) {
      const status = (e as { status?: number; getStatus?: () => number })?.getStatus?.() ?? (e as { status?: number })?.status;
      if (!this.payOwnerIsRemote) { if (status === 409 || status === 404) return; throw e; }
      if (status === 409) throw conflict('PASSPORT_PAYER_CONFLICT', 'This payment already belongs to another payer');
      if (status === 404) throw unavailable('PASSPORT_PAYER_CLAIM_FAILED', 'The payment is not held by the payment service; no link was issued');
      throw e;
    }
  }

  /** What the issuing organisation sees: money and state only (no patient identity, no payment ids). */
  async providerView(orgRef: string, planId: string) {
    if (!PLAN_ID.test(planId)) throw notFound('PLAN_NOT_FOUND', 'Plan not found');
    const plan = await this.prisma.passportPaymentPlan.findUnique({ where: { id: planId }, include: { installments: { orderBy: { seq: 'asc' } } } });
    if (!plan || plan.sellerOrgId !== orgRef) throw notFound('PLAN_NOT_FOUND', 'Plan not found');
    const payIds = [...new Set(plan.installments.flatMap((i) => ids(i.paymentIntentIds)))];
    const intents: PayFact[] = [];
    for (let i = 0; i < payIds.length; i += 200) intents.push(...(await this.payReads.getByIds({ ids: payIds.slice(i, i + 200) })).items);
    const facts: PaymentFact[] = intents.map((x) => ({ id: x.id, status: x.status, amountMinor: x.amountMinor, rewardMinor: x.rewardMinor, refundedMinor: x.refundedMinor, currency: x.currency }));
    return { ...this.providerShape(plan), totals: planTotals({ currency: plan.currency, totalMinor: plan.totalMinor, status: plan.status as 'QUOTE' | 'ISSUED' | 'CANCELLED' }, facts) };
  }

  /** Cancel a plan nothing has been charged on. A plan with a captured or pending payment is refunded through Kiorly Pay first, not cancelled. */
  async cancel(orgRef: string, planId: string) {
    const v = await this.providerView(orgRef, planId);
    if (v.status === 'CANCELLED') return v;
    if (v.totals.paidMinor > 0 || v.totals.pendingMinor > 0 || v.totals.refundedMinor > 0) throw conflict('PLAN_HAS_PAYMENTS', 'A plan with payments cannot be cancelled; refund them first');
    await this.prisma.passportPaymentPlan.update({ where: { id: planId }, data: { status: 'CANCELLED' } });
    return this.providerView(orgRef, planId);
  }

  /** A payment link for one instalment's unpaid remainder, for the patient or the named payer. Safe to repeat: until that charge settles, the same link is returned. */
  async payLink(sub: string, planId: string, seq: number) {
    const { plan, installments, statusOf, subOf } = await this.fin.payable(sub, planId);
    // Gated: while Pay is a separate service this flow is off until link creation is routed through the owner (the owner would not hold a link opened here). Safe default = off.
    if (this.payOwnerIsRemote && process.env.KX_PASSPORT_PAYLINK_SPLIT !== 'true') throw unavailable('PASSPORT_PAYLINK_SPLIT_GATED', 'Instalment payment links are not available while payments are owned by the payment service');
    if (plan.status !== 'ISSUED' || plan.kind === 'QUOTE') throw conflict('PLAN_NOT_PAYABLE', 'This plan cannot be paid now');
    const remaining = remainingFor(installments, seq);
    if (remaining === null) throw notFound('INSTALLMENT_NOT_FOUND', 'Instalment not found');
    if (remaining === 0) throw conflict('INSTALLMENT_PAID', 'This instalment is already covered');
    const inst = plan.installments.find((i) => i.seq === seq)!;
    const bound = ids(inst.paymentIntentIds);
    // A bound payment the Pay owner cannot find is UNKNOWN, never settled: counting it as settled would mint a new link (a second charge) on every retry. Fail closed until it is found or reconciled.
    if (bound.some((id) => statusOf(id) === null)) throw unavailable('PASSPORT_PAYMENT_STATE_UNKNOWN', 'A payment on this instalment cannot be found at the payment service; no new link is issued until it is reconciled');
    // One open charge per instalment: while a charge is still open and held by another payer, this payer gets a conflict, never that payer's link.
    if (bound.some((id) => statusOf(id) === 'CREATED' && subOf(id) !== null && subOf(id) !== sub)) throw conflict('PASSPORT_PAYER_CONFLICT', 'This instalment already has an open payment started by another payer');
    const settled = bound.filter((id) => statusOf(id) !== 'CREATED').length; // a charge that finished (paid, failed, refunded) starts a new link; one still open is reused
    // the seller's active marketplace merchant in the in-force Kiorly Pay control plane names the product and merchant; none means the seller cannot collect through Kiorly Pay yet
    const merchant = (await this.cp.inForce()).doc.merchants.find((m) => m.tenantRef === plan.sellerOrgId && m.operatingModel === 'MARKETPLACE' && m.status === 'ACTIVE');
    if (!merchant) throw conflict('SELLER_NOT_ENABLED_FOR_PAY', 'This provider cannot take payments through Kiorly Pay yet');
    const link = await this.pay.createPaymentLink({ product: merchant.product, tenantRef: plan.sellerOrgId, merchantId: merchant.id, subject: { type: 'PASSPORT_INSTALLMENT', id: `${plan.id}:${seq}` }, amountMinor: remaining, currency: plan.currency, idempotencyKey: `pf-${plan.id}-${seq}-${settled}-${remaining}-${sub}` });
    if (link.intentId) {
      // The payer association comes FIRST and is repeated on every request (idempotent): a retry after a failed claim, or after an intent id was recorded without it, completes the association instead of skipping it.
      await this.claimPayer(link.intentId, sub);
      if (!bound.includes(link.intentId)) await this.prisma.passportPlanInstallment.update({ where: { planId_seq: { planId: plan.id, seq } }, data: { paymentIntentIds: [...bound, link.intentId] } });
    }
    return { planId: plan.id, seq, amountMinor: remaining, currency: plan.currency, url: link.url, expiresAt: link.expiresAt, paymentId: link.intentId };
  }
}
