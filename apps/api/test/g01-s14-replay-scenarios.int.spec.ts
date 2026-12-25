import { readFileSync } from 'node:fs';
import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { PayOrchestratorService } from '@kiorly/platform/pay/orchestration/pay-orchestrator.service';
import { GrowthConfigService } from '../src/growth/growth-public';
import { __resetPaySecrets } from '@kiorly/platform/pay/pay-secrets';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/**
 * G01 section S14 scenario rows R068-R082 (W439, 26 Dec 2026): the fifteen "replay" scenarios of Kiorly Pay, each driven through the REAL services on a real private Postgres.
 *
 * Method: every scenario states its EXPECTED journal, payment state, balances and product notifications as hand-written literals, derived from the ledger rules
 * (capture: PSP_CLEARING debit / HELD credit; refund request: HELD debit / REFUND_PAYABLE credit; refund settle: REFUND_PAYABLE debit / PSP_CLEARING credit; release: HELD to PAYABLE;
 * payout: PAYABLE debit / PSP_CLEARING credit; chargeback: see applyChargebackLoss). The expectation is never read back from the code under test.
 * The "invoice" of a Kiorly product (Clinic) is the sequence of signed product notifications it receives: that is what the scenario asserts on the product side.
 * Evidence level of a green run: FIXTURE_TESTED (synthetic provider, SIMULATED mode, no PSP, no bank, no real money, no real message).
 */
