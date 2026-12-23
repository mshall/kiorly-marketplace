import { createCtx, TestCtx } from './harness';

/**
 * AH-C1 P1 (passport-finance): the patient financial center reads payments, refunds and chargebacks from the Pay owner through SVC.payReads.
 * Shared by the marketplace-only suite (payments in the one test database, answered by the fake provider's real PayReadsHandle over the signed wire) and the two-service suite (payments exist
 * ONLY in the provider database: a local PaymentIntent, Refund or PaymentDispute read would find nothing and every total below would be zero). Synthetic data, EGP minor units, hand-calculated:
 * plan 100000; pay_a CAPTURED 50000; pay_b CAPTURED 30000 + 5000 credit with 10000 refunded and a chargeback OPEN; pay_c CREATED 20000
 * => paid 85000, refunded 10000, net 75000, pending 20000, outstanding 25000.
 */
export function passportFinancePayOwnerCases(name: string, seedPrisma: (c: TestCtx) => any) {
  describe(name, () => {
    let c: TestCtx;
    const tok = async (sub: string) => ({ Authorization: `Bearer ${await c.token({ sub, roles: ['patient'] })}` });
    const B = '/api/v1/me/passport';
    beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; c = await createCtx(); }, 120_000);
    afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
    beforeEach(async () => {
      await c.reset();
      process.env.KX_PAY_ORCHESTRATION = 'true';
      const pp = seedPrisma(c);
      const pay = (id: string, over: Record<string, unknown>) => pp.paymentIntent.create({ data: { id, clinicId: 'org_noor', psp: 'synthetic', currency: 'EGP', amountMinor: 0, ...over } });
      await pay('pay_a', { sub: 'sub_family', amountMinor: 50000, status: 'CAPTURED', capturedAt: new Date('2026-12-02T10:00:00Z') });
      await pay('pay_b', { sub: 'sub_patient', amountMinor: 30000, rewardMinor: 5000, refundedMinor: 10000, status: 'PARTIALLY_REFUNDED', capturedAt: new Date('2026-12-03T10:00:00Z') });
      await pay('pay_c', { sub: 'sub_family', amountMinor: 20000, status: 'CREATED' });
      await pp.refund.create({ data: { id: 'rf_1', paymentId: 'pay_b', amountMinor: 10000, reason: 'ADJUSTMENT', status: 'SETTLED', idempotencyKey: 'po-rf-1', settledAt: new Date('2026-12-05T10:00:00Z') } });
      await pp.paymentDispute.create({ data: { id: 'dp_1', paymentId: 'pay_b', state: 'OPEN', amountMinor: 30000, currency: 'EGP', psp: 'synthetic', pspDisputeRef: 'dp_ref_1' } });
      await c.prisma.passportPaymentPlan.create({ data: {
        id: 'pl_1', sellerOrgId: 'org_noor', sellerName: 'Al Noor Clinic', patientSub: 'sub_patient', payerSub: 'sub_family', forName: 'Salma', totalMinor: 100000, kind: 'INSTALLMENTS', serviceLabel: 'Orthodontic plan stage 1',
        installments: { create: [
          { seq: 1, dueAt: new Date('2026-12-01'), amountMinor: 33334, paymentIntentIds: ['pay_a', 'pay_b'] },
          { seq: 2, dueAt: new Date('2026-12-31'), amountMinor: 33333, paymentIntentIds: ['pay_c'] },
          { seq: 3, dueAt: new Date('2027-01-30'), amountMinor: 33333, paymentIntentIds: [] },
        ] },
      } as never });
    });

    it('patient view: totals, oldest-first allocation, receipts, the refund and the chargeback all come from the Pay owner', async () => {
      const r = (await c.http().get(`${B}/finance`).set(await tok('sub_patient')).expect(200)).body;
      expect(r.plans[0].totals).toMatchObject({ paidMinor: 85000, refundedMinor: 10000, netPaidMinor: 75000, pendingMinor: 20000, outstandingMinor: 25000, state: 'PARTIAL' });
      expect(r.plans[0].installments.map((i: { paidMinor: number }) => i.paidMinor)).toEqual([33334, 33333, 8333]);
      expect(r.plans[0].reconciled).toBe(true);
      expect(r.receipts.map((x: { paymentId: string }) => x.paymentId).sort()).toEqual(['pay_a', 'pay_b']);
      expect(r.receipts.find((x: { paymentId: string }) => x.paymentId === 'pay_b')).toMatchObject({ paidMinor: 35000, refundedMinor: 10000 });
      expect(new Date(r.receipts.find((x: { paymentId: string }) => x.paymentId === 'pay_a').paidAt).toISOString()).toBe('2026-12-02T10:00:00.000Z');
      expect(r.refunds).toEqual([expect.objectContaining({ id: 'rf_1', paymentId: 'pay_b', amountMinor: 10000, status: 'SETTLED' })]);
      expect(r.disputes).toEqual([expect.objectContaining({ id: 'dp_1', paymentId: 'pay_b', state: 'OPEN', amountMinor: 30000, currency: 'EGP' })]);
    });

    it('family payer: only the payments they made; the patient\'s refund and chargeback are not shown; a stranger sees nothing', async () => {
      const r = (await c.http().get(`${B}/finance`).set(await tok('sub_family')).expect(200)).body;
      expect(r.plans[0].viewer).toBe('PAYER');
      expect(r.receipts.map((x: { paymentId: string }) => x.paymentId)).toEqual(['pay_a']);
      expect(r.refunds).toEqual([]);
      expect(r.disputes).toEqual([]);
      expect((await c.http().get(`${B}/finance`).set(await tok('sub_other')).expect(200)).body.plans).toEqual([]);
    });

    it('refund check counts the refund the owner holds: 20000 left on pay_b, 20001 refused', async () => {
      const me = await tok('sub_patient');
      expect((await c.http().post(`${B}/finance/plans/pl_1/refund-check`).set(me).send({ paymentId: 'pay_b', amountMinor: 20000 }).expect(201)).body).toEqual({ allowed: true, maxMinor: 20000, reason: 'OK' });
      expect((await c.http().post(`${B}/finance/plans/pl_1/refund-check`).set(me).send({ paymentId: 'pay_b', amountMinor: 20001 }).expect(201)).body).toMatchObject({ allowed: false, reason: 'AMOUNT_EXCEEDS_REFUNDABLE' });
    });

    it('a payment the owner does not hold is not counted: the plan shows nothing paid and an unknown payment is 404', async () => {
      await c.prisma.passportPlanInstallment.update({ where: { planId_seq: { planId: 'pl_1', seq: 3 } }, data: { paymentIntentIds: ['pay_unknown'] } });
      const me = await tok('sub_patient');
      expect((await c.http().get(`${B}/finance`).set(me).expect(200)).body.plans[0].totals.paidMinor).toBe(85000);
      await c.http().post(`${B}/finance/plans/pl_1/refund-check`).set(me).send({ paymentId: 'pay_unknown', amountMinor: 100 }).expect(404);
    });
  });
}
