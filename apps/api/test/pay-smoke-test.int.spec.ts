import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createCtx, TestCtx } from './harness';
import { SyntheticPspAdapter } from '@kiorly/platform/pay/orchestration/adapter-registry';
import { GrowthConfigService } from '../src/growth/growth-public';
import { activate, baseDoc } from './pay-orchestration-fixtures';

/**
 * W265: the kx-test Pay smoke (scripts/pay-smoke-test.mjs) run as a SEPARATE process over real HTTP against this API with `--execute`, so the script that will run in the TEST window is proven end to end
 * first: owner preflight, the synthetic journey (create, synthetic captured webhook, idempotent replay, key reuse refused, webhook replay, verification), the patient read paths, the evidence file.
 * Mock PSP only (SyntheticPspAdapter), synthetic organisation `loadtest-ci`, synthetic patient. The unit spec (src/pay-smoke-test.unit.spec.ts) covers the fail-closed and BLOCKED/FAIL classification.
 */
const SCRIPT = join(__dirname, '..', 'scripts', 'pay-smoke-test.mjs');
const run = (args: string[], env: Record<string, string>) => new Promise<{ code: number; out: string }>((resolve) => {
  execFile(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', ...env }, timeout: 170_000 }, (e, stdout, stderr) => resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }));
});

describe('Pay smoke script for kx-test, --execute against the real API (mock PSP)', () => {
  let c: TestCtx; let base = '';
  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; process.env.GROWTH_CONFIG_DAILY_VERSION_BUDGET = '50';
    c = await createCtx(); await c.app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(c.app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.close(); });
  beforeEach(async () => { await c.reset(); SyntheticPspAdapter.reset(); c.get(GrowthConfigService).invalidate(); });

  const loadDoc = () => { const d = baseDoc(); d.routing.rules = [{ id: 'load_route', match: {}, order: ['acct_synth_eg'] }]; d.merchants.push({ ...d.merchants[0], id: 'm_loadtest', tenantRef: 'loadtest-ci', accounts: [{ providerAccountId: 'acct_synth_eg', status: 'ACTIVE' }] }); return d; };
  const env = (dir: string, token: string) => ({ PAYSMOKE_OUT: dir, PAYSMOKE_API: base, PAYSMOKE_PATIENT_TOKEN: token, PAY_LOAD_PRODUCT_KEY_ID: 'ff_kiorly-clinic_dev', PAY_LOAD_PRODUCT_SECRET: 'ff_dev_secret_change_me', PAY_LOAD_SYNTHETIC_SECRET: SyntheticPspAdapter.secret(), PAY_LOAD_ORG: 'loadtest-ci' });
  const rowsOf = (dir: string) => { const f = readdirSync(dir).filter((x) => x.endsWith('.json')); expect(f).toHaveLength(1); const raw = readFileSync(join(dir, f[0]!), 'utf8'); return { raw, json: JSON.parse(raw) }; };

  it('with orchestration on and a synthetic merchant: preflight and the five journey rows PASS and the evidence is complete; the payments are captured once on the mock PSP', async () => {
    await activate(c, loadDoc());
    const dir = mkdtempSync(join(tmpdir(), 'ps-int-')); const token = await c.token({ sub: 'sub_w265_smoke', roles: ['patient'] });
    const r = await run(['--execute', '--window', 'w265-int'], env(dir, token));
    const { raw, json } = rowsOf(dir); const by = Object.fromEntries(json.rows.map((x: { id: string }) => [x.id, x]));
    for (const id of ['P1', 'J1', 'J2', 'J3', 'J4', 'J5', 'R0', 'R1', 'R2', 'R3', 'R4']) expect({ id, status: by[id].status, detail: by[id].detail }).toMatchObject({ id, status: 'PASS' });
    expect(json).toMatchObject({ kind: 'REAL_TEST_MOCK_PSP', window: 'w265-int' });
    expect(json.rows).toHaveLength(12);
    expect(by.R5.status).toBe('BLOCKED'); // the care hub gate (kiorly.patient_care_hub) is closed by default: reported, never bypassed
    expect({ code: r.code, verdict: json.verdict }).toEqual({ code: 3, verdict: 'INCOMPLETE' });
    expect(by.J5.detail).toContain('checked 10, succeeded 10'); // the smoke phase is 10 payments
    expect(await c.prisma.paymentIntent.count({ where: { clinicId: 'loadtest-ci', status: 'CAPTURED' } })).toBe(10);
    expect(raw).not.toContain('ff_dev_secret_change_me'); expect(raw).not.toContain(token); expect(r.out).not.toContain('ff_dev_secret_change_me'); expect(r.out).not.toContain(token);
  }, 240_000);

  it('with no merchant for the organisation the preflight is BLOCKED, the journey is NOT_RUN and no payment was written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-int-')); const token = await c.token({ sub: 'sub_w265_smoke', roles: ['patient'] });
    const r = await run(['--execute', '--window', 'w265-int'], env(dir, token));
    const { json } = rowsOf(dir); const by = Object.fromEntries(json.rows.map((x: { id: string }) => [x.id, x]));
    expect(r.code).not.toBe(0); expect(by.P1.status).toBe('BLOCKED'); for (const id of ['J1', 'J2', 'J3', 'J4', 'J5']) expect(by[id].status).toBe('NOT_RUN');
    expect(await c.prisma.paymentIntent.count()).toBe(0);
  }, 240_000);
});
