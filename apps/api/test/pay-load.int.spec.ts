import { writeFileSync } from 'node:fs';
import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, API, baseDoc, signed } from './pay-orchestration-fixtures';

/**
 * Kiorly Pay synthetic load test (mandate section 29), WS2. In-process: the API, the routing engine, the control plane and Postgres on this machine, the synthetic provider in memory.
 * It measures the platform's own path (create + route + attempt + session; verified webhook + capture + ledger), never a provider. The full run is opt-in (PAY_LOAD=1) because it takes
 * minutes; without it only the metrics check runs and the load phases are reported as skipped. Results are written to PAY_LOAD_OUT (JSON) when set.
 */
const PHASES = [
  { name: 'baseline', concurrency: 5, payments: 100 },
  { name: 'growth', concurrency: 25, payments: 400 },
  { name: 'stress', concurrency: 100, payments: 800 },
];
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0; };

describe('Kiorly Pay synthetic load and metrics', () => {
  let c: TestCtx;
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50'; c = await createCtx(); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });

  it('metrics are aggregates only, in Prometheus format, and report a balanced ledger', async () => {
    await activate(c, baseDoc());
    const ops = await c.as('ops_m', { roles: ['ops_admin'] });
    const r = await c.http().get('/api/v1/admin/payments/metrics.prom').set(ops).expect(200);
    expect(r.text).toContain('# TYPE kiorly_pay_unknown_attempts gauge');
    expect(r.text).not.toMatch(/sub_|phone|@|diagnos/i);
    const j = await c.http().get('/api/v1/admin/payments/metrics').set(ops).expect(200);
    expect(Object.values(j.body.ledgerImbalanceMinor).every((v) => v === 0)).toBe(true);
  });

  (process.env.PAY_LOAD === '1' ? it : it.skip)('baseline, growth and stress: latency, throughput, no duplicate attempt, balanced ledger', async () => {
    await activate(c, (() => { const d = baseDoc(); d.routing.rules = [{ id: 'load_route', match: {}, order: ['acct_synth_eg'] }]; return d; })());
    const results: Array<Record<string, unknown>> = [];
    for (const ph of PHASES) {
      const createMs: number[] = []; const hookMs: number[] = []; let errors = 0; let next = 0;
      const t0 = Date.now();
      const worker = async () => {
        while (next < ph.payments) {
          const n = next++;
          const a = Date.now();
          const r = await signed(c, 'kiorly-clinic', 'POST', `${API}/payment-intents`, { merchantRef: { orgId: 'org_1' }, subject: { type: 'appointment', id: `${ph.name}_${n}` }, amount: { amountMinor: 10_000 + n, currency: 'EGP' }, method: 'card' }, `load-${ph.name}-${n}`);
          createMs.push(Date.now() - a);
          if (r.status !== 201) { errors++; continue; }
          const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: r.body.id } });
          const ev = JSON.stringify({ eventId: `cap_${p.id}`, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
          const b = Date.now();
          const w = await c.http().post('/api/v1/pay/webhooks/synth').set('content-type', 'application/json').set('x-synthetic-signature', SyntheticPspAdapter.sign(ev)).send(ev);
          hookMs.push(Date.now() - b);
          if (w.status !== 200) errors++;
        }
      };
      await Promise.all(Array.from({ length: ph.concurrency }, worker));
      const wall = Date.now() - t0;
      for (let i = 0; i < 20; i++) await c.get(OutboxService).processBatch(500);
      const captured = await c.prisma.paymentIntent.count({ where: { status: 'CAPTURED', productRef: { startsWith: `appointment:${ph.name}_` } } });
      const dupAttempts = await c.prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM (SELECT "paymentId" FROM "PaymentAttempt" GROUP BY "paymentId" HAVING COUNT(*) > 1) x`);
      const g = await c.prisma.ledgerEntry.groupBy({ by: ['currency'], _sum: { debitMinor: true, creditMinor: true } });
      const row = { phase: ph.name, concurrency: ph.concurrency, payments: ph.payments, wallMs: wall, paymentsPerSec: Math.round((ph.payments / wall) * 1000 * 10) / 10, errors, captured,
        createP50: pct(createMs, 50), createP95: pct(createMs, 95), createP99: pct(createMs, 99), webhookP50: pct(hookMs, 50), webhookP95: pct(hookMs, 95), webhookP99: pct(hookMs, 99),
        duplicateAttempts: dupAttempts[0].n, ledgerBalanced: g.every((x) => x._sum.debitMinor === x._sum.creditMinor) };
      results.push(row);
      // eslint-disable-next-line no-console
      console.log(`PAY_LOAD ${JSON.stringify(row)}`);
      expect(errors).toBe(0); expect(captured).toBe(ph.payments); expect(row.duplicateAttempts).toBe(0); expect(row.ledgerBalanced).toBe(true);
    }
    if (process.env.PAY_LOAD_OUT) writeFileSync(process.env.PAY_LOAD_OUT, JSON.stringify({ at: new Date().toISOString(), node: process.version, results }, null, 2));
  }, 1_800_000);
});
