// PASSPORT_SCALE_01 section 15 (ps-06): the patient financial center, pure rules.
//
// Money truth stays in the Kiorly Pay journal (PaymentIntent, Refund, LedgerTx). Nothing here stores or moves money: these functions only read payment
// facts and say what a plan owes, what is paid, what is pending and what can still be refunded. Integer minor units only (no floating point).

export type PlanKind = 'QUOTE' | 'DEPOSIT_PLAN' | 'INSTALLMENTS' | 'INVOICE';
export type PlanStatus = 'QUOTE' | 'ISSUED' | 'CANCELLED';

export type InstallmentRow = { seq: number; dueAt: Date; amountMinor: number; paymentIntentIds: string[] };

/** The payment facts the center needs (a projection of PaymentIntent). `rewardMinor` is credit that paid part of the amount without a card charge. */
export type PaymentFact = {
  id: string;
  status: string;
  amountMinor: number;
  rewardMinor?: number;
  refundedMinor: number;
  currency: string;
  /** Settled or still requested refunds that have not failed yet. A failed refund returns nothing and frees the amount. */
  openRefundMinor?: number;
};

export type RefundFact = { id: string; paymentId: string; amountMinor: number; status: 'REQUESTED' | 'SETTLED' | 'FAILED' | string };

const CAPTURED = new Set(['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED']);
const PENDING = new Set(['CREATED', 'PROCESSING', 'UNKNOWN']);

export const isCaptured = (p: Pick<PaymentFact, 'status'>) => CAPTURED.has(p.status);
export const isPending = (p: Pick<PaymentFact, 'status'>) => PENDING.has(p.status);

/** What a captured payment brought in: the card amount plus the credit that covered part of it. */
export const capturedMinor = (p: PaymentFact) => (isCaptured(p) ? p.amountMinor + (p.rewardMinor ?? 0) : 0);

