import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * W265: the kx-test Pay smoke (scripts/pay-smoke-test.mjs) proven locally before any TEST window exists. It runs as a SEPARATE process, like on TEST, against in-process stand-ins that only
 * simulate the HTTP answers (never evidence of the real Pay owner; the owner journey itself is covered by test/pay-load-http.int.spec.ts). Checks: fail-closed guards (no window, bad host, non-loadtest org),
 * the dry run makes no call, a closed gate is BLOCKED (never bypassed, never counted as a pass), the router "Cannot GET" is a FAIL (negative control), the evidence file is complete and carries no secret.
 */
const SCRIPT = join(__dirname, '..', 'scripts', 'pay-smoke-test.mjs');
const run = (args: string[], env: Record<string, string>) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
  execFile(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', ...env }, timeout: 60_000 }, (e, stdout, stderr) => resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: stdout, err: stderr }));
});
const TOKEN = ['synthetic', 'token', 'w265', 'must-never-appear-in-evidence'].join('-'); // built at runtime: the repo secret scan flags a literal
const SECRET = ['synthetic', 'secret', 'w265', 'must-never-appear'].join('-');

let server: Server; let base = ''; let hits: string[] = [];
const standIn = (mode: 'gates-closed' | 'route-missing'): Server => createServer((rq, rs) => {
  const url = rq.url ?? ''; hits.push(`${rq.method} ${url.split('?')[0]}`);
  const send = (status: number, body: unknown) => { rs.statusCode = status; rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify(body)); };
  if (url.startsWith('/api/v1/kiorly-pay/v1/methods')) return send(404, { code: 'FEATURE_DISABLED', message: 'Kiorly Pay orchestration is not enabled' });
  if (!rq.headers.authorization) return send(401, { statusCode: 401, message: 'Unauthorized' });
  if (url.startsWith('/api/v1/me/payments/')) return mode === 'gates-closed' ? send(403, { code: 'FEATURE_DISABLED', message: 'Kiorly Pay orchestration is not enabled' }) : send(404, { code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
  if (url.startsWith('/api/v1/me/refunds')) return send(200, { refunds: [] });
  if (url.startsWith('/api/v1/me/saved-methods')) return send(200, { methods: [] });
  if (url.startsWith('/api/v1/me/passport/finance')) return mode === 'route-missing' ? send(404, { statusCode: 404, message: 'Cannot GET /api/v1/me/passport/finance', error: 'Not Found' }) : send(200, { plans: [], receipts: [], refunds: [] });
  if (url.startsWith('/api/v1/me/care/expenses')) return send(403, { code: 'FEATURE_DISABLED', message: 'kiorly.patient_care_hub AWAITING_GATE' });
  return send(404, { statusCode: 404, message: `Cannot GET ${url}`, error: 'Not Found' });
});
const listen = (s: Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const close = (s: Server) => new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); });
const loadEnv = { PAY_LOAD_PRODUCT_KEY_ID: 'ff_synthetic_key', PAY_LOAD_PRODUCT_SECRET: SECRET, PAY_LOAD_SYNTHETIC_SECRET: SECRET, PAY_LOAD_ORG: 'loadtest-w265' };
const evidence = (dir: string) => { const f = readdirSync(dir).filter((x) => x.endsWith('.json')); expect(f).toHaveLength(1); return { json: JSON.parse(readFileSync(join(dir, f[0]!), 'utf8')), raw: readFileSync(join(dir, f[0]!), 'utf8'), md: readFileSync(join(dir, f[0]!.replace('.json', '.md')), 'utf8') }; };

