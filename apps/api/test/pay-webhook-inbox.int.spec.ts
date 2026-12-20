import { createCtx, TestCtx } from './harness';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { INBOX_MAX_ATTEMPTS, PayWebhookInboxService } from '@kiorly/platform/pay/pay-webhook-inbox.service';

/** Kiorly Pay WS2, mandate sections 15 and 23 (P0): durable webhook inbox, dedupe, out-of-order events, dead letter and authorised replay. */
describe('Kiorly Pay durable PSP webhook inbox (KX_PAY_WEBHOOK_INBOX)', () => {
  let c: TestCtx;
  let ops: { Authorization: string };
  const send = (ev: Record<string, unknown>) => { const raw = JSON.stringify(ev); return c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(raw)).send(raw); };
  const intent = (id: string, amountMinor = 15000) => c.prisma.paymentIntent.create({ data: { id, clinicId: 'cl_1', amountMinor, currency: 'EGP', psp: 'paymob', pspRef: `ref_${id}`, purpose: 'LINK' } });
  const captured = (id: string, eventId: string, amountMinor = 15000) => ({ eventId, type: 'payment.captured', pspRef: `ref_${id}`, paymentId: id, amountMinor, occurredAt: new Date().toISOString() });
  beforeAll(async () => { process.env.KX_PAY_WEBHOOK_INBOX = 'true'; c = await createCtx(); ops = await c.as('ops_admin', { roles: ['ops_admin'] }); });
  afterAll(async () => { delete process.env.KX_PAY_WEBHOOK_INBOX; await c.close(); });
  beforeEach(async () => { await c.reset(); });

  it('stores the verified event before answering, processes it once, and answers a redelivery DUPLICATE', async () => {
    await intent('pay_a');
    const r = await send(captured('pay_a', 'e1')).expect(200);
    expect(r.body.status).toBe('CAPTURED');
    expect((await send(captured('pay_a', 'e1')).expect(200)).body.status).toBe('DUPLICATE');
    const rows = await c.prisma.payWebhookInbox.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'PROCESSED', result: 'CAPTURED', attempts: 1, eventType: 'payment.captured', paymentRef: 'pay_a' });
    expect(rows[0].eventEnc).not.toContain('pay_a'); // encrypted at rest
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: 'capture:pay_a' } })).toBe(1);
  });

  it('an invalid signature is refused and nothing is stored', async () => {
    await c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', 'bad').send(JSON.stringify(captured('x', 'e9'))).expect(400);
    expect(await c.prisma.payWebhookInbox.count()).toBe(0);
    expect(c.get(PayWebhookInboxService).invalidSignatures.get('paymob')).toBeGreaterThan(0);
  });

  it('an event that overtakes its payment is accepted (200), kept FAILED, and applied by the retry job once the payment exists', async () => {
    const r = await send(captured('pay_late', 'e2')).expect(200);
    expect(r.body.status).toBe('ACCEPTED'); // the PSP is not asked to retry: we own the retry
    const row = await c.prisma.payWebhookInbox.findFirstOrThrow();
    expect(row).toMatchObject({ state: 'FAILED', failureClass: 'RETRYABLE' });
    await intent('pay_late');
    const inbox = c.get(PayWebhookInboxService);
    expect((await inbox.drain(50, new Date(Date.now() - 60_000))).processed).toBe(0); // back-off not yet passed
    expect(await inbox.drain(50, new Date(Date.now() + 3600_000))).toMatchObject({ processed: 1 });
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: 'pay_late' } })).status).toBe('CAPTURED');
  });

  it('out of order: an authorisation arriving after the capture changes nothing; a failure after capture does not undo it', async () => {
    await intent('pay_o');
    await send(captured('pay_o', 'c1')).expect(200);
    expect((await send({ eventId: 'a1', type: 'payment.authorized', pspRef: 'ref_pay_o', paymentId: 'pay_o', amountMinor: 15000, occurredAt: new Date().toISOString() }).expect(200)).body.status).toBe('ALREADY_PROCESSED');
    expect((await send({ eventId: 'f1', type: 'payment.failed', pspRef: 'ref_pay_o', paymentId: 'pay_o', amountMinor: 15000, occurredAt: new Date().toISOString() }).expect(200)).body.status).toBe('FAILED_RECORDED');
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: 'pay_o' } })).status).toBe('CAPTURED');
    expect(await c.prisma.ledgerTx.count()).toBe(1);
  });

  it('a business rejection (amount mismatch) is dead-lettered at once and audited; replay needs ops, a reason, and only FAILED or DEAD rows', async () => {
    await intent('pay_m');
    expect((await send(captured('pay_m', 'm1', 1)).expect(200)).body.status).toBe('ACCEPTED');
    const row = await c.prisma.payWebhookInbox.findFirstOrThrow();
    expect(row).toMatchObject({ state: 'DEAD', failureClass: 'BUSINESS_REJECTION' });
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.webhook_dead_letter', resourceId: row.id } })).toBe(1);
    const list = await c.http().get('/api/v1/admin/payments/webhook-inbox?state=DEAD').set(ops).expect(200);
    expect(list.body).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('eventEnc');
    await c.http().get('/api/v1/admin/payments/webhook-inbox').set(await c.as('sub_amira')).expect(403);
    await c.http().post(`/api/v1/admin/payments/webhook-inbox/${row.id}/replay`).set(ops).send({ reason: 'short' }).expect(400);
    // the replay goes through the same state machine: still a mismatch, so DEAD again; the replay is audited
    const rep = await c.http().post(`/api/v1/admin/payments/webhook-inbox/${row.id}/replay`).set(ops).send({ reason: 'PSP confirmed the amount on the phone, retrying' }).expect(200);
    expect(rep.body.state).toBe('DEAD');
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.webhook_replay', resourceId: row.id } })).toBe(1);
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: 'pay_m' } })).status).toBe('CREATED');
    // a processed event cannot be replayed
    await send(captured('pay_m', 'm2')).expect(200);
    const ok = await c.prisma.payWebhookInbox.findFirstOrThrow({ where: { eventId: 'm2' } });
    await c.http().post(`/api/v1/admin/payments/webhook-inbox/${ok.id}/replay`).set(ops).send({ reason: 'trying to replay a processed event' }).expect(409);
  });

  it('a retryable failure becomes DEAD after the retry budget, and an authorised replay applies it once the cause is fixed', async () => {
    await send(captured('pay_g', 'g1')).expect(200);
    const inbox = c.get(PayWebhookInboxService);
    for (let i = 0; i < INBOX_MAX_ATTEMPTS; i++) await inbox.drain(50, new Date(Date.now() + 365 * 86400_000));
    const row = await c.prisma.payWebhookInbox.findFirstOrThrow();
    expect(row.state).toBe('DEAD');
    await intent('pay_g');
    const rep = await c.http().post(`/api/v1/admin/payments/webhook-inbox/${row.id}/replay`).set(ops).send({ reason: 'payment row restored from the migration batch' }).expect(200);
    expect(rep.body).toMatchObject({ state: 'PROCESSED', result: 'CAPTURED' });
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: 'capture:pay_g' } })).toBe(1);
  });

  it('an unknown but correctly signed event type is kept as IGNORED, not refused', async () => {
    const r = await send({ eventId: 'u1', type: 'payout.paid', pspRef: 'x', amountMinor: 10, occurredAt: new Date().toISOString() }).expect(200);
    expect(r.body.status).toBe('IGNORED');
    expect(await c.prisma.payWebhookInbox.findFirstOrThrow()).toMatchObject({ state: 'IGNORED', result: 'UNKNOWN_EVENT_TYPE' });
  });

  it('parallel deliveries of the same event post the capture once', async () => {
    await intent('pay_p');
    const rs = await Promise.all(Array.from({ length: 6 }, () => send(captured('pay_p', 'p1'))));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(await c.prisma.payWebhookInbox.count()).toBe(1);
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: 'capture:pay_p' } })).toBe(1);
  });
});
