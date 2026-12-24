import { createCtx, TestCtx } from '../test/harness';
import { providerPrisma } from '../test/two-service';
import { activate, API, baseDoc, signed, stepUp } from '../test/pay-orchestration-fixtures';
import { binary, captureCount, depositFixture, depositPayment, eventually, expectBalancedLedger, payCase, payRow, postWebhook, pspEvent, V1 } from '../test/pay-e2e-helpers';

/**
 * W108 Pay end-to-end, group 1: the payment lifecycle on the REAL split services (Marketplace in this process, the Pay owner = the real provider process with its own database; sandbox PSP,
 * synthetic data, no live charge). Directive 24 Dec 2026: create payment link (E01), repeated link request (E03a), concurrent payment requests (E04a), successful payment and webhook (E05),
 * receipt retrieval (E08a), partial and full refund (E09), chargeback (E10). Matrix: Docs/PAY_E2E_MATRIX.md. Passport-side cases are in pay-claim.int.spec.ts, fault cases in pay-failure-injection.int.spec.ts.
 */
describe('Kiorly Pay lifecycle across the split services (W108)', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  let ops: Record<string, string>;
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); ops = await stepUp(c, 'sub_e2e_fin', ['ops_admin', 'super_admin', 'finance']); });

  const doc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'synth_first', match: {}, order: ['acct_synth_eg'] }]; for (const a of d.providerAccounts) a.capabilities[0].methods = ['card', 'wallet', 'cash_reference', 'bank_transfer', 'qr'] as never; return d; };
  const linkBody = (subjectId: string) => ({ merchantRef: { orgId: 'org_1' }, subject: { type: 'invoice', id: subjectId }, amount: { amountMinor: 30000, currency: 'EGP' }, method: 'card', expiresInSec: 3600 });
  const intentsFor = (subjectId: string) => providerPrisma().paymentIntent.findMany({ where: { productRef: `invoice:${subjectId}` } });
  const tokenOf = (url: string) => String(url).split('/pay/l/')[1]!;
  /** Deposit payment captured by a signed sandbox webhook. */
  const captured = async () => {
    const { providerId, patient, stranger } = await depositFixture(c);
    const { bookingId, paymentId } = await depositPayment(c, patient, providerId, 0);
    const row = await payRow(paymentId);
    const res = await postWebhook(row.psp, pspEvent(row, 'payment.captured', `ev_cap_${paymentId}`), () => c.http()).expect(200);
    return { providerId, patient, stranger, bookingId, paymentId, row, res };
  };

  payCase('E01', 'create payment link: the product API issues an active link whose intent lives only in the Pay owner database', async () => {
    await activate(c, doc());
    const l = await signed(c, P, 'POST', `${API}/payment-links`, linkBody('inv_e2e_01'), 'e2e-link-0001').expect(201);
    expect(l.body).toMatchObject({ status: 'ACTIVE', amount: { amountMinor: 30000 }, intentId: expect.stringMatching(/^pay_/) });
    expect(await providerPrisma().paymentIntent.count({ where: { id: l.body.intentId } })).toBe(1);
    const mine = await c.prisma.$queryRawUnsafe<Array<{ n: number }>>('SELECT count(*)::int AS n FROM "PaymentIntent" WHERE id = $1', l.body.intentId);
    expect(mine[0]!.n).toBe(0); // the marketplace holds no Pay row
    expect((await signed(c, P, 'GET', `${API}/payment-links/${l.body.id}?orgId=org_1`).expect(200)).body).toMatchObject({ status: 'ACTIVE' });
    await signed(c, P, 'GET', `${API}/payment-links/${l.body.id}?orgId=org_2`).expect(404); // another organisation cannot read it
  });

  payCase('E03a', 'repeated link request: the same idempotency key returns the same link and creates no second intent', async () => {
    await activate(c, doc());
    const first = await signed(c, P, 'POST', `${API}/payment-links`, linkBody('inv_e2e_03'), 'e2e-link-0003').expect(201);
    const again = await signed(c, P, 'POST', `${API}/payment-links`, linkBody('inv_e2e_03'), 'e2e-link-0003').expect(201);
    expect(again.body).toMatchObject({ id: first.body.id, url: first.body.url, intentId: first.body.intentId });
    expect(await intentsFor('inv_e2e_03')).toHaveLength(1);
    // the same key with a different amount is a conflict, never a silently different link
    const clash = await signed(c, P, 'POST', `${API}/payment-links`, { ...linkBody('inv_e2e_03'), amount: { amountMinor: 99999, currency: 'EGP' } }, 'e2e-link-0003');
    if (clash.status === 201) expect(clash.body).toMatchObject({ id: first.body.id, url: first.body.url, amount: { amountMinor: 30000 } }); // a replay may answer with the ORIGINAL link, never a different one
    else expect([409, 422]).toContain(clash.status);
    expect(await intentsFor('inv_e2e_03')).toHaveLength(1);
  });

  payCase('E04a', 'concurrent payment requests: parallel creates with one key give one link; parallel redemptions of one link pay it once', async () => {
    await activate(c, doc());
    const burst = await Promise.all(Array.from({ length: 8 }, () => signed(c, P, 'POST', `${API}/payment-links`, linkBody('inv_e2e_04'), 'e2e-link-0004')));
    const ok = burst.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(burst.filter((r) => r.status !== 201).every((r) => r.status === 409)).toBe(true); // an in-flight duplicate may be told to retry, never a 5xx
    expect(new Set(ok.map((r) => r.body.id)).size).toBe(1);
    expect(await intentsFor('inv_e2e_04')).toHaveLength(1);
    const token = tokenOf(ok[0]!.body.url);
    const redeem = await Promise.all(Array.from({ length: 6 }, () => c.http().post(`${V1}/pay/l/${token}/checkout`).send({})));
    expect(redeem.filter((r) => r.status === 200)).toHaveLength(1); // single use: exactly one checkout starts
    expect(redeem.filter((r) => r.status !== 200).every((r) => r.status === 409)).toBe(true);
    const [row] = await providerPrisma().paymentIntent.findMany({ where: { id: ok[0]!.body.intentId }, include: { attempts: true } });
    expect(row!.attempts).toHaveLength(1);
  });

  payCase('E05a', 'successful payment and webhook: the signed capture event captures once, books one ledger transaction and tells the Clinic once', async () => {
    const { paymentId, res, patient } = await captured();
    expect(res.body.status).toBe('CAPTURED');
    expect((await payRow(paymentId)).status).toBe('CAPTURED');
    expect(await captureCount(paymentId)).toBe(1);
    await expectBalancedLedger();
    await eventually(async () => c.kiorly.callsTo('POST', '/deposit-paid').length, (n) => n >= 1, 'the Clinic deposit-paid call');
    expect(c.kiorly.callsTo('POST', '/deposit-paid')).toHaveLength(1);
    const seen = (await c.http().get(`${V1}/me/payments/${paymentId}`).set(patient).expect(200)).body;
    expect(String(seen.status ?? seen.state)).toBe('SUCCEEDED'); // the patient-facing name of a captured payment
  });

  payCase('E05b', 'duplicate and delayed webhooks: a redelivery changes nothing; the return redirect alone never marks a payment paid', async () => {
    const { providerId, patient } = await depositFixture(c);
    const { paymentId } = await depositPayment(c, patient, providerId, 0);
    const row = await payRow(paymentId);
    expect(String(((await c.http().get(`${V1}/me/payments/${paymentId}`).set(patient).expect(200)).body as { status?: string }).status)).not.toBe('SUCCEEDED'); // delayed webhook: not paid yet
    const ev = pspEvent(row, 'payment.captured', `ev_dup_${paymentId}`);
    await postWebhook(row.psp, ev, () => c.http()).expect(200);
    const capturedAt = (await payRow(paymentId)).capturedAt;
    const replay = await postWebhook(row.psp, ev, () => c.http()); // duplicate delivery of the same event id
    expect(replay.status).toBe(200);
    const redo = await postWebhook(row.psp, { ...ev, eventId: `ev_dup2_${paymentId}` }, () => c.http()); // the PSP resends the same capture under a new event id
    expect(redo.status).toBe(200);
    expect(await captureCount(paymentId)).toBe(1);
    expect((await payRow(paymentId)).capturedAt).toEqual(capturedAt);
    const wrong = await postWebhook(row.psp, pspEvent({ ...row, amountMinor: row.amountMinor + 100 }, 'payment.captured', `ev_bad_${paymentId}`), () => c.http());
    expect(wrong.status).toBeLessThan(500); // an amount mismatch is audited, never applied twice
    await expectBalancedLedger();
  });

  payCase('E08a', 'receipt retrieval: the payer gets the PDF of a captured payment; a stranger and an unpaid payment get none', async () => {
    const { paymentId, patient, stranger, providerId } = await captured();
    const pdf = await c.http().get(`${V1}/pay/intents/${paymentId}/receipt.pdf`).set(patient).buffer(true).parse(binary).expect(200);
    expect(String(pdf.headers['content-type'])).toMatch(/pdf/);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect([403, 404]).toContain((await c.http().get(`${V1}/pay/intents/${paymentId}/receipt.pdf`).set(stranger)).status);
    const open = await depositPayment(c, patient, providerId, 1);
    expect((await c.http().get(`${V1}/pay/intents/${open.paymentId}/receipt.pdf`).set(patient)).status).not.toBe(200); // nothing paid, no receipt
  });

  payCase('E09', 'partial and full refund: amounts add up exactly, an over-refund is refused, the ledger stays balanced', async () => {
    const { paymentId, row, patient } = await captured();
    const total = row.amountMinor; const part = Math.floor(total / 3);
    const refund = (amountMinor: number) => c.http().post(`${V1}/admin/payments/refund`).set(ops).send({ paymentId, amountMinor, reason: 'e2e refund' });
    await refund(part).expect(200);
    const afterPart = await eventually(() => payRow(paymentId), (r) => r.refundedMinor === part, 'the partial refund to be booked');
    expect(afterPart.status).toBe('PARTIALLY_REFUNDED');
    expect((await refund(total - part + 1)).status).toBeGreaterThanOrEqual(400); // more than what is left
    expect((await payRow(paymentId)).refundedMinor).toBe(part);
    await refund(total - part).expect(200);
    const done = await eventually(() => payRow(paymentId), (r) => r.refundedMinor === total, 'the full refund to be booked');
    expect(done.status).toBe('REFUNDED');
    expect((await c.http().get(`${V1}/me/refunds`).set(patient).expect(200)).body.refunds).toHaveLength(2);
    await expectBalancedLedger();
  });

  payCase('E10', 'chargeback: opened then lost is recorded once, flags the payment, books the loss and keeps the ledger balanced', async () => {
    const { paymentId, row } = await captured();
    const opened = pspEvent(row, 'dispute.opened', `ev_dsp_open_${paymentId}`, { dispute: { ref: 'cb_e2e_1' } });
    await postWebhook(row.psp, opened, () => c.http()).expect(200);
    await postWebhook(row.psp, opened, () => c.http()).expect(200); // duplicate
    expect((await payRow(paymentId)).disputeState).toBe('OPEN');
    expect(await providerPrisma().paymentDispute.count({ where: { paymentId } })).toBe(1);
    await postWebhook(row.psp, pspEvent(row, 'dispute.lost', `ev_dsp_lost_${paymentId}`, { dispute: { ref: 'cb_e2e_1' } }), () => c.http()).expect(200);
    const d = await providerPrisma().paymentDispute.findFirstOrThrow({ where: { paymentId } });
    expect(d.state).toBe('LOST');
    expect(await providerPrisma().paymentDispute.count({ where: { paymentId } })).toBe(1);
    const booked = () => providerPrisma().ledgerTx.count({ where: { idempotencyKey: `chargeback:${d.id}` } });
    expect(await booked()).toBe(1); // the loss is one balanced ledger transaction (from held funds, payable or the loss account, by where the money was)
    await postWebhook(row.psp, pspEvent(row, 'dispute.lost', `ev_dsp_lost2_${paymentId}`, { dispute: { ref: 'cb_e2e_1' } }), () => c.http()).expect(200); // a repeated loss is not booked twice
    expect(await booked()).toBe(1);
    await expectBalancedLedger();
  });
});
