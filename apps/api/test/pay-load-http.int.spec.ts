import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createCtx, TestCtx } from './harness';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, baseDoc } from './pay-orchestration-fixtures';

/**
 * The kx-test load script (scripts/pay-load-http.mjs) run as a SEPARATE process over real HTTP against this API, at a tiny size, so the script that will
 * run on kx-test is proven here first: preflight, signed creates, idempotency replays, webhook replays, verification, results file. It also checks the
 * fail-closed guards (host allow-list, loadtest- org, ceilings, flag off) without any write.
 */
const SCRIPT = join(__dirname, '..', 'scripts', 'pay-load-http.mjs');
const run = (env: Record<string, string>) => new Promise<{ code: number; out: string }>((resolve) => {
  execFile(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH ?? '', ...env }, timeout: 120_000 }, (e, stdout, stderr) => resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }));
});

describe('Kiorly Pay HTTP load script (separate process)', () => {
  let c: TestCtx; let base = '';
  const common = () => ({ PAY_LOAD_BASE_URL: base, PAY_LOAD_PRODUCT_KEY_ID: 'ff_kiorly-clinic_dev', PAY_LOAD_PRODUCT_SECRET: 'ff_dev_secret_change_me', PAY_LOAD_SYNTHETIC_SECRET: SyntheticPspAdapter.secret(), PAY_LOAD_ORG: 'loadtest-ci' });
  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    c = await createCtx(); await c.app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(c.app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });

  const loadDoc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'load_route', match: {}, order: ['acct_synth_eg'] }]; d.merchants.push({ ...d.merchants[0], id: 'm_loadtest', tenantRef: 'loadtest-ci', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] }); return d; };

  it('runs end to end: every payment captured once, idempotent replays return the same payment, key reuse is refused, no double charge, results written', async () => {
    await activate(c, loadDoc());
    const out = join(mkdtempSync(join(tmpdir(), 'payload-')), 'r.json');
    const r = await run({ ...common(), PAY_LOAD_PHASES: 'smoke:1:5,mini:4:21', PAY_LOAD_OUT: out });
    expect({ code: r.code, out: r.out.slice(-600) }).toMatchObject({ code: 0 });
    const j = JSON.parse(readFileSync(out, 'utf8'));
    expect(j.aborted).toBeNull();
    expect(j.verification).toEqual({ checked: 26, succeeded: 26, notSucceeded: 0, doubleCharge: 0, moreThanOneSession: 0, refunded: 0 });
    for (const ph of j.results) { expect(ph.errors).toBe(0); expect(ph.idempotency.sameId).toBe(ph.idempotency.replays); expect(ph.idempotency.mismatchAccepted).toBe(0); expect(ph.createP99).toEqual(expect.any(Number)); }
    expect(j.results[1].idempotency.replays).toBe(3); // n = 0, 10, 20
    expect(JSON.stringify(j)).not.toContain('ff_dev_secret_change_me');
    expect(await c.prisma.paymentIntent.count({ where: { clinicId: 'loadtest-ci', status: 'CAPTURED' } })).toBe(26);
    const dup = await c.prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM (SELECT "paymentId" FROM "PaymentAttempt" GROUP BY "paymentId" HAVING COUNT(*) > 1) x`);
    expect(dup[0].n).toBe(0);
  }, 180_000);

  it('fails closed before any write: production host, a real-looking org, a ceiling, orchestration off, no merchant', async () => {
    for (const [env, want] of [
      [{ PAY_LOAD_BASE_URL: 'https://api.kiorex.com' }, 'is not allowed'],
      [{ PAY_LOAD_BASE_URL: 'http://api.test.kiorex.com' }, 'is not allowed'],
      [{ PAY_LOAD_ORG: 'org_1' }, 'loadtest-'],
      [{ PAY_LOAD_PHASES: 'big:50:100' }, 'above the ceiling'],
      [{ PAY_LOAD_PHASES: 'a:10:200,b:10:200,c:1:1' }, 'in total'],
    ] as Array<[Record<string, string>, string]>) {
      const r = await run({ ...common(), ...env }); expect({ code: r.code, has: r.out.includes(want) }).toEqual({ code: 2, has: true });
    }
    const none = await run(common()); // no control plane in force: no merchant
    expect(none.code).toBe(2); expect(none.out).toMatch(/no merchant|PAY_LOAD STOP/);
    delete process.env.KX_PAY_ORCHESTRATION;
    try { const off = await run(common()); expect(off.code).toBe(2); expect(off.out).toContain('orchestration is OFF'); } finally { process.env.KX_PAY_ORCHESTRATION = 'true'; }
    expect(await c.prisma.paymentIntent.count()).toBe(0);
  }, 180_000);
});
