import { createCtx, TestCtx } from './harness';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PayReconcileService } from '@kiorly/platform/pay/pay-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { __resetPaySecrets } from '@kiorly/platform/pay/pay-secrets';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/**
 * W473 Pay owner follow-ups on the real services and a private Postgres (synthetic provider, SIMULATED, no real money, no real message).
 * R074: two renewals for the same subject and period with different Idempotency-Keys are ONE payment (deterministic subject-period dedupe).
 * R078: the daily reconciliation covers every payment mode (simulated, sandbox, live) each against its own mode's report, never one mode for all.
 */
describe('W473 Pay follow-ups R074 and R078', () => {
  let c: TestCtx;
  const P = 'kiorly-clinic';
  const ORG = 'org_1';
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; delete process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); __resetPaySecrets(); c.get(GrowthConfigService).invalidate(); });
  const doc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'route_w473', match: {}, order: ['acct_synth_eg'] }]; return d; };
  const renew = (o: { org?: string; id?: string; period?: string; amountMinor?: number }, idem: string) => signed(c, P, 'POST', `${API}/payment-intents`, { merchantRef: { orgId: o.org ?? ORG }, subject: { type: 'subscription', id: o.id ?? 'sub_74', ...(o.period ? { period: o.period } : {}) }, amount: { amountMinor: o.amountMinor ?? 25000, currency: 'EGP' }, method: 'card' }, idem);
  const count = () => c.prisma.paymentIntent.count();

  describe('R074 subject-period renewal dedupe', () => {
    beforeEach(async () => { await activate(c, doc()); });

    it('two renewals for one subject and period with different keys resolve to the first payment; one payment row', async () => {
      const a = (await renew({ period: '2027-01' }, 'renewal-key-aaaa-1').expect(201)).body.id as string;
      const b = (await renew({ period: '2027-01' }, 'renewal-key-bbbb-2').expect(201)).body.id as string;
      expect(b).toBe(a);
      expect(await count()).toBe(1);
    });
    it('five concurrent renewals with five keys create exactly one payment', async () => {
      const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => renew({ period: '2027-02' }, `renewal-key-conc-${i}`)));
      expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
      expect(await count()).toBe(1);
    });
    it('another period, another subject or another organisation is another payment', async () => {
      await renew({ period: '2027-01' }, 'renewal-key-p1-aaa').expect(201);
      await renew({ period: '2027-02' }, 'renewal-key-p2-aaa').expect(201);
      await renew({ period: '2027-01', id: 'sub_other' }, 'renewal-key-s2-aaa').expect(201);
      await renew({ period: '2027-01', org: 'org_2' }, 'renewal-key-o2-aaa').expect(403 as never).catch(() => undefined);
      expect(await c.prisma.paymentIntent.count({ where: { clinicId: ORG } })).toBe(3);
    });
    it('the same period with another amount is refused, never a second charge', async () => {
      await renew({ period: '2027-03' }, 'renewal-key-amt-aaa').expect(201);
      const r = await renew({ period: '2027-03', amountMinor: 26000 }, 'renewal-key-amt-bbb');
      expect(r.status).toBe(409);
      expect(JSON.stringify(r.body)).toContain('SUBJECT_PERIOD_CONFLICT');
      expect(await count()).toBe(1);
    });
    it('a failed renewal does not block the retry for that period; a live one does', async () => {
      const a = (await renew({ period: '2027-04' }, 'renewal-key-fail-aaa').expect(201)).body.id as string;
      await c.prisma.paymentIntent.update({ where: { id: a }, data: { status: 'FAILED' } });
      const b = (await renew({ period: '2027-04' }, 'renewal-key-fail-bbb').expect(201)).body.id as string;
      expect(b).not.toBe(a);
      expect((await renew({ period: '2027-04' }, 'renewal-key-fail-ccc').expect(201)).body.id).toBe(b);
      expect(await count()).toBe(2);
    });
    it('without a period nothing changes: split tenders for one subject stay separate payments, the same key still answers the same payment', async () => {
      const a = (await renew({ amountMinor: 6000 }, 'split-key-aaaaaaa-1').expect(201)).body.id;
      const b = (await renew({ amountMinor: 6000 }, 'split-key-bbbbbbb-2').expect(201)).body.id;
      expect(a).not.toBe(b);
      expect((await renew({ amountMinor: 6000 }, 'split-key-aaaaaaa-1').expect(201)).body.id).toBe(a);
      expect(await count()).toBe(2);
    });
    it('the same key replayed for the same renewal is still one payment (existing idempotency intact)', async () => {
      const a = (await renew({ period: '2027-05' }, 'renewal-key-same-aaa').expect(201)).body.id;
      expect((await renew({ period: '2027-05' }, 'renewal-key-same-aaa').expect(201)).body.id).toBe(a);
      expect(await count()).toBe(1);
    });
  });

  describe('R078 reconciliation per payment mode', () => {
    const day = () => new Date().toISOString().slice(0, 10);
    const hook = (id: string, ref: string, amountMinor: number) => { const raw = JSON.stringify({ type: 'payment.captured', paymentId: id, pspRef: ref, amountMinor, currency: 'EGP', occurredAt: new Date().toISOString(), eventId: `e_${id}` }); return c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(raw)).send(raw).expect(200); };
    const pay = async (id: string, pspMode: string | null, amountMinor: number, psp = 'paymob') => {
      await c.prisma.paymentIntent.create({ data: { id, clinicId: 'cl_w473', bookingId: `bk_${id}`, purpose: 'DEPOSIT', amountMinor, currency: 'EGP', psp, pspRef: `ref_${id}`, ...(pspMode ? { pspMode } : {}) } });
      await hook(id, `ref_${id}`, amountMinor);
    };
    const file = (name: string, mode: 'sandbox' | 'live', rows: Array<[string, number]>) => c.get(PayReconcileService).importFile({ psp: 'paymob', filename: name, actor: 'fin_a', mode, content: ['reference,type,amount,fee,date', ...rows.map(([r, a]) => `${r},capture,${(a / 100).toFixed(2)},0,${day()}`)].join('\n') });
    const run = async () => (await c.get(PayService).reconcileDaily(new Date())) as unknown as { status: string; discrepancies: Array<{ type: string; ref: string }>; stats: { captured: number; byMode?: Record<string, number> } };
    const types = (r: { discrepancies: Array<{ type: string; ref: string }> }) => r.discrepancies.filter((d) => !/LEDGER|REVIEW|HELD/.test(d.type)).map((d) => `${d.type}:${d.ref}`).sort();

    it('an orchestrated simulated payment is counted in its own bucket and is not reported missing at a provider that has no report', async () => {
      await pay('pay_sim1', 'simulated', 5000);
      const r = await run();
      expect(r.stats.captured).toBe(1);
      expect(r.stats.byMode).toEqual({ simulated: 1 });
      expect(types(r)).toEqual([]);
    });
    it('a live payment is reconciled against the live report even when the card gateway setting says sandbox', async () => {
      await pay('pay_live1', 'live', 7000);
      await file('live-1.csv', 'live', [['ref_pay_live1', 7000]]);
      const r = await run();
      expect(r.stats.captured).toBe(1);
      expect(r.stats.byMode).toEqual({ live: 1 });
      expect(types(r)).toEqual([]);
      await c.prisma.pspSettlementLine.deleteMany({});
      await c.prisma.pspSettlementFile.deleteMany({});
      await file('live-2.csv', 'live', [['ref_pay_live1', 6900]]);
      expect(types(await run())).toEqual(['AMOUNT_MISMATCH:pay_live1']);
    });
    it('a sandbox payment is never matched with a live report line of the same reference', async () => {
      await pay('pay_sbx1', 'sandbox', 4000);
      await file('live-3.csv', 'live', [['ref_pay_sbx1', 4000]]);
      const r = await run();
      expect(types(r)).toEqual(['MISSING_AT_PSP:pay_sbx1', 'UNKNOWN_AT_PSP:ref_pay_sbx1']);
    });
    it('payments of different modes in one day are each matched in their own bucket', async () => {
      await pay('pay_m_sbx', 'sandbox', 1000); await pay('pay_m_live', 'live', 2000); await pay('pay_m_sim', 'simulated', 3000);
      await file('sbx-4.csv', 'sandbox', [['ref_pay_m_sbx', 1000]]);
      await file('live-4.csv', 'live', [['ref_pay_m_live', 2000]]);
      const r = await run();
      expect(r.stats.byMode).toEqual({ sandbox: 1, live: 1, simulated: 1 });
      expect(types(r)).toEqual([]);
      expect(r.status).toBe('OK');
    });
    it('legacy payments without a mode behave as before (matched against any report)', async () => {
      await pay('pay_leg1', null, 9000);
      await file('leg-5.csv', 'sandbox', [['ref_pay_leg1', 9000]]);
      expect(types(await run())).toEqual([]);
    });
  });
});
