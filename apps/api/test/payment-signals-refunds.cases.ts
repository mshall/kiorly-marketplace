import { createCtx, TestCtx } from './harness';
import { DAY, setRewardRules, unlockAll } from './growth-rewards-helpers';
import { PaymentSignalsService } from '../src/growth/payment-signals-public';

/**
 * AH-C1 P1 (payment-signals): a chargeback on a payment holds the reward credit that one of ITS REFUNDS produced. Which refunds a payment has is the Pay owner's data, read through SVC.payReads.
 * Shared by the marketplace-only suite (payments in the one test database, answered by the fake provider's real PayReadsHandle over the signed wire) and the two-service suite (the payment and its
 * refund exist ONLY in the provider database, so a local Refund read would find none and the credit would never be held). Synthetic data only.
 */
export function paymentSignalsRefundCases(name: string, seedPrisma: (c: TestCtx) => any) {
  describe(name, () => {
    let c: TestCtx;
    const signals = () => c.get(PaymentSignalsService);
    beforeAll(async () => { c = await createCtx(); });
    afterAll(async () => { await c.close(); });
    beforeEach(async () => { await c.reset(); c.flags.invalidate(); await unlockAll(c); await setRewardRules(c); });

    const balance = async (id: string) => (await c.prisma.$queryRaw<{ available: bigint; held: bigint }[]>`SELECT * FROM reward_lot_balance(${id})`)[0];
    /** The patient chose credit for refund rf_ps1 of payment pay_ps1: the credit lot exists in the marketplace, the payment and refund in the Pay owner. */
    const fixture = async (suffix: string) => {
      const pp = seedPrisma(c); const pay = `pay_ps_${suffix}`; const rf = `rf_ps_${suffix}`;
      await pp.paymentIntent.create({ data: { id: pay, sub: 'sub_ps', clinicId: 'cl_1', amountMinor: 8000, psp: 'mock', status: 'PARTIALLY_REFUNDED', refundedMinor: 3000, capturedAt: new Date() } });
      await pp.refund.create({ data: { id: rf, paymentId: pay, amountMinor: 3000, reason: 'patient request', status: 'SETTLED', idempotencyKey: `ps-${suffix}`, settledAt: new Date() } });
      await c.prisma.refundDestinationChoice.create({ data: { refundId: rf, bookingId: 'bk_ps', sub: 'sub_ps', choice: 'CREDIT', source: 'PATIENT_CANCEL' } });
      const lot = await c.prisma.rewardLot.create({ data: { sub: 'sub_ps', kind: 'REFUND_CREDIT', funding: 'PATIENT_REFUND', mode: 'COUPON', amountMinor: 3000, ruleVersionId: 'rv', expiresAt: new Date(Date.now() + 90 * DAY) } as never });
      await c.prisma.rewardLedgerEntry.create({ data: { lotId: lot.id, type: 'ISSUE', amountMinor: 3000, idempotencyKey: `rwd:issue:ps${suffix}`, ruleVersionId: 'rv', reasonCode: 'REFUND_CHOICE', actor: 'system', refundId: rf } as never });
      return { pay, rf, lotId: lot.id as string };
    };
    const dispute = (paymentId: string, state: 'OPEN' | 'WON' | 'LOST') => signals().onPaymentDispute({ paymentId, bookingId: null, sub: 'sub_ps', state, amountMinor: 3000, currency: 'EGP', psp: 'mock', disputeRef: `dp_${paymentId}` });

    it('an OPEN chargeback holds the credit produced by one of the payment refunds, and WON releases exactly that hold', async () => {
      const f = await fixture('a');
      expect(await balance(f.lotId)).toMatchObject({ available: 3000n, held: 0n });
      expect(await dispute(f.pay, 'OPEN')).toMatchObject({ heldLots: 1, releasedLots: 0 });
      expect(await balance(f.lotId)).toMatchObject({ available: 0n, held: 3000n });
      expect(await dispute(f.pay, 'WON')).toMatchObject({ heldLots: 0, releasedLots: 1 });
      expect(await balance(f.lotId)).toMatchObject({ available: 3000n, held: 0n });
    });

    it('a chargeback on another payment never touches this credit, and LOST leaves the hold for ops', async () => {
      const f = await fixture('b');
      await seedPrisma(c).paymentIntent.create({ data: { id: 'pay_ps_other', sub: 'sub_ps', clinicId: 'cl_1', amountMinor: 1000, psp: 'mock', status: 'CAPTURED', capturedAt: new Date() } });
      expect(await dispute('pay_ps_other', 'OPEN')).toMatchObject({ heldLots: 0 });
      expect(await balance(f.lotId)).toMatchObject({ available: 3000n, held: 0n });
      await dispute(f.pay, 'OPEN');
      await dispute(f.pay, 'LOST');
      expect(await balance(f.lotId)).toMatchObject({ available: 0n, held: 3000n }); // a lost chargeback is never auto-forgiven
    });
  });
}