function assertMinor(n: number, what: string) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer number of minor units, got ${n}`);
}

/**
 * Splits `totalMinor` into `count` instalments that add up to exactly the total. The remainder is spread one minor unit at a time over the first
 * instalments (EGP 1,000.00 in 3 = 333.34, 333.33, 333.33), so no rounding drift can appear.
 */
export function splitInstallments(totalMinor: number, count: number, firstDueAt: Date, intervalDays: number): { seq: number; dueAt: Date; amountMinor: number }[] {
  assertMinor(totalMinor, 'total');
  if (!Number.isInteger(count) || count < 1 || count > 60) throw new Error('count must be an integer from 1 to 60');
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 366) throw new Error('intervalDays must be an integer from 1 to 366');
  const base = Math.floor(totalMinor / count);
  const extra = totalMinor - base * count;
  return Array.from({ length: count }, (_, i) => ({
    seq: i + 1,
    dueAt: new Date(firstDueAt.getTime() + i * intervalDays * 86_400_000),
    amountMinor: base + (i < extra ? 1 : 0),
  }));
}

export type Allocation = { seq: number; appliedMinor: number };

/**
 * Applies one collected amount (a partial payment, or one split across several instalments) to the instalments oldest first. Returns what each took and
 * what is left over (an overpayment is never silently dropped: the caller decides to refund or hold it).
 */
export function allocatePayment(installments: { seq: number; amountMinor: number; paidMinor: number }[], amountMinor: number): { allocations: Allocation[]; unallocatedMinor: number } {
  assertMinor(amountMinor, 'amount');
  let left = amountMinor;
  const allocations: Allocation[] = [];
  for (const i of [...installments].sort((a, b) => a.seq - b.seq)) {
    if (left <= 0) break;
    const room = Math.max(0, i.amountMinor - i.paidMinor);
    if (room === 0) continue;
    const take = Math.min(room, left);
    allocations.push({ seq: i.seq, appliedMinor: take });
    left -= take;
  }
  return { allocations, unallocatedMinor: left };
}

export type PlanTotals = {
  currency: string;
  totalMinor: number;
  /** Captured (card + credit) before refunds. */
  paidMinor: number;
  refundedMinor: number;
  /** paid - refunded: what the seller holds for this plan. */
  netPaidMinor: number;
  /** Charges started but not confirmed (delayed charge). Shown apart; it never reduces what is outstanding until it captures. */
  pendingMinor: number;
  /** total - netPaid, never below zero. */
  outstandingMinor: number;
  state: 'QUOTE' | 'UNPAID' | 'PENDING' | 'PARTIAL' | 'PAID' | 'OVERPAID' | 'CANCELLED';
};

export function planTotals(plan: { currency: string; totalMinor: number; status: PlanStatus }, payments: PaymentFact[]): PlanTotals {
  assertMinor(plan.totalMinor, 'plan total');
  const same = payments.filter((p) => p.currency === plan.currency);
  const paid = same.reduce((s, p) => s + capturedMinor(p), 0);
  const refunded = same.reduce((s, p) => s + (isCaptured(p) ? p.refundedMinor : 0), 0);
  const pending = same.filter(isPending).reduce((s, p) => s + p.amountMinor, 0);
  const net = paid - refunded;
  const outstanding = Math.max(0, plan.totalMinor - net);
  let state: PlanTotals['state'];
  if (plan.status === 'CANCELLED') state = 'CANCELLED';
  else if (plan.status === 'QUOTE') state = 'QUOTE';
  else if (net > plan.totalMinor) state = 'OVERPAID';
  else if (net === plan.totalMinor && plan.totalMinor > 0) state = 'PAID';
  else if (net > 0) state = 'PARTIAL';
  else if (pending > 0) state = 'PENDING';
  else state = 'UNPAID';
  return { currency: plan.currency, totalMinor: plan.totalMinor, paidMinor: paid, refundedMinor: refunded, netPaidMinor: net, pendingMinor: pending, outstandingMinor: outstanding, state };
}

/**
 * Whether and how much of a payment can be refunded now. The answer depends on the payment alone: a market paused in the discovery launch state, an
 * unpublished listing or a closed marketplace never blocks returning a patient's money (ps-07 launch stages govern listings, not obligations).
 */
export function refundDecision(
  payment: PaymentFact,
  refunds: RefundFact[],
  requestedMinor: number,
  _ctx: { discoveryPaused?: boolean } = {},
): { allowed: boolean; maxMinor: number; reason: 'OK' | 'NOT_CAPTURED' | 'AMOUNT_EXCEEDS_REFUNDABLE' | 'INVALID_AMOUNT' } {
  if (!isCaptured(payment)) return { allowed: false, maxMinor: 0, reason: 'NOT_CAPTURED' };
  const inFlight = refunds.filter((r) => r.paymentId === payment.id && r.status === 'REQUESTED').reduce((s, r) => s + r.amountMinor, 0);
  const max = Math.max(0, payment.amountMinor - payment.refundedMinor - inFlight);
  if (!Number.isSafeInteger(requestedMinor) || requestedMinor <= 0) return { allowed: false, maxMinor: max, reason: 'INVALID_AMOUNT' };
  if (requestedMinor > max) return { allowed: false, maxMinor: max, reason: 'AMOUNT_EXCEEDS_REFUNDABLE' };
  return { allowed: true, maxMinor: max, reason: 'OK' };
}

export type ReconcileResult = { balanced: boolean; differences: { code: string; expectedMinor: number; actualMinor: number }[]; collectedOnceMinor: number };

/**
 * Independent check that a plan's figures agree with the payment and refund records: every captured intent is counted once, the refunds recorded on the
 * intent equal the settled refunds, and the plan's net equals collections minus refunds. A duplicated charge or a refund that is not in the journal shows up
 * as a named difference with the exact amount.
 */
export function reconcilePlan(plan: { currency: string; totalMinor: number; status: PlanStatus }, payments: PaymentFact[], refunds: RefundFact[]): ReconcileResult {
  const differences: ReconcileResult['differences'] = [];
  const seen = new Set<string>();
  let collected = 0;
  for (const p of payments) {
    if (seen.has(p.id)) { differences.push({ code: 'DUPLICATE_PAYMENT_ROW', expectedMinor: 0, actualMinor: capturedMinor(p) }); continue; }
    seen.add(p.id);
    collected += capturedMinor(p);
    const settled = refunds.filter((r) => r.paymentId === p.id && r.status === 'SETTLED').reduce((s, r) => s + r.amountMinor, 0);
    if (isCaptured(p) && settled !== p.refundedMinor) differences.push({ code: 'REFUND_MISMATCH:' + p.id, expectedMinor: settled, actualMinor: p.refundedMinor });
    if (isCaptured(p) && p.refundedMinor > p.amountMinor) differences.push({ code: 'REFUND_EXCEEDS_CHARGE:' + p.id, expectedMinor: p.amountMinor, actualMinor: p.refundedMinor });
  }
  const t = planTotals(plan, payments.filter((p, i, a) => a.findIndex((q) => q.id === p.id) === i));
  const settledAll = refunds.filter((r) => r.status === 'SETTLED' && seen.has(r.paymentId)).reduce((s, r) => s + r.amountMinor, 0);
  if (t.netPaidMinor !== collected - settledAll) differences.push({ code: 'NET_MISMATCH', expectedMinor: collected - settledAll, actualMinor: t.netPaidMinor });
  return { balanced: differences.length === 0, differences, collectedOnceMinor: collected };
}

// ───────── who sees what ─────────

export type PlanRecord = {
  id: string; sellerOrgId: string; sellerName: string; patientSub: string; payerSub: string | null; forName: string | null;
  currency: string; totalMinor: number; kind: PlanKind; status: PlanStatus; serviceLabel: string | null; createdAt: Date;
};

export type PlanView = {
  id: string; viewer: 'PATIENT' | 'PAYER'; seller: { id: string; name: string }; forName: string | null; kind: PlanKind; currency: string;
  /** Present for the patient only. A payer who is not the patient sees money and the seller, never what the care was. */
  serviceLabel?: string | null;
  totals: PlanTotals;
};

/** Which role the viewer has on a plan. A stranger gets null (the caller answers 404, never a hint that the plan exists). */
export function viewerRole(plan: Pick<PlanRecord, 'patientSub' | 'payerSub'>, sub: string): 'PATIENT' | 'PAYER' | null {
  if (plan.patientSub === sub) return 'PATIENT';
  if (plan.payerSub && plan.payerSub === sub) return 'PAYER';
  return null;
}

export function projectPlan(plan: PlanRecord, payments: PaymentFact[], sub: string): PlanView | null {
  const role = viewerRole(plan, sub);
  if (!role) return null;
  const view: PlanView = {
    id: plan.id, viewer: role, seller: { id: plan.sellerOrgId, name: plan.sellerName }, forName: plan.forName, kind: plan.kind, currency: plan.currency,
    totals: planTotals(plan, payments),
  };
  if (role === 'PATIENT') view.serviceLabel = plan.serviceLabel;
  return view;
}

// ───────────── provider-side plan issuing (ps-06 phase 2) ─────────────

export type PlanRequest = { kind: PlanKind; currency: string; totalMinor: number; count: number; firstDueAt: Date; intervalDays: number };
const DAY = 86_400_000;
const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Whether a provider may issue this plan. A plan only states an obligation: it creates no charge. Returns the first reason it is refused. */
export function validatePlanRequest(r: PlanRequest, now: Date): { ok: true } | { ok: false; code: string } {
  if (!['QUOTE', 'DEPOSIT_PLAN', 'INSTALLMENTS', 'INVOICE'].includes(r.kind)) return { ok: false, code: 'INVALID_KIND' };
  if (!/^[A-Z]{3}$/.test(r.currency)) return { ok: false, code: 'INVALID_CURRENCY' };
  if (!Number.isSafeInteger(r.totalMinor) || r.totalMinor <= 0 || r.totalMinor > 2_147_483_647) return { ok: false, code: 'INVALID_TOTAL' };
  if (!Number.isInteger(r.count) || r.count < 1 || r.count > 12) return { ok: false, code: 'INVALID_COUNT' };
  if (r.kind === 'INSTALLMENTS' ? r.count < 2 : r.count !== 1) return { ok: false, code: 'COUNT_KIND_MISMATCH' };
  if (r.count > 1 && (!Number.isInteger(r.intervalDays) || r.intervalDays < 1 || r.intervalDays > 90)) return { ok: false, code: 'INVALID_INTERVAL' };
  if (r.totalMinor < r.count) return { ok: false, code: 'TOTAL_TOO_SMALL' }; // every instalment must be at least one minor unit
  const t = r.firstDueAt.getTime();
  if (!Number.isFinite(t) || t < startOfUtcDay(now).getTime()) return { ok: false, code: 'DUE_IN_PAST' };
  if (t > now.getTime() + 365 * DAY) return { ok: false, code: 'DUE_TOO_FAR' };
  return { ok: true };
}

/** What a payment link for one instalment is for: its unpaid remainder (the instalment amount less what the plan's net payments already cover). */
export function remainingFor(installments: { seq: number; amountMinor: number; paidMinor: number }[], seq: number): number | null {
  const i = installments.find((x) => x.seq === seq);
  return i ? Math.max(0, i.amountMinor - i.paidMinor) : null;
}
