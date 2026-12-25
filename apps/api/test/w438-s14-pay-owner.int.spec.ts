import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { postLedgerTx } from '@kiorly/platform/pay/pay-ledger';
import { PayReconcileService } from '@kiorly/platform/pay/pay-reconcile.service';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';
import type { PayControlPlaneDoc } from '@kiorly/platform/pay/orchestration/types';

/**
 * G01 S14 (W438, lane L01) on a real private Postgres, synthetic data, SIMULATED providers only (the sandbox-fake Paymob adapter and the synthetic reference provider).
 * Rows: R008 (replace a provider with no ledger change), R035 (merchant suspension and offboarding), R030 (settlement batches), R036/R037/R040 (amounts authorized, captured, settled).
 * Evidence class: FIXTURE_TESTED. Never sandbox, certified-hardware or live evidence; no real money, no real PSP call.
 */
describe('G01 S14 Pay owner rows (W438)', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const flush = async () => { for (let i = 0; i < 4; i++) await c.get(OutboxService).processBatch(200); };
  const create = (org: string, amountMinor: number, o: Record<string, unknown> = {}, idem?: string) => signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: org }, subject: { type: 'appointment', id: `ap_${amountMinor}_${Math.random().toString(36).slice(2, 8)}` }, amount: { amountMinor, currency: 'EGP' }, method: 'card', ...o }, idem);
  const intent = (id: string) => c.prisma.paymentIntent.findUniqueOrThrow({ where: { id } });
  const captured = async (paymentId: string) => {
    const p = await intent(paymentId);
    const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: p.currency, occurredAt: new Date().toISOString() });
    const synth = p.psp === 'synth' || p.psp === 'synth2';
    const r = await c.http().post(`/api/v1/pay/webhooks/${p.psp}`).set('content-type', 'application/json').set(synth ? 'x-synthetic-signature' : 'x-psp-signature', synth ? SyntheticPspAdapter.sign(ev) : FakePspAdapter.sign(ev)).send(ev);
    expect(r.status).toBe(200);
    await flush();
  };
  const refund = (org: string, id: string, amountMinor?: number, idem?: string) => signed(c, P, 'POST', `${API}/payment-intents/${id}/refunds`, { orgId: org, amountMinor, reason: 'patient cancelled' }, idem);
  const withDoc = (f: (d: PayControlPlaneDoc) => void) => { const d = baseDoc(); f(d); return d; };
  /** The journal of one payment with the payment id stripped from the key, so two payments on different providers compare equal when the money moves identically. */
  const journalShape = async (paymentId: string) => {
    const txs = await c.prisma.ledgerTx.findMany({ where: { paymentId }, include: { entries: true }, orderBy: { createdAt: 'asc' } });
    return txs.map((t) => `${t.kind}|${t.idempotencyKey.split(paymentId).join('<pay>').replace(/rf_[a-z0-9]+/g, '<rf>')}|${t.entries.map((e) => `${e.account}:${e.debitMinor}:${e.creditMinor}:${e.currency}`).sort().join(',')}`).sort();
  };

  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });

  describe('R008: replacing the provider changes no ledger entry', () => {
    it('the same payment, capture and partial refund on two different providers produce the identical journal and payment record', async () => {
      await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'first', match: {}, order: ['acct_paymob_eg', 'acct_synth_eg'] }]; }));
      const a = (await create('org_1', 12000).expect(201)).body.id;
      await captured(a); await refund('org_1', a, 5000).expect(201); await flush();
      await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'second', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; }));
      const b = (await create('org_1', 12000).expect(201)).body.id;
      await captured(b); await refund('org_1', b, 5000).expect(201); await flush();
      const [pa, pb] = [await intent(a), await intent(b)];
      expect([pa.providerAccountId, pb.providerAccountId]).toEqual(['acct_paymob_eg', 'acct_synth_eg']); // really two providers
      const [ja, jb] = [await journalShape(a), await journalShape(b)];
      expect(ja.length).toBeGreaterThanOrEqual(3); // capture, refund request, refund settle
      expect(jb).toEqual(ja);
      for (const f of ['status', 'amountMinor', 'refundedMinor', 'currency', 'purpose', 'feeMinor'] as const) expect(pb[f]).toEqual(pa[f]);
      const g = await c.prisma.ledgerEntry.groupBy({ by: ['currency'], _sum: { debitMinor: true, creditMinor: true } });
      for (const x of g) expect(x._sum.debitMinor).toBe(x._sum.creditMinor);
    });

    it('a payment keeps its ORIGINAL provider for refunds after routing moves on (no journal change, no second provider call)', async () => {
      await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'first', match: {}, order: ['acct_paymob_eg', 'acct_synth_eg'] }]; }));
      const a = (await create('org_1', 9000).expect(201)).body.id; await captured(a);
      await activate(c, withDoc((d) => { d.routing.rules = [{ id: 'second', match: {}, order: ['acct_synth_eg', 'acct_paymob_eg'] }]; }));
      await refund('org_1', a, 3000).expect(201); await flush();
      expect(SyntheticPspAdapter.calls.filter((x) => x.op === 'refund')).toHaveLength(0);
      expect((await intent(a)).providerAccountId).toBe('acct_paymob_eg');
    });
  });

  describe('R035: merchant suspension and offboarding', () => {
    const suspend = (status: 'SUSPENDED' | 'CLOSED' | 'ONBOARDING') => withDoc((d) => { d.merchants[0].status = status; });

    it.each(['SUSPENDED', 'CLOSED', 'ONBOARDING'] as const)('a %s merchant takes no new payment (422 MERCHANT_NOT_ACTIVE) and no intent row is written', async (status) => {
      await activate(c, baseDoc());
      await activate(c, suspend(status));
      const r = await create('org_1', 5000);
      expect(r.status).toBe(422); expect(r.body.code).toBe('MERCHANT_NOT_ACTIVE');
      expect(await c.prisma.paymentIntent.count()).toBe(0);
      expect(await c.prisma.ledgerTx.count()).toBe(0);
    });

    it('money already taken is still serviced after suspension: a late capture is recorded, a refund settles, the journal stays balanced', async () => {
      await activate(c, baseDoc());
      const early = (await create('org_1', 20000).expect(201)).body.id;
      const late = (await create('org_1', 7000).expect(201)).body.id;
      await captured(early);
      await activate(c, suspend('SUSPENDED'));
      await captured(late); // the provider's capture of a payment created before the suspension still lands
      expect((await intent(late)).status).toBe('CAPTURED');
      await refund('org_1', early, 8000).expect(201); await flush();
      expect((await c.prisma.refund.findFirstOrThrow({ where: { paymentId: early } })).status).toBe('SETTLED');
      const held = await c.prisma.ledgerEntry.aggregate({ where: { account: 'HELD:org_1' }, _sum: { debitMinor: true, creditMinor: true } });
      expect((held._sum.creditMinor ?? 0) - (held._sum.debitMinor ?? 0)).toBe(20000 + 7000 - 8000);
    });

    it('a merchant whose only provider-account link is suspended takes no new payment, and no provider is called', async () => {
      await activate(c, withDoc((d) => { d.merchants[0].accounts = d.merchants[0].accounts.map((a) => ({ ...a, status: 'SUSPENDED' as const })); }));
      const r = await create('org_1', 5000);
      expect(r.status).toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500);
      expect(await c.prisma.paymentIntent.count({ where: { status: { not: 'FAILED' }, providerAccountId: { not: null } } })).toBe(0);
      expect(SyntheticPspAdapter.calls).toHaveLength(0);
    });

    it('reinstating the merchant restores new payments (suspension is reversible, history untouched)', async () => {
      await activate(c, baseDoc());
      const first = (await create('org_1', 1000).expect(201)).body.id;
      await activate(c, suspend('SUSPENDED'));
      expect((await create('org_1', 1000)).status).toBe(422);
      await activate(c, baseDoc());
      expect((await create('org_1', 1000)).status).toBe(201);
      expect(await c.prisma.paymentIntent.findUnique({ where: { id: first } })).not.toBeNull();
    });

    it('tenant scope: org_2 can neither use org_1 merchant nor see its payment', async () => {
      await activate(c, baseDoc());
      const id = (await create('org_1', 4000).expect(201)).body.id;
      const r = await create('org_2', 4000, { merchantRef: { orgId: 'org_2', merchantId: 'm_org1' } });
      expect([403, 422]).toContain(r.status);
      expect(await c.prisma.paymentIntent.count({ where: { clinicId: 'org_2' } })).toBe(0);
      const g = await signed(c, P, 'GET', `${API}/payment-intents/${id}?orgId=org_2`);
      expect([403, 404]).toContain(g.status);
    });
  });

  describe('R030: settlement batches (vendor report files)', () => {
    const CSV = [
      'Transaction ID,Order ID,Type,Status,Amount (EGP),Fees,Settlement Date,Payout ID,Currency',
      '101010,5550001,Sale,Success,150.00,4.35,2026-11-25,PO-1,EGP',
      '101011,5550002,Sale,Failed,80.00,0,2026-11-25,PO-1,EGP',
      '101012,5550003,Sale,Success,200.50,5.80,2026-11-25,PO-1,EGP',
      '101013,5550003,Refund,Success,50.00,0,2026-11-25,PO-1,EGP',
    ].join('\n');
    const NET = 15000 - 435 + (20050 - 580) - 5000; // captures minus fees minus refunds, hand computed
    const svc = () => c.get(PayReconcileService);

    it('imports once: a failed row is not money, amounts are exact minor units, the batch total is hand-checked', async () => {
      const r = await svc().importFile({ psp: 'paymob', filename: 'r.csv', content: CSV, actor: 'finance_1' });
      expect(r).toMatchObject({ duplicate: false, imported: 3, rejected: [] });
      expect(r.totals).toMatchObject({ captures: 35050, refunds: 5000, fees: 1015, expectedNetMinor: NET });
      const lines = await c.prisma.pspSettlementLine.findMany({ orderBy: { pspRef: 'asc' } });
      expect(lines.map((l) => `${l.pspRef}:${l.kind}:${l.amountMinor}:${l.feeMinor}`)).toEqual(['5550001:CAPTURE:15000:435', '5550003:CAPTURE:20050:580', '5550003:REFUND:5000:0']);
      expect(lines.every((l) => l.payoutRef === 'PO-1' && l.fileId === r.fileId)).toBe(true);
    });

    it('the same bytes twice import nothing the second time (one file row, same lines)', async () => {
      await svc().importFile({ psp: 'paymob', filename: 'r.csv', content: CSV, actor: 'finance_1' });
      const again = await svc().importFile({ psp: 'paymob', filename: 'renamed.csv', content: CSV, actor: 'finance_2' });
      expect(again).toMatchObject({ duplicate: true, imported: 0 });
      expect(await c.prisma.pspSettlementFile.count()).toBe(1);
      expect(await c.prisma.pspSettlementLine.count()).toBe(3);
    });

    it('the same report for another provider is its own batch', async () => {
      await svc().importFile({ psp: 'paymob', filename: 'r.csv', content: CSV, actor: 'f' });
      const other = await svc().importFile({ psp: 'fawry', filename: 'r.csv', content: CSV, actor: 'f' });
      expect(other.duplicate).toBe(false);
      expect(await c.prisma.pspSettlementFile.count()).toBe(2);
    });

    it('a corrected file (new bytes, same order and kind) updates the line, it never doubles it', async () => {
      await svc().importFile({ psp: 'paymob', filename: 'r.csv', content: CSV, actor: 'f' });
      await svc().importFile({ psp: 'paymob', filename: 'r2.csv', content: CSV.replace('150.00,4.35', '150.00,4.40'), actor: 'f' });
      const l = await c.prisma.pspSettlementLine.findMany({ where: { pspRef: '5550001' } });
      expect(l).toHaveLength(1); expect(l[0].feeMinor).toBe(440);
    });

    it('unreadable rows are rejected with a reason and counted, never guessed (half-cent amount, bad date, no reference)', async () => {
      const bad = [CSV.split('\n')[0], '1,5550009,Sale,Success,150.555,0,2026-11-25,PO-2,EGP', '2,5550010,Sale,Success,10.00,0,not-a-date,PO-2,EGP', '3,,Sale,Success,10.00,0,2026-11-25,,EGP', '4,5550011,Sale,Success,10.00,0,2026-11-25,PO-2,EGP'].join('\n');
      const r = await svc().importFile({ psp: 'paymob', filename: 'bad.csv', content: bad, actor: 'f' });
      expect(r.imported).toBe(1);
      expect(r.rejected.map((x) => x.reason).sort()).toEqual(['BAD_AMOUNT', 'BAD_DATE', 'NO_REFERENCE']);
      expect((await c.prisma.pspSettlementFile.findFirstOrThrow()).rejected).toBe(3);
    });

    it('an unknown provider and an empty file are refused before anything is stored', async () => {
      await expect(svc().importFile({ psp: 'nope', filename: 'x', content: CSV, actor: 'f' })).rejects.toBeTruthy();
      await expect(svc().importFile({ psp: 'paymob', filename: 'x', content: '', actor: 'f' })).rejects.toBeTruthy();
      expect(await c.prisma.pspSettlementFile.count()).toBe(0);
    });

    const seedCaptured = async (ref: string, amountMinor: number, feeMinor: number) => {
      const p = await c.prisma.paymentIntent.create({ data: { id: `pay_w438_${ref}`, clinicId: 'org_1', amountMinor, currency: 'EGP', psp: 'paymob', pspRef: ref, status: 'CAPTURED', feeMinor, capturedAt: new Date('2026-11-25T10:00:00Z') } });
      await c.prisma.$transaction((tx) => postLedgerTx(tx, { key: `capture:${p.id}`, kind: 'CAPTURE', paymentId: p.id, postings: [{ account: 'PSP_CLEARING', debit: amountMinor, credit: 0 }, { account: 'HELD:org_1', debit: 0, credit: amountMinor }] }));
      return p;
    };

    it('daily reconciliation matches captures to the batch, flags a changed amount and a missing capture, and checks the payout against the batch', async () => {
      await seedCaptured('5550001', 15000, 435);
      await seedCaptured('5550003', 20049, 580); // we recorded 1 minor unit less than the vendor report
      await seedCaptured('5550099', 1000, 0); // captured on our side, absent from the report
      await svc().importFile({ psp: 'paymob', filename: 'r.csv', content: `${CSV}\n101014,PO-1,Payout,Success,${(NET / 100).toFixed(2)},0,2026-11-25,PO-1,EGP`, actor: 'f' });
      const run = await c.get(PayService).reconcileDaily(new Date('2026-11-25T12:00:00Z'));
      const types = (run.discrepancies as Array<{ type: string; ref: string }>).map((d) => `${d.type}:${d.ref}`).sort();
      expect(types).toEqual(['AMOUNT_MISMATCH:pay_w438_5550003', 'MISSING_AT_PSP:pay_w438_5550099'].sort());
      expect(await c.prisma.pspSettlementLine.count({ where: { matched: true } })).toBe(2); // the two lines that have a payment
    });

    it('a payout that does not equal captures minus fees minus refunds is reported with both numbers', async () => {
      await seedCaptured('5550001', 15000, 435); await seedCaptured('5550003', 20050, 580);
      await svc().importFile({ psp: 'paymob', filename: 'r.csv', content: `${CSV}\n101014,PO-1,Payout,Success,${((NET - 100) / 100).toFixed(2)},0,2026-11-25,PO-1,EGP`, actor: 'f' });
      const run = await c.get(PayService).reconcileDaily(new Date('2026-11-25T12:00:00Z'));
      const m = (run.discrepancies as Array<{ type: string; detail?: Record<string, number> }>).find((d) => d.type === 'PAYOUT_MISMATCH');
      expect(m?.detail).toEqual({ payoutMinor: NET - 100, expectedMinor: NET });
    });
  });

  describe('R036, R037, R040: amounts authorized, captured and settled are each tracked per payment and kept apart', () => {
    it('authorized and captured are different states with their own timestamps; a manual-capture payment is authorized first, captured later, and settled only by the report', async () => {
      await activate(c, baseDoc());
      const id = (await create('org_1', 10000, { captureMode: 'MANUAL' }).expect(201)).body.id;
      const p0 = await intent(id);
      expect(p0.capturedAt).toBeNull(); expect(p0.status).not.toBe('CAPTURED');
      expect(await c.prisma.ledgerTx.count({ where: { paymentId: id } })).toBe(0); // nothing authorized or requested is money in the journal
      await captured(id);
      const p1 = await intent(id);
      expect(p1.status).toBe('CAPTURED'); expect(p1.capturedAt).not.toBeNull();
      expect(await c.prisma.ledgerEntry.count({ where: { tx: { paymentId: id }, account: 'PSP_CLEARING', debitMinor: 10000 } })).toBe(1);
      expect(await c.prisma.pspSettlementLine.count({ where: { pspRef: p1.pspRef ?? '' } })).toBe(0); // settled evidence is a separate fact: none until the vendor report arrives
    });
  });

  describe('R018: business subscription money, provider payables, patient collections, promotions and refunds stay in separate books', () => {
    it('a SAAS (Kiorly subscription) merchant payment never touches the marketplace collection or provider payable accounts, and the books balance on their own', async () => {
      await activate(c, withDoc((d) => {
        d.merchants[0].isDefault = true;
        d.merchants.push({ id: 'm_saas', tenantRef: 'org_1', product: 'kiorly-clinic', country: 'EG', operatingModel: 'SAAS', status: 'ACTIVE', kybStatus: 'PROVIDER_MANAGED_PENDING', accounts: [{ providerAccountId: 'acct_paymob_eg', status: 'ACTIVE' }] });
      }));
      const deposit = (await create('org_1', 30000).expect(201)).body.id; await captured(deposit);
      const sub = await create('org_1', 55000, { merchantRef: { orgId: 'org_1', merchantId: 'm_saas' }, subject: { type: 'subscription', id: 'sub_w438' } }).expect(201);
      await captured(sub.body.id);
      const entries = await c.prisma.ledgerEntry.findMany({ where: { tx: { paymentId: sub.body.id } } });
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((e) => e.account.startsWith('SAAS:m_saas:'))).toBe(true); // its own book
      const marketplace = await c.prisma.ledgerEntry.findMany({ where: { tx: { paymentId: deposit } } });
      expect(marketplace.every((e) => !e.account.startsWith('SAAS:'))).toBe(true);
      const held = await c.prisma.ledgerEntry.aggregate({ where: { account: 'HELD:org_1' }, _sum: { debitMinor: true, creditMinor: true } });
      expect((held._sum.creditMinor ?? 0) - (held._sum.debitMinor ?? 0)).toBe(30000); // the subscription payment did not enter the patient deposits
      expect(await c.prisma.ledgerEntry.count({ where: { account: 'PAYABLE:org_1' } })).toBe(0); // and owes nothing to the provider
      const g = await c.prisma.ledgerEntry.groupBy({ by: ['currency'], _sum: { debitMinor: true, creditMinor: true } });
      for (const x of g) expect(x._sum.debitMinor).toBe(x._sum.creditMinor);
    });
  });

  describe('R023: one payment id correlates the request, the intent, the attempts, the journal, the refunds and the outbound events', () => {
    it('after create, capture and a partial refund no journal row, attempt, refund or product event of the payment is reachable only by a different key', async () => {
      await activate(c, baseDoc());
      const id = (await create('org_1', 18000).expect(201)).body.id;
      await captured(id); await refund('org_1', id, 6000).expect(201); await flush();
      const tx = await c.prisma.ledgerTx.findMany({ where: { paymentId: id } });
      expect(tx.length).toBe(3);
      expect(await c.prisma.ledgerTx.count({ where: { paymentId: null, idempotencyKey: { contains: id } } })).toBe(0); // no journal row names the payment in its key but lacks the link
      expect(await c.prisma.paymentAttempt.count({ where: { paymentId: id } })).toBeGreaterThan(0);
      const refunds = await c.prisma.refund.findMany({ where: { paymentId: id } });
      expect(refunds).toHaveLength(1);
      const events = await c.prisma.outboxEvent.findMany({});
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) expect([id, refunds[0].id]).toContain(e.aggregateId); // an event of this payment is keyed by the payment or by one of its refunds, never by anything else
      expect(events.filter((e) => e.aggregateId === id).length).toBeGreaterThanOrEqual(3);
      expect(events.some((e) => e.type === 'pay.refund_settled' && e.aggregateId === refunds[0].id)).toBe(true);
      // every event of this payment has a unique dedupe key (a retry can never be mistaken for a second event)
      expect(new Set(events.map((e) => e.dedupeKey)).size).toBe(events.length);
    });

    it('the caller request id is echoed on the response, so a product call can be found in the access log of the owner', async () => {
      await activate(c, baseDoc());
      const r = await create('org_1', 1000).set('x-request-id', 'req-w438-0001').expect(201);
      expect(r.headers['x-request-id']).toBe('req-w438-0001');
      const bad = await create('org_1', 1000).set('x-request-id', 'a'.repeat(65)).expect(201);
      expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/); // an oversized id is replaced by a fresh one, never echoed or truncated
      const spaced = await create('org_1', 1000).set('x-request-id', 'has space').expect(201);
      expect(spaced.headers['x-request-id']).not.toContain(' ');
    });
  });
});