describe('Pay smoke script for kx-test (separate process, stand-in answers)', () => {
  afterEach(async () => { if (server) await close(server); hits = []; });

  it('dry run: no network call, every row NOT_RUN and UNVERIFIED, evidence written, verdict INCOMPLETE (exit 3)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-')); server = standIn('gates-closed'); base = await listen(server);
    const r = await run([], { PAYSMOKE_OUT: dir, PAYSMOKE_API: base });
    expect(r.code).toBe(3); expect(hits).toEqual([]);
    const { json, md } = evidence(dir);
    expect(json).toMatchObject({ schema: 'kiorly.pay-smoke/1', kind: 'DRY_RUN', verdict: 'INCOMPLETE', window: null });
    expect(json.rows).toHaveLength(12); expect(json.rows.every((x: { status: string; label: string }) => x.status === 'NOT_RUN' && x.label === 'UNVERIFIED')).toBe(true);
    expect(md).toContain('Dry run: nothing was sent');
  });

  it.each([
    ['no TEST window id (the TEST lock)', ['--probe'], { PAYSMOKE_API: 'https://api.test.kiorly.com' }, /--window <id> is required/],
    ['a production host', ['--probe', '--window', 'w-1'], { PAYSMOKE_API: 'https://api.kiorly.com' }, /not allowed/],
    ['a lookalike host', ['--probe', '--window', 'w-1'], { PAYSMOKE_API: 'https://api.test.kiorly.com.evil.example' }, /not allowed/],
    ['a real clinic organisation', ['--probe', '--window', 'w-1'], { PAYSMOKE_API: 'https://api.test.kiorly.com', ...loadEnv, PAY_LOAD_ORG: 'dr-ahmed-clinic' }, /loadtest-/],
    ['a missing API origin', ['--probe', '--window', 'w-1'], {}, /PAYSMOKE_API is required/],
  ])('refuses %s before any call (exit 2)', async (_n, args, env, msg) => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-')); const r = await run(args, { PAYSMOKE_OUT: dir, ...env });
    expect(r.code).toBe(2); expect(r.err).toMatch(msg); expect(readdirSync(dir)).toEqual([]);
  });

  it('read-only run with the gates closed: BLOCKED with the gate named, never PASS and never bypassed; no secret in the evidence', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-')); server = standIn('gates-closed'); base = await listen(server);
    const r = await run(['--probe', '--window', 'w265-test-1'], { PAYSMOKE_OUT: dir, PAYSMOKE_API: base, PAYSMOKE_PATIENT_TOKEN: TOKEN, ...loadEnv });
    expect(r.code).toBe(3);
    const { json, raw } = evidence(dir); const by = Object.fromEntries(json.rows.map((x: { id: string }) => [x.id, x]));
    expect(json).toMatchObject({ kind: 'REAL_TEST_READ_ONLY', window: 'w265-test-1', verdict: 'INCOMPLETE' });
    expect(by.P1).toMatchObject({ status: 'BLOCKED' }); expect(by.P1.detail).toContain('KX_PAY_ORCHESTRATION');
    for (const id of ['J1', 'J2', 'J3', 'J4', 'J5']) expect(by[id]).toMatchObject({ status: 'NOT_RUN' });
    expect(by.R0).toMatchObject({ status: 'PASS', label: 'MEASURED' }); expect(by.R1.status).toBe('BLOCKED'); expect(by.R2.status).toBe('PASS'); expect(by.R3.status).toBe('PASS'); expect(by.R4.status).toBe('PASS');
    expect(by.R5.status).toBe('BLOCKED'); expect(by.R5.detail).toContain('patient_care_hub');
    expect(raw).not.toContain(TOKEN); expect(raw).not.toContain(SECRET); expect(r.out).not.toContain(TOKEN); expect(r.out).not.toContain(SECRET);
    expect(hits.every((h) => h.startsWith('GET '))).toBe(true); // read-only: no write method was sent
  });

  it('a route the router does not know is a FAIL, not BLOCKED (negative control for the 22 Dec defect class); exit 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-')); server = standIn('route-missing'); base = await listen(server);
    const r = await run(['--probe', '--window', 'w265-test-2'], { PAYSMOKE_OUT: dir, PAYSMOKE_API: base, PAYSMOKE_PATIENT_TOKEN: TOKEN, ...loadEnv });
    expect(r.code).toBe(1);
    const { json } = evidence(dir); const by = Object.fromEntries(json.rows.map((x: { id: string }) => [x.id, x]));
    expect(by.R4).toMatchObject({ status: 'FAIL', label: 'MEASURED' }); expect(by.R4.detail).toContain('Cannot');
    expect(by.R1).toMatchObject({ status: 'PASS' }); // a domain 404 PAYMENT_NOT_FOUND is the Pay owner answering
    expect(json.verdict).toBe('FAIL');
  });

  it('without a patient token the patient rows are NOT_RUN with the reason, the anonymous control still runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-')); server = standIn('gates-closed'); base = await listen(server);
    await run(['--probe', '--window', 'w265-test-3'], { PAYSMOKE_OUT: dir, PAYSMOKE_API: base, ...loadEnv });
    const { json } = evidence(dir); const by = Object.fromEntries(json.rows.map((x: { id: string }) => [x.id, x]));
    expect(by.R0.status).toBe('PASS'); expect(by.R1).toMatchObject({ status: 'NOT_RUN' }); expect(by.R1.detail).toContain('PAYSMOKE_PATIENT_TOKEN');
  });
});
