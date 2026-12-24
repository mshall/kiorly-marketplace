import { Inject, Injectable } from '@nestjs/common';
import { notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { PayFact } from '@kiorly/platform/pay/pay-public';
import { PAY_READS, type PayReads } from '../common/pay-reads-provider';
import {
  allocatePayment, planTotals, projectPlan, reconcilePlan, refundDecision, viewerRole,
  type PaymentFact, type PlanKind, type PlanRecord, type PlanStatus, type RefundFact,
} from './passport-finance-core';
import { passportInvoicePdf } from './passport-finance-invoice';

type PlanRow = {
  id: string; sellerOrgId: string; sellerName: string; patientSub: string; payerSub: string | null; forName: string | null; currency: string; totalMinor: number;
  kind: string; status: string; serviceLabel: string | null; createdAt: Date;
  installments: { seq: number; dueAt: Date; amountMinor: number; paymentIntentIds: unknown }[];
};
const asRecord = (p: PlanRow): PlanRecord => ({ ...p, kind: p.kind as PlanKind, status: p.status as PlanStatus });
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * The patient financial center (PASSPORT_SCALE_01 s15). Read model over the Kiorly Pay journal: it never creates, captures or moves money. A plan is visible to
 * its patient (everything) and to its named family payer (money, seller and who it is for: no service). Anyone else gets the same 404 as an unknown id.
 */
@Injectable()
export class PassportFinanceService {
  constructor(private readonly prisma: PrismaService, @Inject(PAY_READS) private readonly payReads: PayReads) {}

  private async load(sub: string, planId?: string) {
    const plans = (await this.prisma.passportPaymentPlan.findMany({
      where: { ...(planId ? { id: planId } : {}), OR: [{ patientSub: sub }, { payerSub: sub }] },
      include: { installments: { orderBy: { seq: 'asc' } } }, orderBy: { createdAt: 'desc' }, take: 200,
    })) as PlanRow[];
    const payIds = [...new Set(plans.flatMap((p) => p.installments.flatMap((i) => ids(i.paymentIntentIds))))];
    // Payments, refunds and chargebacks are the Pay owner's: asked for through SVC.payReads (ids only, bounded), never read from this database.
    const facts: PayFact[] = [];
    for (let i = 0; i < payIds.length; i += 200) facts.push(...(await this.payReads.getByIds({ ids: payIds.slice(i, i + 200) })).items);
    const intents = facts.map((x) => ({ ...x, capturedAt: x.capturedAt ? new Date(x.capturedAt) : null }));
    const refunds = facts.flatMap((x) => x.refunds).map((r) => ({ ...r, createdAt: new Date(r.createdAt), settledAt: r.settledAt ? new Date(r.settledAt) : null })).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const disputes = facts.flatMap((x) => x.disputes).map((d) => ({ ...d, openedAt: new Date(d.openedAt) }));
    return { plans, intents, refunds, disputes };
  }

  private facts(intents: { id: string; status: string; amountMinor: number; rewardMinor: number; refundedMinor: number; currency: string }[]): Map<string, PaymentFact> {
    return new Map(intents.map((p) => [p.id, { id: p.id, status: p.status, amountMinor: p.amountMinor, rewardMinor: p.rewardMinor, refundedMinor: p.refundedMinor, currency: p.currency }]));
  }

  private paidByInstallment(p: PlanRow, paymentOf: Map<string, PaymentFact>): { seq: number; amountMinor: number; paidMinor: number }[] {
    const net = planTotals(asRecord(p), p.installments.flatMap((i) => ids(i.paymentIntentIds)).filter((v, k, a) => a.indexOf(v) === k).map((id) => paymentOf.get(id)).filter((x): x is PaymentFact => !!x)).netPaidMinor;
    const base = p.installments.map((i) => ({ seq: i.seq, amountMinor: i.amountMinor, paidMinor: 0 }));
    for (const a of allocatePayment(base, net).allocations) base.find((b) => b.seq === a.seq)!.paidMinor = a.appliedMinor;
    return base;
  }

  async center(sub: string) {
    const { plans, intents, refunds, disputes: allDisputes } = await this.load(sub);
    const paymentOf = this.facts(intents);
    const refundFacts: RefundFact[] = refunds.map((r) => ({ id: r.id, paymentId: r.paymentId, amountMinor: r.amountMinor, status: r.status }));
    const views = plans.map((p) => {
      const pf = p.installments.flatMap((i) => ids(i.paymentIntentIds)).filter((v, k, a) => a.indexOf(v) === k).map((id) => paymentOf.get(id)).filter((x): x is PaymentFact => !!x);
      const view = projectPlan(asRecord(p), pf, sub)!;
      const rec = reconcilePlan(asRecord(p), pf, refundFacts.filter((r) => pf.some((x) => x.id === r.paymentId)));
      return { ...view, installments: this.paidByInstallment(p, paymentOf).map((i, k) => ({ ...i, dueAt: p.installments[k].dueAt })), reconciled: rec.balanced };
    });
    // Receipts and refunds: the patient sees every payment on their plans; a payer sees only the payments they made themselves.
    const mine = (pid: string) => plans.some((p) => p.patientSub === sub && p.installments.some((i) => ids(i.paymentIntentIds).includes(pid))) || intents.some((x) => x.id === pid && x.sub === sub);
    const receipts = intents.filter((x) => mine(x.id) && ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(x.status)).map((x) => ({ paymentId: x.id, currency: x.currency, paidMinor: x.amountMinor + x.rewardMinor, refundedMinor: x.refundedMinor, paidAt: x.capturedAt }));
    const myRefunds = refunds.filter((r) => mine(r.paymentId)).map((r) => ({ id: r.id, paymentId: r.paymentId, amountMinor: r.amountMinor, status: r.status, requestedAt: r.createdAt, settledAt: r.settledAt }));
    const disputes = allDisputes.filter((d) => mine(d.paymentId)).map((d) => ({ id: d.id, paymentId: d.paymentId, state: d.state, amountMinor: d.amountMinor, currency: d.currency, openedAt: d.openedAt }));
    return { plans: views, receipts, refunds: myRefunds, disputes };
  }

  /** One plan the caller may pay on (patient or named payer): its instalments with what each already has covered, and the status of every payment bound to each. */
  async payable(sub: string, planId: string) {
    const { plans, intents } = await this.load(sub, planId);
    const plan = plans[0];
    if (!plan) throw notFound('PLAN_NOT_FOUND', 'Plan not found');
    const byId = new Map(intents.map((x) => [x.id, x.status]));
    return { plan, role: viewerRole(asRecord(plan), sub)!, installments: this.paidByInstallment(plan, this.facts(intents)), statusOf: (id: string) => byId.get(id) ?? null, subOf: (id: string) => intents.find((x) => x.id === id)?.sub ?? null };
  }

  async refundable(sub: string, planId: string, paymentId: string, amountMinor: number) {
    const { plans, intents, refunds } = await this.load(sub, planId);
    const plan = plans[0];
    if (!plan || viewerRole(asRecord(plan), sub) !== 'PATIENT' || !plan.installments.some((i) => ids(i.paymentIntentIds).includes(paymentId))) throw notFound('PLAN_NOT_FOUND', 'Plan not found');
    const fact = this.facts(intents).get(paymentId);
    if (!fact) throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
    return refundDecision(fact, refunds.map((r) => ({ id: r.id, paymentId: r.paymentId, amountMinor: r.amountMinor, status: r.status })), amountMinor);
  }

  async invoice(sub: string, planId: string, lang?: 'en' | 'ar'): Promise<{ filename: string; pdf: Buffer }> {
    const { plans, intents } = await this.load(sub, planId);
    const plan = plans[0];
    if (!plan) throw notFound('PLAN_NOT_FOUND', 'Plan not found');
    const role = viewerRole(asRecord(plan), sub)!;
    const paymentOf = this.facts(intents);
    const pf = plan.installments.flatMap((i) => ids(i.paymentIntentIds)).filter((v, k, a) => a.indexOf(v) === k).map((id) => paymentOf.get(id)).filter((x): x is PaymentFact => !!x);
    const inst = this.paidByInstallment(plan, paymentOf).map((i, k) => ({ ...i, dueAt: plan.installments[k].dueAt }));
    const pdf = passportInvoicePdf({
      invoiceNo: `PI-${plan.id.slice(-8).toUpperCase()}`, sellerName: plan.sellerName, forName: plan.forName, serviceLabel: role === 'PATIENT' ? plan.serviceLabel : null,
      currency: plan.currency, issuedAt: plan.createdAt, totals: planTotals(asRecord(plan), pf), installments: inst,
    }, lang);
    return { filename: `invoice-${plan.id}.pdf`, pdf };
  }
}
