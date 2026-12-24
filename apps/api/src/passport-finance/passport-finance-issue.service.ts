import { createHash } from 'node:crypto';
import { Injectable, Inject, Optional } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { BOOKING_INTENT_READS, type BookingIntentReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest, conflict, notFound, unavailable } from '@kiorly/platform/common/errors';
import { PayControlPlaneService, PayOrchestratorService, type PayFact, type PayOrderHandle } from '@kiorly/platform/pay/pay-public';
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
  constructor(private readonly prisma: PrismaService, private readonly fin: PassportFinanceService, private readonly pay: PayOrchestratorService, private readonly cp: PayControlPlaneService, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, @Inject(PAY_READS) private readonly payReads: PayReads, @Inject(PAY_OWNER_IS_REMOTE) private readonly payOwnerIsRemote: boolean, @Optional() @Inject(SVC.payOrder) private readonly payOrder?: Pick<PayOrderHandle, 'createPaymentLink'>) {}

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

  /** Pay in this process (single database): the payer is attached by the same guarded claim as before; a payment already held by another subject is left alone. The split path never calls this: the Pay owner binds the payer when it creates the link. */
  private async claimPayerLocal(intentId: string, sub: string) {
    try { await this.payReads.claimSub({ intentId, sub }); } catch (e) {
      const status = (e as { status?: number; getStatus?: () => number })?.getStatus?.() ?? (e as { status?: number })?.status;
      if (status !== 409 && status !== 404) throw e;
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
    const subject = { type: 'PASSPORT_INSTALLMENT', id: `${plan.id}:${seq}` };
    let link: { intentId: string | null; url: string | null; expiresAt: string };
    if (this.payOwnerIsRemote) {
      // Pay is owned by another service: the OWNER creates the link and binds the payer in the same insert (AH-C1 R1), never created here and claimed afterwards. The key carries a hash of the payer and the count of
      // finished charges; `exclusive` refuses (owner side) while another open payment exists for the instalment, whatever the remainder, so a drifted retry never makes a second charge.
      if (!this.payOrder) throw unavailable('PAY_OWNER_UNAVAILABLE', 'The payment service is not available; no link was issued');
      const payer = createHash('sha256').update(sub).digest('hex').slice(0, 16);
      try {
        link = await this.payOrder.createPaymentLink({ product: merchant.product, tenantRef: plan.sellerOrgId, merchantId: merchant.id, subject, amountMinor: remaining, currency: plan.currency, idempotencyKey: `pf:${plan.id}:${seq}:${payer}:${settled}`, payer: { sub }, exclusive: true });
      } catch (e) { throw this.ownerLinkError(e); }
      if (!link.intentId) throw unavailable('PASSPORT_PAYMENT_STATE_UNKNOWN', 'The payment service answered without a payment; no link was issued');
    } else {
      link = await this.pay.createPaymentLink({ product: merchant.product, tenantRef: plan.sellerOrgId, merchantId: merchant.id, subject, amountMinor: remaining, currency: plan.currency, idempotencyKey: `pf-${plan.id}-${seq}-${settled}-${remaining}-${sub}` });
      if (link.intentId) await this.claimPayerLocal(link.intentId, sub);
    }
    // Recorded on the instalment AFTER the owner holds it, add-if-absent: a crash here is repaired by the next request (the owner replays the same link and the id is recorded then).
    if (link.intentId) await this.recordBound(plan.id, seq, link.intentId);
    return { planId: plan.id, seq, amountMinor: remaining, currency: plan.currency, url: link.url, expiresAt: link.expiresAt, paymentId: link.intentId };
  }

  /** Add the payment id to the instalment unless it is there (re-read inside the update: two requests never drop each other's id). */
  private async recordBound(planId: string, seq: number, intentId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pf-bind:${planId}:${seq}`}))`;
      const row = await tx.passportPlanInstallment.findUnique({ where: { planId_seq: { planId, seq } } });
      const bound = ids(row?.paymentIntentIds);
      if (row && !bound.includes(intentId)) await tx.passportPlanInstallment.update({ where: { planId_seq: { planId, seq } }, data: { paymentIntentIds: [...bound, intentId] } });
    });
  }

  /** Owner answers mapped to what a patient sees. Never swallowed: a conflict is shown, an unreachable owner is a retry of the SAME key, anything unknown stops. */
  private ownerLinkError(e: unknown): unknown {
    const code = (e as { code?: string })?.code ?? (e as { response?: { code?: string } })?.response?.code;
    if (code === 'LINK_PAYER_CONFLICT' || code === 'IDEMPOTENCY_KEY_REUSED') return conflict('PASSPORT_PAYER_CONFLICT', 'This instalment already has an open payment started by another payer');
    if (code === 'LINK_SUBJECT_BUSY') return conflict('PASSPORT_PAYMENT_IN_PROGRESS', 'A payment for this instalment is already open');
    return e; // PAY_OWNER_UNAVAILABLE (503) and everything else surface unchanged
  }
}
