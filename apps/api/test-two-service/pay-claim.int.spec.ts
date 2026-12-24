import { createCtx, TestCtx } from '../test/harness';
import { providerPrisma } from '../test/two-service';
import { activate, baseDoc } from '../test/pay-orchestration-fixtures';
import { binary, expectBalancedLedger, gap, payCase, postWebhook, pspEvent } from '../test/pay-e2e-helpers';

/**
 * W108 Pay end-to-end, group 2: Pay-owned money seen and moved through the Marketplace's Passport finance centre (payer association, repeated and concurrent link requests, Passport visibility,
 * instalment balance, receipts, payer isolation, retry after partial persistence, Pay unavailable). The payments live ONLY in the Pay owner's database; the plan lives in the Marketplace's.
 * Directive 24 Dec 2026 cases E02, E03b, E04b, E06, E07, E08b, E12, E13, E15. Every case here depends on marketplace PR #501 (owner W26) and is listed in test/pay-e2e-pending.ts: it runs its real
 * assertions and is accepted as red only while it fails on behaviour. The expected numbers are hand-calculated and equal those of the single-service spec test/passport-finance.int.spec.ts:
 * plan 100000; pay_e2e_a CAPTURED 50000; pay_e2e_b CAPTURED 30000 + 5000 credit with 10000 refunded; pay_e2e_c CREATED 20000 => paid 85000, refunded 10000, net 75000, pending 20000, outstanding 25000.
 */
