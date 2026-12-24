import { createCtx, TestCtx } from '../test/harness';
import { providerPrisma } from '../test/two-service';
import { stepUp } from '../test/pay-orchestration-fixtures';
import { binary, captureCount, depositFixture, depositPayment, eventually, expectBalancedLedger, marketplaceFault, payCase, payDirect, payRow, postWebhook, pspEvent, V1 } from '../test/pay-e2e-helpers';

/**
 * W108 Pay end-to-end, group 3: failure injection on the real split services. Directive 24 Dec 2026: missing-intent recovery (E11), retry after partial persistence at the Pay level (E13a),
 * Marketplace unavailable (E14), duplicate and delayed events (E05b is in pay-lifecycle). The Marketplace is stopped and restarted on its fixed port (`marketplaceFault`): while it is down the Pay
 * owner's process must keep taking money, books and refunds, and what it owed the Marketplace or the Clinic must be delivered after the restart, once. Sandbox PSP only.
 */
describe('Kiorly Pay under failure on the split services (W108)', () => {
  let c: TestCtx;
  let ops: Record<string, string>;
  beforeAll(async () => { process.env.KX_PAY_WEBHOOK_INBOX = 'true'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_WEBHOOK_INBOX; await c.close(); });
  beforeEach(async () => { await c.reset(); ops = await stepUp(c, 'sub_e2e_fin', ['ops_admin', 'super_admin', 'finance']); });

  payCase('E11', 'missing-intent recovery: a capture event that overtakes its payment is accepted and kept, then applied once when the payment exists (authorised replay)', async () => {
    const ev = { eventId: 'ev_e2e_late', type: 'payment.captured', pspRef: 'ref_e2e_late', paymentId: 'pay_e2e_late', amountMinor: 15000, occurredAt: new Date().toISOString() };
    const first = await postWebhook('paymob', ev, () => c.http()).expect(200);
    expect(first.body.status).toBe('ACCEPTED'); // the PSP is not asked to retry: the Pay owner keeps the event
    const kept = await providerPrisma().payWebhookInbox.findFirstOrThrow({ where: { paymentRef: 'pay_e2e_late' } });
    expect(kept).toMatchObject({ state: 'FAILED', failureClass: 'RETRYABLE' });
    expect(await providerPrisma().paymentIntent.count({ where: { id: 'pay_e2e_late' } })).toBe(0); // nothing was invented
    await providerPrisma().paymentIntent.create({ data: { id: 'pay_e2e_late', clinicId: 'org_1', amountMinor: 15000, currency: 'EGP', psp: 'paymob', pspRef: 'ref_e2e_late', purpose: 'LINK' } as never });
    await c.http().post(`${V1}/admin/payments/webhook-inbox/${kept.id}/replay`).set(ops).send({ reason: 'e2e missing intent recovery' }).expect(200);
    expect((await payRow('pay_e2e_late')).status).toBe('CAPTURED');
    expect(await captureCount('pay_e2e_late')).toBe(1);
    expect((await postWebhook('paymob', ev, () => c.http()).expect(200)).body.status).toBe('DUPLICATE'); // the same event again changes nothing
    expect((await c.http().post(`${V1}/admin/payments/webhook-inbox/${kept.id}/replay`).set(ops).send({ reason: 'again' })).status).toBeGreaterThanOrEqual(400); // a PROCESSED event is not replayed
    expect(await captureCount('pay_e2e_late')).toBe(1);
    await expectBalancedLedger();
  });

  payCase('E11b', 'missing-intent recovery: an event for a payment that never appears stays visible for ops and never books money', async () => {
    const ev = { eventId: 'ev_e2e_ghost', type: 'payment.captured', pspRef: 'ref_e2e_ghost', paymentId: 'pay_e2e_ghost', amountMinor: 9900, occurredAt: new Date().toISOString() };
    await postWebhook('paymob', ev, () => c.http()).expect(200);
    const rows = (await c.http().get(`${V1}/admin/payments/webhook-inbox`).set(ops).expect(200)).body;
    expect(JSON.stringify(rows)).toContain('pay_e2e_ghost'); // listed as metadata
    expect(await providerPrisma().ledgerTx.count()).toBe(0);
    expect(await providerPrisma().paymentIntent.count()).toBe(0);
  });

  payCase('E14', 'Marketplace unavailable: Pay captures, issues the receipt and refunds on its own; the Clinic is told once after the Marketplace is back', async () => {
    const { providerId, patient } = await depositFixture(c);
    const { paymentId } = await depositPayment(c, patient, providerId, 0); // the booking needs the Marketplace: made BEFORE the outage
    const row = await payRow(paymentId);
    const mp = marketplaceFault(c);
    expect(await mp.isDown()).toBe(false); // negative control: the listener is up before the fault
    await mp.stop();
    try {
      expect(await mp.isDown()).toBe(true); // the outage is real: connection refused on the Marketplace port
      await postWebhook(row.psp, pspEvent(row, 'payment.captured', `ev_mp_${paymentId}`), payDirect).expect(200); // straight at the Pay process
      expect((await payRow(paymentId)).status).toBe('CAPTURED');
      expect(await captureCount(paymentId)).toBe(1);
      const pdf = await payDirect().get(`${V1}/pay/intents/${paymentId}/receipt.pdf`).set(patient).buffer(true).parse(binary).expect(200);
      expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
      const seen = (await payDirect().get(`${V1}/me/payments/${paymentId}`).set(patient).expect(200)).body as { status?: string; state?: string };
      expect(String(seen.status ?? seen.state)).toBe('SUCCEEDED');
      const half = Math.floor(row.amountMinor / 2);
      await payDirect().post(`${V1}/admin/payments/refund`).set(ops).send({ paymentId, amountMinor: half, reason: 'e2e outage refund' }).expect(200);
      await eventually(() => payRow(paymentId), (r) => r.refundedMinor === half, 'the refund booked while the Marketplace is down');
      await expectBalancedLedger();
    } finally { await mp.start(); }
    expect(await mp.isDown()).toBe(false);
    await eventually(async () => c.kiorly.callsTo('POST', '/deposit-paid').length, (n) => n >= 1, 'the Clinic deposit-paid call after the Marketplace came back');
    await new Promise((r) => setTimeout(r, 3000)); // nothing is delivered twice by the retry
    expect(c.kiorly.callsTo('POST', '/deposit-paid')).toHaveLength(1);
    expect(await captureCount(paymentId)).toBe(1);
    expect((await c.http().get(`${V1}/me/profile`).set(patient).expect(200)).body).toBeTruthy(); // a Marketplace-served route answers again
  });

  payCase('E13a', 'retry after partial persistence at Pay: a capture whose notification could not be delivered is retried to delivery once, never booked twice', async () => {
    const { providerId, patient } = await depositFixture(c);
    const { paymentId } = await depositPayment(c, patient, providerId, 0);
    const row = await payRow(paymentId);
    const mp = marketplaceFault(c);
    await mp.stop();
    try {
      await postWebhook(row.psp, pspEvent(row, 'payment.captured', `ev_pp_${paymentId}`), payDirect).expect(200);
      await postWebhook(row.psp, pspEvent(row, 'payment.captured', `ev_pp_${paymentId}`), payDirect).expect(200); // the PSP retries while the Marketplace is still down
    } finally { await mp.start(); }
    await eventually(async () => c.kiorly.callsTo('POST', '/deposit-paid').length, (n) => n >= 1, 'delivery after the restart');
    expect(await captureCount(paymentId)).toBe(1);
    await expectBalancedLedger();
  });
});