describe('G01 S14 replay scenarios R068-R082 (real services, expected results written by hand)', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const ORG = 'org_1';
  const SECRET = ['cb', 'fixture', 'value', '0123456789'].join('-');
  const flush = async () => { for (let i = 0; i < 6; i++) await c.get(OutboxService).processBatch(200); };
  const sent: Array<{ body: string }> = [];
  let answer = 200; const orig = globalThis.fetch;

  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; process.env.KX_TEST_PAY_CB_SECRET = SECRET;
    c = await createCtx();
    globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
      const url = String(u);
      if (!url.startsWith('https://clinic-callbacks.example.org')) return orig(u as never, init);
      sent.push({ body: String(init?.body) });
      return new Response('{}', { status: answer });
    }) as typeof fetch;
  });
  afterAll(async () => { globalThis.fetch = orig; delete process.env.KX_PAY_ORCHESTRATION; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; delete process.env.KX_TEST_PAY_CB_SECRET; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); __resetPaySecrets(); c.get(GrowthConfigService).invalidate(); sent.length = 0; answer = 200; });

  const doc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'route_s14', match: {}, order: ['acct_synth_eg'] }]; d.productCallbacks = [{ product: P, url: 'https://clinic-callbacks.example.org/kiorly-pay/events', secretRef: 'env:KX_TEST_PAY_CB_SECRET' }]; return d; };
  const create = (amountMinor: number, subjectId: string, idem?: string) => signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: ORG }, subject: { type: 'invoice', id: subjectId }, amount: { amountMinor, currency: 'EGP' }, method: 'card' }, idem);
  const row = (id: string) => c.prisma.paymentIntent.findUniqueOrThrow({ where: { id }, include: { attempts: { orderBy: { seq: 'asc' } }, refunds: true } });
  const body = (type: string, id: string, extra: Record<string, unknown> = {}, eventId?: string) => {
    return JSON.stringify({ eventId: eventId ?? `${type}_${id}`, type, pspRef: extra.pspRef, paymentId: id, currency: 'EGP', occurredAt: new Date().toISOString(), ...extra });
  };
  const hook = (raw: string) => c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(raw)).send(raw);
  const capture = async (id: string, eventId?: string, extra: Record<string, unknown> = {}) => { const p = await row(id); const r = await hook(body('payment.captured', id, { pspRef: p.pspRef, amountMinor: p.amountMinor, ...extra }, eventId)); expect(r.status).toBe(200); return r; };
  const refund = (id: string, amountMinor: number, idem: string) => signed(c, P, 'POST', `${API}/payment-intents/${id}/refunds`, { orgId: ORG, amountMinor, reason: 'scenario refund' }, idem);
  /** The whole journal, one line per entry: "<tx kind> <account> dr=<debit> cr=<credit>", sorted (so only the content matters, never the creation order). */
  const journal = async (): Promise<string[]> => {
    const tx = await c.prisma.ledgerTx.findMany({ include: { entries: true } });
    return tx.flatMap((t) => t.entries.map((e) => `${t.kind} ${e.account} dr=${e.debitMinor} cr=${e.creditMinor}`)).sort();
  };
  const balanced = async () => { for (const g of await c.prisma.ledgerEntry.groupBy({ by: ['currency'], _sum: { debitMinor: true, creditMinor: true } })) expect(g._sum.debitMinor).toBe(g._sum.creditMinor); };
  /** What the product (Clinic) was told, ordered by the contract sequence: "<event type>:<status>#<sequence>". */
  const told = (): string[] => sent.map((s) => JSON.parse(s.body)).sort((a, b) => a.data.sequence - b.data.sequence).map((b) => `${b.type}:${b.data.status}#${b.data.sequence}`);
  const reconcile = async () => (await c.get(PayService).reconcileDaily(new Date())) as unknown as { status: string; discrepancies: Array<{ type: string }> };
  const setup = async () => { await activate(c, doc()); };

  // ───────────── R068 duplicates ─────────────
  it('R068 duplicates: the same capture delivered three times and once more under a new event id posts and tells once', async () => {
    await setup();
    const id = (await create(10000, 'inv_68').expect(201)).body.id;
    for (let i = 0; i < 3; i++) await capture(id, 'cap68');
    await capture(id, 'cap68-resent');
    await flush();
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0']);
    expect(await row(id)).toMatchObject({ status: 'CAPTURED', refundedMinor: 0, amountMinor: 10000 });
    expect(told()).toEqual(['PaymentIntentStatusChanged:REQUIRES_ACTION#1', 'PaymentIntentStatusChanged:SUCCEEDED#2']);
    expect((await reconcile()).discrepancies.map((d) => d.type)).not.toContain('LEDGER_UNBALANCED');
    await balanced();
  });

  // ───────────── R069 out of order ─────────────
  it('R069 out of order: failed, then authorised, then captured (the PSP is the truth): captured once, recorded as capture-after-failed, the product sees the real order', async () => {
    await setup();
    const id = (await create(10000, 'inv_69').expect(201)).body.id;
    const p = await row(id);
    await hook(body('payment.failed', id, { pspRef: p.pspRef, amountMinor: 10000 })).expect(200);
    expect((await row(id)).status).toBe('FAILED');
    await hook(body('payment.authorized', id, { pspRef: p.pspRef, amountMinor: 10000 })).expect(200); // nothing to authorise any more: ignored
    expect((await row(id)).status).toBe('FAILED');
    await capture(id);
    await flush();
    expect((await row(id)).status).toBe('CAPTURED');
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0']);
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.capture_after_failed', resourceId: id } })).toBe(1);
    expect(told()).toEqual(['PaymentIntentStatusChanged:REQUIRES_ACTION#1', 'PaymentIntentStatusChanged:FAILED#2', 'PaymentIntentStatusChanged:SUCCEEDED#3']);
    // an authorisation arriving after the capture never undoes it
    await hook(body('payment.authorized', id, { pspRef: p.pspRef, amountMinor: 10000 }, 'late-auth')).expect(200);
    expect((await row(id)).status).toBe('CAPTURED');
    expect(await journal()).toHaveLength(2);
  });

  it('R069 out of order: a refund confirmation that overtakes its refund request changes nothing; the refund then settles once on its own', async () => {
    await setup();
    const id = (await create(10000, 'inv_69b').expect(201)).body.id;
    await capture(id);
    const p = await row(id);
    const early = await hook(body('refund.settled', id, { pspRef: p.pspRef, refundRef: 'ps_rf_early', amountMinor: 4000 }));
    expect(early.status).toBe(200);
    expect(await c.prisma.refund.count()).toBe(0);
    expect(await journal()).toHaveLength(2); // still only the capture
    await refund(id, 4000, 'refund-key-69b').expect(201);
    await flush();
    expect(await journal()).toEqual([
      'CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0',
      'REFUND_REQUEST HELD:org_1 dr=4000 cr=0', 'REFUND_REQUEST REFUND_PAYABLE dr=0 cr=4000',
      'REFUND_SETTLED PSP_CLEARING dr=0 cr=4000', 'REFUND_SETTLED REFUND_PAYABLE dr=4000 cr=0',
    ].sort());
    expect(await row(id)).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedMinor: 4000 });
    await balanced();
  });

  // ───────────── R070 late events ─────────────
  it('R070 late events: a capture that reaches us two days late, after the payment was cancelled here, is recorded with the PSP time, once, and audited', async () => {
    await setup();
    const id = (await create(10000, 'inv_70').expect(201)).body.id;
    const p = await row(id);
    await hook(body('payment.voided', id, { pspRef: p.pspRef, amountMinor: 10000 })).expect(200);
    expect((await row(id)).status).toBe('VOIDED');
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    await capture(id, 'cap70-late', { occurredAt: twoDaysAgo });
    await capture(id, 'cap70-late-again', { occurredAt: twoDaysAgo });
    await flush();
    const after = await row(id);
    expect(after.status).toBe('CAPTURED');
    expect(after.capturedAt?.toISOString()).toBe(twoDaysAgo); // the PSP's time, not the arrival time
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0']);
    expect(await c.prisma.auditLog.count({ where: { action: 'pay.capture_after_void', resourceId: id } })).toBe(1);
    expect(told()).toEqual(['PaymentIntentStatusChanged:REQUIRES_ACTION#1', 'PaymentIntentStatusChanged:CANCELED#2', 'PaymentIntentStatusChanged:SUCCEEDED#3']);
  });

  // ───────────── R071 network loss after debit ─────────────
  it('R071 network loss after debit: the provider debited but the answer was lost: UNKNOWN, never retried elsewhere, the retry returns the same payment, the later capture posts once', async () => {
    await setup();
    SyntheticPspAdapter.script.set('acct_synth_eg', ['timeout']);
    const first = await create(10000, 'inv_71', 'renewal-key-71-0001').expect(201);
    expect(first.body.status).toBe('UNKNOWN');
    const again = await create(10000, 'inv_71', 'renewal-key-71-0001').expect(201); // the client lost the answer and sends the same request
    expect(again.body.id).toBe(first.body.id);
    const id = first.body.id as string;
    expect((await row(id)).attempts).toHaveLength(1); // one provider call ever, no second attempt anywhere
    expect(await c.prisma.paymentIntent.count()).toBe(1);
    expect(await journal()).toEqual([]); // nothing is booked on an unknown outcome
    await capture(id); // the provider's truth arrives (it did debit the payer)
    await capture(id, 'cap71-retry');
    await flush();
    expect(await row(id)).toMatchObject({ status: 'CAPTURED' });
    expect((await row(id)).attempts).toMatchObject([{ state: 'SUCCEEDED', resolvedBy: 'WEBHOOK' }]); // the unknown attempt is settled by the provider's word
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0']);
    expect(told().filter((t) => t.includes('SUCCEEDED'))).toHaveLength(1);
    expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'checkout')).toHaveLength(1);
  });

  // ───────────── R072 delayed balance update ─────────────
  it('R072 delayed balance update: the money is booked at capture, the product learns later; a slow product never loses or repeats the update', async () => {
    await setup();
    const id = (await create(10000, 'inv_72').expect(201)).body.id;
    await capture(id);
    // the books are already right while the product has heard nothing
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0']);
    expect(sent).toHaveLength(0);
    const pending = await c.prisma.outboxEvent.findMany({ where: { type: 'kiorly_pay.product_event', status: 'PENDING' } });
    expect(pending.length).toBe(2); // REQUIRES_ACTION and SUCCEEDED are both waiting
    await flush();
    expect(told()).toEqual(['PaymentIntentStatusChanged:REQUIRES_ACTION#1', 'PaymentIntentStatusChanged:SUCCEEDED#2']);
    await flush(); await flush(); // later passes change nothing
    expect(sent).toHaveLength(2);
    expect(await c.prisma.outboxEvent.count({ where: { type: 'kiorly_pay.product_event', status: 'SENT' } })).toBe(2);
  });

  // ───────────── R073 invoice failure ─────────────
  it('R073 invoice failure: the product fails to take the paid notice (its invoice step errors): the payment stays booked once, the notice is retried and delivered once when the product recovers', async () => {
    await setup();
    const id = (await create(10000, 'inv_73').expect(201)).body.id;
    await flush(); // REQUIRES_ACTION delivered
    sent.length = 0; answer = 503;
    await capture(id);
    await flush();
    const failing = await c.prisma.outboxEvent.findFirstOrThrow({ where: { type: 'kiorly_pay.product_event', dedupeKey: { contains: ':SUCCEEDED' } } });
    expect(failing.status).not.toBe('SENT');
    expect(failing.attempts).toBeGreaterThan(0);
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0']); // the failure of the invoice step never touches the money
    await capture(id, 'cap73-redelivery'); // the PSP redelivers meanwhile: still one capture
    answer = 200; sent.length = 0;
    await c.prisma.outboxEvent.update({ where: { id: failing.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await flush();
    expect((await c.prisma.outboxEvent.findUniqueOrThrow({ where: { id: failing.id } })).status).toBe('SENT');
    expect(told()).toEqual(['PaymentIntentStatusChanged:SUCCEEDED#2']);
    await flush();
    expect(sent).toHaveLength(1);
    expect(await journal()).toHaveLength(2);
  });

  // ───────────── R074 double renewal ─────────────
  it('R074 double renewal: a renewal retried with its key is one payment; a second capture of that payment posts nothing more', async () => {
    await setup();
    const key = ['renewal', '2027', '01', 'sub_74'].join('-');
    const a = (await create(25000, 'sub_74_2027_01', key).expect(201)).body.id as string;
    const b = (await create(25000, 'sub_74_2027_01', key).expect(201)).body.id as string;
    expect(b).toBe(a);
    expect(await c.prisma.paymentIntent.count()).toBe(1);
    await capture(a, 'c74-1'); await capture(a, 'c74-2');
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=25000', 'CAPTURE PSP_CLEARING dr=25000 cr=0']);
    // the same key with another amount is refused, never a second charge
    await signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: ORG }, subject: { type: 'invoice', id: 'sub_74_2027_01' }, amount: { amountMinor: 26000, currency: 'EGP' }, method: 'card' }, key).expect(409);
    expect(await c.prisma.paymentIntent.count()).toBe(1);
  });

  // ───────────── R075 partial refund ─────────────
  it('R075 partial refund: two partial refunds and a replayed refund request book exactly the refunded sums; over-refund is refused; the product sees each step', async () => {
    await setup();
    const id = (await create(10000, 'inv_75').expect(201)).body.id;
    await capture(id);
    await refund(id, 3000, 'refund-key-75-a').expect(201);
    await refund(id, 3000, 'refund-key-75-a').expect(201); // replay of the same request
    await refund(id, 2000, 'refund-key-75-b').expect(201);
    await refund(id, 5001, 'refund-key-75-c').expect(400); // 5000 are left: 5001 is refused
    await flush();
    expect(await journal()).toEqual([
      'CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0',
      'REFUND_REQUEST HELD:org_1 dr=3000 cr=0', 'REFUND_REQUEST REFUND_PAYABLE dr=0 cr=3000',
      'REFUND_REQUEST HELD:org_1 dr=2000 cr=0', 'REFUND_REQUEST REFUND_PAYABLE dr=0 cr=2000',
      'REFUND_SETTLED PSP_CLEARING dr=0 cr=3000', 'REFUND_SETTLED REFUND_PAYABLE dr=3000 cr=0',
      'REFUND_SETTLED PSP_CLEARING dr=0 cr=2000', 'REFUND_SETTLED REFUND_PAYABLE dr=2000 cr=0',
    ].sort());
    expect(await row(id)).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedMinor: 5000 });
    const states = told();
    expect(states.filter((s) => s.startsWith('PaymentIntentStatusChanged:PARTIALLY_REFUNDED'))).toHaveLength(1); // the intent-level event is de-duplicated per refunded total; each refund has its own event (next line)
    expect(states.filter((s) => s.startsWith('PaymentRefundStatusChanged:SUCCEEDED'))).toHaveLength(2);
    await balanced();
  });

  // ───────────── R077 chargeback ─────────────
  it('R077 chargeback: opened then lost while the money is still held: the PSP takes it back once, a redelivered loss and a late win change nothing, and a refund meanwhile is refused', async () => {
    await setup();
    const id = (await create(10000, 'inv_77').expect(201)).body.id;
    await capture(id);
    const p = await row(id);
    const dsp = (type: string, eventId: string) => hook(body(type, id, { pspRef: p.pspRef, amountMinor: 10000, dispute: { ref: 'cb_77' } }, eventId));
    await dsp('dispute.opened', 'd1').expect(200);
    await refund(id, 1000, 'refund-key-77').expect(409); // double-refund guard: the PSP would pay the patient twice
    await dsp('dispute.lost', 'd2').expect(200);
    await dsp('dispute.lost', 'd2').expect(200); // redelivery
    await dsp('dispute.lost', 'd3').expect(200); // re-sent under a new id
    await dsp('dispute.won', 'd4').expect(200); // a win after a loss is not honoured silently: nothing moves
    await flush();
    expect(await journal()).toEqual(['CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0', 'CHARGEBACK_FROM_HELD HELD:org_1 dr=10000 cr=0', 'CHARGEBACK_FROM_HELD PSP_CLEARING dr=0 cr=10000'].sort());
    expect(await row(id)).toMatchObject({ status: 'REFUNDED', refundedMinor: 10000, disputeState: 'LOST' });
    expect(await c.prisma.paymentDispute.count()).toBe(1);
    await balanced();
  });

  // ───────────── R079 PSP change ─────────────
  it('R079 PSP change: after routing moves to another provider, a payment made before the change is still captured, refunded and booked under its original provider', async () => {
    const d1 = doc(); d1.routing.rules = [{ id: 'route_s14', match: {}, order: ['acct_synth_eg'] }];
    await activate(c, d1);
    const old = (await create(10000, 'inv_79_old').expect(201)).body.id as string;
    expect((await row(old)).attempts[0].providerAccountId).toBe('acct_synth_eg');
    const d2 = doc(); d2.routing.rules = [{ id: 'route_s14', match: {}, order: ['acct_paymob_eg'] }];
    await activate(c, d2);
    const fresh = (await create(5000, 'inv_79_new').expect(201)).body.id as string;
    expect((await row(fresh)).attempts[0].providerAccountId).toBe('acct_paymob_eg');
    await capture(old); // the OLD provider's webhook still applies to the OLD payment
    await refund(old, 4000, 'refund-key-79').expect(201);
    await flush();
    expect((await row(old)).attempts[0].providerAccountId).toBe('acct_synth_eg'); // history never rewritten
    expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'refund').every((x) => x.account === 'acct_synth_eg')).toBe(true);
    expect(await journal()).toEqual([
      'CAPTURE HELD:org_1 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0',
      'REFUND_REQUEST HELD:org_1 dr=4000 cr=0', 'REFUND_REQUEST REFUND_PAYABLE dr=0 cr=4000',
      'REFUND_SETTLED PSP_CLEARING dr=0 cr=4000', 'REFUND_SETTLED REFUND_PAYABLE dr=4000 cr=0',
    ].sort());
    expect(await row(fresh)).toMatchObject({ status: 'CREATED' }); // the new payment waits for its own provider
  });

  // ───────────── R080 split payments across tenders ─────────────
  it('R080 split payments across tenders: one invoice paid by two separate payments books each under its own payment, refunds hit the right one, and the HELD total is the sum less refunds', async () => {
    await setup();
    const card = (await create(6000, 'inv_80').expect(201)).body.id as string;
    const link = (await create(4000, 'inv_80').expect(201)).body.id as string; // the second tender for the same invoice
    expect(card).not.toBe(link);
    await capture(card); await capture(link);
    await refund(link, 4000, 'refund-key-80').expect(201);
    await flush();
    expect(await row(card)).toMatchObject({ status: 'CAPTURED', refundedMinor: 0 });
    expect(await row(link)).toMatchObject({ status: 'REFUNDED', refundedMinor: 4000 });
    const held = await c.prisma.ledgerEntry.aggregate({ where: { account: 'HELD:org_1' }, _sum: { debitMinor: true, creditMinor: true } });
    expect((held._sum.creditMinor ?? 0) - (held._sum.debitMinor ?? 0)).toBe(6000);
    expect(await c.prisma.ledgerTx.count({ where: { paymentId: card } })).toBe(1); // the card payment has only its capture
    expect(await c.prisma.ledgerTx.count({ where: { paymentId: link } })).toBe(3); // capture, refund request, refund settled
    await balanced();
  });

  // ───────────── R081 cross-branch allocation (Pay boundary) ─────────────
  it('R081 cross-branch allocation: Pay books per organisation only; a branch level report is refused (branches live in the Clinic) and no branch account is ever created', async () => {
    await setup();
    const a = (await create(8000, 'inv_81_branchA').expect(201)).body.id as string;
    const b = (await create(2000, 'inv_81_branchB').expect(201)).body.id as string;
    await capture(a); await capture(b);
    const accounts = (await journal()).map((l) => l.split(' ')[1]);
    expect([...new Set(accounts)].sort()).toEqual(['HELD:org_1', 'PSP_CLEARING']);
    const fin = await c.as('fin_a', { roles: ['finance'] });
    const refused = await c.http().get('/api/v1/admin/payments/reports/rollup?level=branch').set(fin);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('INVALID_LEVEL');
    const ok = await c.http().get('/api/v1/admin/payments/reports/rollup?level=organisation').set(fin);
    expect(ok.status).toBe(200);
  });

  // ───────────── R076 / R082 deposit path (payouts) ─────────────
  describe('deposit path with payouts', () => {
    const CL = 'cl_s14';
    const paymob = (id: string, extra: Record<string, unknown> = {}) => { const raw = JSON.stringify({ type: 'payment.captured', paymentId: id, pspRef: `ref_${id}`, amountMinor: 10000, currency: 'EGP', occurredAt: new Date().toISOString(), eventId: `e_${id}`, ...extra }); return c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(raw)).send(raw); };
    const deposit = async (id: string, booking: string, amountMinor = 10000) => {
      await c.prisma.paymentIntent.create({ data: { id, clinicId: CL, bookingId: booking, purpose: 'DEPOSIT', amountMinor, currency: 'EGP', psp: 'paymob', pspRef: `ref_${id}` } });
      await paymob(id, { amountMinor }).expect(200);
    };

    it('R078 bank mismatch: a bank report that disagrees with our books is reported row by row and moves nothing; a reported chargeback is booked once even when the same line comes in a second file', async () => {
      await deposit('pay_78a', 'bk_78a', 10000); await deposit('pay_78b', 'bk_78b', 7000);
      const day = new Date().toISOString().slice(0, 10);
      const books = await journal();
      // report 1: A with a lower amount, B missing, a capture we never made
      const csv1 = ['reference,type,amount,fee,date', `ref_pay_78a,capture,95.00,0,${day}`, `ghost_ref_78,capture,12.34,0,${day}`].join('\n');
      expect(await c.get(PayService).importSettlementFile({ psp: 'paymob', filename: 'bank-78-1.csv', content: csv1, actor: 'fin_a' })).toMatchObject({ duplicate: false, imported: 2, disputesRecorded: 0 });
      expect(await c.get(PayService).importSettlementFile({ psp: 'paymob', filename: 'bank-78-1-renamed.csv', content: csv1, actor: 'fin_a' })).toMatchObject({ duplicate: true, imported: 0 }); // same bytes: nothing
      expect(await c.prisma.pspSettlementLine.count()).toBe(2);
      const run = await reconcile();
      expect(run.status).toBe('DISCREPANCIES');
      expect(run.discrepancies.map((d) => d.type).sort()).toEqual(['AMOUNT_MISMATCH', 'MISSING_AT_PSP', 'UNKNOWN_AT_PSP']);
      expect(run.discrepancies.find((d) => d.type === 'MISSING_AT_PSP')).toMatchObject({ ref: 'pay_78b' });
      expect(run.discrepancies.find((d) => d.type === 'AMOUNT_MISMATCH')).toMatchObject({ ref: 'pay_78a', detail: { ours: 10000, psp: 9500 } });
      expect(await journal()).toEqual(books); // reconciliation reports, it never moves money
      // report 2 and 3: the PSP says A lost a chargeback of 95.00; a second, different file repeats the same line
      const cb = (n: number) => ['reference,type,amount,fee,date', `ref_pay_78a,chargeback,95.00,0,${day}`, `ref_pay_78a,fee,${n}.00,0,${day}`].join('\n');
      expect(await c.get(PayService).importSettlementFile({ psp: 'paymob', filename: 'bank-78-2.csv', content: cb(0), actor: 'fin_a' })).toMatchObject({ disputesRecorded: 1 });
      await c.get(PayService).importSettlementFile({ psp: 'paymob', filename: 'bank-78-3.csv', content: cb(1), actor: 'fin_a' });
      expect(await c.prisma.paymentDispute.count()).toBe(1);
      expect((await journal()).filter((l) => l.startsWith('CHARGEBACK'))).toEqual(['CHARGEBACK_FROM_HELD HELD:cl_s14 dr=9500 cr=0', 'CHARGEBACK_FROM_HELD PSP_CLEARING dr=0 cr=9500'].sort());
      expect(await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: 'pay_78a' } })).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedMinor: 9500, disputeState: 'LOST' });
      expect((await reconcile()).discrepancies.map((d) => d.type)).not.toContain('CHARGEBACK_NOT_RECORDED');
      await balanced();
    });

    it('R076 refund after payout: the paid-out deposit cannot be refunded as a plain refund (no money invented from HELD), and the journal does not change', async () => {
      await deposit('pay_76', 'bk_76');
      expect(await c.get(PayService).releaseForBooking('bk_76', 'COMPLETED')).toBe('COMPLETED');
      const run = await c.get(PayService).runPayouts(new Date('2026-12-06T06:00:00Z'));
      expect(run.payouts).toEqual([{ payoutRef: expect.any(String), clinicId: CL, amountMinor: 10000 }]);
      const before = await journal();
      expect(before).toEqual([
        'CAPTURE HELD:cl_s14 dr=0 cr=10000', 'CAPTURE PSP_CLEARING dr=10000 cr=0',
        'PAYOUT PAYABLE:cl_s14 dr=10000 cr=0', 'PAYOUT PSP_CLEARING dr=0 cr=10000',
        'RELEASE_COMPLETED HELD:cl_s14 dr=10000 cr=0', 'RELEASE_COMPLETED PAYABLE:cl_s14 dr=0 cr=10000',
      ].sort());
      await expect(c.get(PayService).refund('pay_76', { reason: 'late patient claim', amountMinor: 2000, idempotencyKey: 'rf-76-key-1' })).rejects.toMatchObject({ response: expect.objectContaining({ code: 'ALREADY_RELEASED' }) });
      expect(await journal()).toEqual(before);
      expect(await c.prisma.refund.count()).toBe(0);
      await balanced();
    });

    it('R077 chargeback after payout: a lost chargeback on a paid-out deposit is booked as a Kiorly loss once, never from the provider balance, and the books balance', async () => {
      await deposit('pay_77b', 'bk_77b');
      await c.get(PayService).releaseForBooking('bk_77b', 'COMPLETED');
      await c.get(PayService).runPayouts(new Date('2026-12-06T06:00:00Z'));
      const dsp = (type: string, eventId: string) => paymob('pay_77b', { type, eventId, dispute: { ref: 'cb_77b' } });
      await dsp('dispute.opened', 'x1').expect(200);
      await dsp('dispute.lost', 'x2').expect(200);
      await dsp('dispute.lost', 'x2').expect(200);
      expect((await journal()).filter((l) => l.startsWith('CHARGEBACK'))).toEqual(['CHARGEBACK_LOSS CHARGEBACK_LOSS dr=10000 cr=0', 'CHARGEBACK_LOSS PSP_CLEARING dr=0 cr=10000'].sort());
      await balanced();
    });

    it('R082 suspended provider with funds due: a suspended merchant takes no new payment, its held and payable money is not lost or moved by the suspension, and refunds of held money still work', async () => {
      await activate(c, doc());
      // a payment taken while ACTIVE and still held
      const held = (await create(10000, 'inv_82_held').expect(201)).body.id as string;
      await capture(held);
      await deposit('pay_82', 'bk_82', 7000);
      await c.get(PayService).releaseForBooking('bk_82', 'COMPLETED'); // owed to the provider, not yet paid out
      const before = await journal();
      // the provider (merchant) is suspended in the control plane
      const sus = doc(); sus.merchants[0].status = 'SUSPENDED';
      await activate(c, sus);
      const refused = await create(3000, 'inv_82_new');
      expect(refused.status).toBe(422);
      expect(JSON.stringify(refused.body)).toContain('MERCHANT_NOT_ACTIVE');
      expect(await journal()).toEqual(before); // nothing moved by the suspension itself
      // money already taken is still serviced: the held payment is refundable
      await refund(held, 10000, 'refund-key-82').expect(201);
      await flush();
      const net = async (account: string) => { const r = (await c.prisma.ledgerEntry.aggregate({ where: { account }, _sum: { debitMinor: true, creditMinor: true } }))._sum; return (r.creditMinor ?? 0) - (r.debitMinor ?? 0); };
      expect(await net('PAYABLE:cl_s14')).toBe(7000); // the released amount stays owed to the clinic; its payout is a finance decision, not an effect of the suspension
      expect(await net('HELD:org_1')).toBe(0);
      expect(await net('REFUND_PAYABLE')).toBe(0);
      await balanced();
    });
  });

  it('the scenario list is complete: R068..R082 each have a named test in this file', () => {
    const src = readFileSync(__filename, 'utf8');
    for (let n = 68; n <= 82; n++) expect(src).toMatch(new RegExp(`it\\('R0${n}[ b]`));
  });
});