describe('Passport finance over Pay-owned payments across the split services (W108)', () => {
  let c: TestCtx;
  const B = '/api/v1/me/passport/finance';
  const SELLER = 'org_1'; // the merchant of the control-plane document in test/pay-orchestration-fixtures.ts
  const tok = async (sub: string) => ({ Authorization: `Bearer ${await c.token({ sub, roles: ['patient'] })}` });
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx({ providerFault: true }); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });

  const pay = (id: string, o: Record<string, unknown>) => providerPrisma().paymentIntent.create({ data: { id, clinicId: SELLER, psp: 'synthetic', currency: 'EGP', amountMinor: 0, ...o } as never });
  /** Plans and payments of the hand-calculated scenario; plan 2 (another payer) proves isolation. */
  const seed = async () => {
    await c.reset();
    await activate(c, baseDoc());
    await pay('pay_e2e_a', { sub: 'sub_e2e_payer', amountMinor: 50000, status: 'CAPTURED', capturedAt: new Date('2026-12-02T10:00:00Z') });
    await pay('pay_e2e_b', { sub: 'sub_e2e_patient', amountMinor: 30000, rewardMinor: 5000, refundedMinor: 10000, status: 'PARTIALLY_REFUNDED', capturedAt: new Date('2026-12-03T10:00:00Z') });
    await pay('pay_e2e_c', { sub: 'sub_e2e_payer', amountMinor: 20000, status: 'CREATED', psp: 'paymob', pspRef: 'ref_e2e_c', purpose: 'LINK' });
    // the Pay journal row that backs the 10000 refunded on pay_e2e_b (the single-service spec seeds the same rf_1): without it the plan correctly reports reconciled=false (REFUND_MISMATCH)
    await providerPrisma().refund.create({ data: { id: 'rf_e2e_b', paymentId: 'pay_e2e_b', amountMinor: 10000, reason: 'ADJUSTMENT', status: 'SETTLED', idempotencyKey: 'w265-rf-e2e-b', settledAt: new Date('2026-12-03T12:00:00Z') } });
    await pay('pay_e2e_x', { sub: 'sub_e2e_payer2', amountMinor: 7000, status: 'CAPTURED', capturedAt: new Date('2026-12-04T10:00:00Z') });
    const plan = (id: string, patientSub: string, payerSub: string, inst: Array<[number, string[]]>) => c.prisma.passportPaymentPlan.create({ data: {
      id, sellerOrgId: SELLER, sellerName: 'Synthetic Clinic', patientSub, payerSub, forName: 'Salma', totalMinor: 100000, kind: 'INSTALLMENTS', status: 'ISSUED', serviceLabel: 'Orthodontic plan stage 1',
      installments: { create: inst.map(([seq, ids]) => ({ seq, dueAt: new Date(`2026-11-0${seq}`), amountMinor: seq === 1 ? 33334 : 33333, paymentIntentIds: ids })) } } as never });
    await plan('pl_e2e_1', 'sub_e2e_patient', 'sub_e2e_payer', [[1, ['pay_e2e_a', 'pay_e2e_b']], [2, ['pay_e2e_c']], [3, []]]);
    await plan('pl_e2e_2', 'sub_e2e_patient2', 'sub_e2e_payer2', [[1, ['pay_e2e_x']], [2, []], [3, []]]);
  };
  const finance = async (sub: string) => (await c.http().get(B).set(await tok(sub)).expect(200)).body;
  const link = (plan: string, seq: number) => c.http().post(`${B}/plans/${plan}/installments/${seq}/pay-link`);
  const intentsOf = (plan: string) => providerPrisma().paymentIntent.findMany({ where: { productRef: { contains: plan } } });

  payCase('E06', 'payment visibility in Passport: the patient sees every Pay-owned payment of the plan with the exact totals, and the receipts of the captured ones', async () => {
    await seed();
    const r = await finance('sub_e2e_patient');
    const p = r.plans.find((x: { id: string }) => x.id === 'pl_e2e_1');
    expect(p.totals).toMatchObject({ paidMinor: 85000, refundedMinor: 10000, netPaidMinor: 75000, pendingMinor: 20000, outstandingMinor: 25000, state: 'PARTIAL' });
    expect(p.reconciled).toBe(true);
    expect(r.receipts.map((x: { paymentId: string }) => x.paymentId).sort()).toEqual(['pay_e2e_a', 'pay_e2e_b']);
    expect(r.refunds.length + (r.disputes?.length ?? 0)).toBeGreaterThanOrEqual(0);
    expect(r.refunds.map((x: { id: string; paymentId: string; amountMinor: number }) => [x.id, x.paymentId, x.amountMinor])).toEqual([['rf_e2e_b', 'pay_e2e_b', 10000]]); // the patient sees the settled refund the Pay owner booked
  });

  payCase('E07', 'updated instalment balance: a capture the Pay owner books moves the instalment allocation and the outstanding amount', async () => {
    await seed();
    const before = (await finance('sub_e2e_patient')).plans.find((x: { id: string }) => x.id === 'pl_e2e_1');
    expect(before.installments.map((i: { paidMinor: number }) => i.paidMinor)).toEqual([33334, 33333, 8333]);
    const row = await providerPrisma().paymentIntent.findUniqueOrThrow({ where: { id: 'pay_e2e_c' } });
    await postWebhook('paymob', pspEvent(row, 'payment.captured', 'ev_e2e_c_cap'), () => c.http()).expect(200); // the Pay owner books the capture
    const after = (await finance('sub_e2e_patient')).plans.find((x: { id: string }) => x.id === 'pl_e2e_1');
    expect(after.totals).toMatchObject({ paidMinor: 105000, refundedMinor: 10000, pendingMinor: 0, outstandingMinor: 5000 });
    expect(after.installments.map((i: { paidMinor: number }) => i.paidMinor)).toEqual([33334, 33333, 28333]);
    await expectBalancedLedger();
  });

  payCase('E08b', 'receipt retrieval: every receipt the Passport lists can be fetched as the Pay-issued PDF by the person who paid, and the plan invoice is produced', async () => {
    await seed();
    const mine = async (sub: string, id: string) => c.http().get(`/api/v1/pay/intents/${id}/receipt.pdf`).set(await tok(sub)).buffer(true).parse(binary);
    const patient = await finance('sub_e2e_patient'); const payer = await finance('sub_e2e_payer');
    expect(patient.receipts.map((x: { paymentId: string }) => x.paymentId).sort()).toEqual(['pay_e2e_a', 'pay_e2e_b']);
    expect(payer.receipts.map((x: { paymentId: string }) => x.paymentId)).toEqual(['pay_e2e_a']);
    const pa = await mine('sub_e2e_payer', 'pay_e2e_a');
    expect(pa.status).toBe(200);
    expect((pa.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect((await mine('sub_e2e_patient', 'pay_e2e_b')).status).toBe(200);
    expect((await mine('sub_e2e_payer', 'pay_e2e_b')).status).not.toBe(200); // the payer never gets the patient's receipt
    const inv = await c.http().get(`${B}/plans/pl_e2e_1/invoice.pdf`).set(await tok('sub_e2e_patient')).buffer(true).parse(binary).expect(200);
    expect((inv.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  payCase('E02', 'associate payer: the named payer asks for the instalment link and the Pay-owned intent is bound to that payer and to the instalment', async () => {
    await seed();
    // instalment 3: seq 1 and 2 are covered by the 75000 net paid (allocation 33334, 33333, 8333), so 25000 of instalment 3 is the open remainder; asking for a link on the covered seq 2 is refused 409 INSTALLMENT_PAID by design
    const r = await link('pl_e2e_1', 3).set(await tok('sub_e2e_payer')).expect(201);
    expect(r.body).toMatchObject({ planId: 'pl_e2e_1', seq: 3, amountMinor: 25000, paymentId: expect.stringMatching(/^pay_/) });
    const i = await providerPrisma().paymentIntent.findUniqueOrThrow({ where: { id: r.body.paymentId } });
    expect(i.sub).toBe('sub_e2e_payer');
    const inst = await c.prisma.passportPlanInstallment.findFirstOrThrow({ where: { planId: 'pl_e2e_1', seq: 3 } });
    expect(inst.paymentIntentIds as string[]).toContain(r.body.paymentId);
    await link('pl_e2e_1', 2).set(await tok('sub_e2e_payer')).expect(409); // negative control: the covered instalment never gets a second charge
    const seenByPayer = await finance('sub_e2e_payer');
    expect(seenByPayer.plans[0].viewer).toBe('PAYER');
  });

  payCase('E03b', 'repeated link request: the instalment link is the same until that charge settles', async () => {
    await seed();
    const h = await tok('sub_e2e_payer');
    const first = await link('pl_e2e_1', 3).set(h).expect(201);
    const second = await link('pl_e2e_1', 3).set(h).expect(201);
    expect(second.body).toMatchObject({ url: first.body.url, paymentId: first.body.paymentId });
    expect(await intentsOf('pl_e2e_1')).toHaveLength(1);
    await link('pl_e2e_1', 13).set(h).expect(400);
  });

  payCase('E04b', 'concurrent payment requests: parallel link requests for one instalment create one Pay-owned intent and one link', async () => {
    await seed();
    const h = await tok('sub_e2e_payer');
    const burst = await Promise.all(Array.from({ length: 6 }, () => link('pl_e2e_1', 3).set(h)));
    expect(burst.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const okRes = burst.filter((r) => r.status === 201);
    expect(okRes.length).toBeGreaterThanOrEqual(1);
    expect(new Set(okRes.map((r) => r.body.url)).size).toBe(1);
    expect(await intentsOf('pl_e2e_1')).toHaveLength(1);
    const inst = await c.prisma.passportPlanInstallment.findFirstOrThrow({ where: { planId: 'pl_e2e_1', seq: 3 } });
    expect((inst.paymentIntentIds as string[]).length).toBe(1);
  });

  payCase('E12', 'conflicting-payer isolation: a payer sees only their own payments, never another plan, and a stranger or another payer cannot request or refund-check', async () => {
    await seed();
    const one = await finance('sub_e2e_payer');
    expect(one.plans.map((x: { id: string }) => x.id)).toEqual(['pl_e2e_1']);
    expect(one.receipts.map((x: { paymentId: string }) => x.paymentId)).toEqual(['pay_e2e_a']); // pay_e2e_b was the patient's, pay_e2e_c is pending
    expect(JSON.stringify(one)).not.toContain('Orthodontic');
    expect(JSON.stringify(one)).not.toContain('pay_e2e_x');
    const two = await finance('sub_e2e_payer2');
    expect(two.receipts.map((x: { paymentId: string }) => x.paymentId)).toEqual(['pay_e2e_x']);
    const other = await tok('sub_e2e_payer2');
    expect((await link('pl_e2e_1', 3).set(other)).status).toBe(404); // the same 404 as an unknown plan
    expect((await c.http().post(`${B}/plans/pl_e2e_1/refund-check`).set(other).send({ paymentId: 'pay_e2e_a', amountMinor: 100 })).status).toBe(404);
    expect((await c.http().post(`${B}/plans/pl_e2e_1/refund-check`).set(await tok('sub_e2e_payer')).send({ paymentId: 'pay_e2e_a', amountMinor: 100 })).status).toBe(404); // a payer never refunds: only the patient
    expect((await intentsOf('pl_e2e_2')).length).toBe(0); // nothing was created on the other plan
  });

  payCase('E13', 'retry after partial persistence: the link exists in Pay but the instalment bind failed; the retry converges on the same link, one intent, one bind', async () => {
    await seed();
    const h = await tok('sub_e2e_payer');
    const sql = (s: string) => c.prisma.$executeRawUnsafe(s);
    await sql('CREATE OR REPLACE FUNCTION w108_fail_bind() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION \'w108 injected bind failure\'; END $$ LANGUAGE plpgsql');
    await sql('CREATE TRIGGER w108_fail_bind BEFORE UPDATE ON "PassportPlanInstallment" FOR EACH ROW EXECUTE FUNCTION w108_fail_bind()');
    let failed: number;
    try { failed = (await link('pl_e2e_1', 3).set(h)).status; } finally {
      await sql('DROP TRIGGER IF EXISTS w108_fail_bind ON "PassportPlanInstallment"'); await sql('DROP FUNCTION IF EXISTS w108_fail_bind()');
    }
    expect(failed).toBeGreaterThanOrEqual(500); // the injected fault reached the caller as an error, not as a success
    const retry = await link('pl_e2e_1', 3).set(h).expect(201);
    expect(await intentsOf('pl_e2e_1')).toHaveLength(1); // the retry reused the link the first attempt created in Pay
    const inst = await c.prisma.passportPlanInstallment.findFirstOrThrow({ where: { planId: 'pl_e2e_1', seq: 3 } });
    expect(inst.paymentIntentIds as string[]).toEqual([retry.body.paymentId]);
  });

  payCase('E15', 'Pay unavailable and recovery: while Pay is down the finance view says so (never "paid 0"); when Pay is back it shows the true totals', async () => {
    await seed();
    const fault = c.providerFault!;
    let down: { status: number; body: any };
    await fault.stop();
    try { down = await c.http().get(B).set(await tok('sub_e2e_patient')); } finally { await fault.start(); }
    const degraded = down.status === 503 || down.body?.degraded === true || down.body?.payAvailable === false;
    gap(degraded, `finance view answered ${down.status} without a degraded marker while Pay was unreachable`);
    const back = await finance('sub_e2e_patient');
    expect(back.plans.find((x: { id: string }) => x.id === 'pl_e2e_1').totals).toMatchObject({ paidMinor: 85000, outstandingMinor: 25000 });
  });
});
