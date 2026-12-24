#!/usr/bin/env node
/**
 * Kiorly Pay smoke for kx-test with evidence output (W265, AH-C1 / G10). MOCK PSP ONLY (the synthetic provider of scripts/pay-load-http.mjs), synthetic organisation and payer, no real payment, no flag change.
 *
 * It composes what already exists and is proven in CI (test/pay-load-http.int.spec.ts):
 *   1. owner preflight        pay-load-http.mjs with PAY_LOAD_DRY=1: read-only GET methods (is KX_PAY_ORCHESTRATION on? does the loadtest org have a synthetic merchant?)
 *   2. owner journey          pay-load-http.mjs smoke phase (--execute only): signed create, synthetic captured webhook, idempotent replay, key reuse refused, webhook replay, verification by GET
 *   3. patient read paths     GET /me/payments/<synthetic id>, /me/refunds, /me/saved-methods, /me/passport/finance, /me/care/expenses with a synthetic patient bearer (optional): each must be answered by the
 *                             Pay owner (domain answer), never by the router ("Cannot GET" = the 22 Dec route defect) ; a closed gate is reported BLOCKED with its name, never bypassed
 * and writes an evidence file (JSON and Markdown). Every row is PASS, FAIL, BLOCKED (a named prerequisite is missing) or NOT_RUN. Nothing is hidden: exit 0 only when every row is PASS.
 *
 * Safety (fail closed, in code): hosts localhost, 127.0.0.1 and https://*.test.kiorly.com only (never production or the pilot); any network mode needs `--window <id>` = the TEST window the coordinator granted
 * (the TEST lock: this script must NOT be run before it is granted); writes only with `--execute`; the default is a dry run that makes no network call; secrets come from the environment and are never printed or written.
 *
 * Usage:  node apps/api/scripts/pay-smoke-test.mjs                                       # dry run: validates the configuration, prints the plan, writes an UNVERIFIED evidence file
 *         node apps/api/scripts/pay-smoke-test.mjs --window <id> --probe                 # read-only: stages 1 and 3
 *         node apps/api/scripts/pay-smoke-test.mjs --window <id> --execute              # stages 1, 2 and 3 (writes synthetic payments for the loadtest- org on the mock PSP)
 * Env:    PAYSMOKE_API (origin, e.g. https://api.test.kiorly.com), PAYSMOKE_OUT (directory, default ./pay-smoke-evidence), PAYSMOKE_PATIENT_TOKEN (synthetic patient bearer, optional),
 *         and for stages 1 and 2 the PAY_LOAD_* variables of pay-load-http.mjs (PRODUCT_KEY_ID, PRODUCT_SECRET, SYNTHETIC_SECRET, ORG, ACCOUNT, PRODUCT).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOAD_SCRIPT = fileURLToPath(new URL('./pay-load-http.mjs', import.meta.url));
const TEST_HOSTS = ['test.kiorly.com'];
export const allowedHost = (url) => {
  let u; try { u = new URL(url); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return u.protocol === 'http:' || u.protocol === 'https:';
  return u.protocol === 'https:' && TEST_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
};

/** What a response means for a Pay-owner route. Router 404 = route missing (defect class of 22 Dec), a closed gate = BLOCKED with its name, anything else must match the expectation. */
export function classify(resp, expect) {
  const { status, body } = resp;
  const text = typeof body === 'object' && body ? JSON.stringify(body) : '';
  if (status === 404 && /^Cannot (GET|POST|PUT|PATCH|DELETE) /.test(String(body?.message ?? ''))) return { status: 'FAIL', detail: 'the router answered "Cannot ..." : the route is not registered on the service that received it (the 22 Dec pay-route defect class)' };
  if ((status === 403 || status === 404) && (body?.code === 'FEATURE_DISABLED' || /FEATURE_DISABLED/.test(text))) return { status: 'BLOCKED', detail: `gate closed: ${[body?.message, body?.flag ?? body?.feature ?? body?.key, body?.reason].filter((x) => typeof x === 'string').join(' / ').slice(0, 200) || 'FEATURE_DISABLED'}; a human opens gates, this script never does` };
  if (status === expect.status && (expect.code === undefined || body?.code === expect.code) && (expect.key === undefined || (body && typeof body === 'object' && expect.key in body))) return { status: 'PASS', detail: `HTTP ${status}${body?.code ? ` ${body.code}` : ''}` };
  return { status: 'FAIL', detail: `expected HTTP ${expect.status}${expect.code ? ` ${expect.code}` : ''}${expect.key ? ` with "${expect.key}"` : ''}, got HTTP ${status}${body?.code ? ` ${body.code}` : ''}` };
}

/** Map a pay-load-http STOP message to a row: a missing prerequisite is BLOCKED (with who can fix it), a bad configuration or refusal is FAIL. */
export function classifyLoadStop(stderr) {
  const m = /PAY_LOAD STOP: (.*)/.exec(stderr)?.[1] ?? stderr.trim().slice(0, 200);
  if (/orchestration is OFF/i.test(m)) return { status: 'BLOCKED', detail: 'KX_PAY_ORCHESTRATION is off on this environment (flag decision is the founder\'s; no agent changes it)' };
  if (/no merchant is selected|no method is available/i.test(m)) return { status: 'BLOCKED', detail: 'the loadtest- organisation has no SIMULATED synthetic merchant in the in-force control plane (maker-checker change; needs the coordinator)' };
  if (/product key refused/i.test(m)) return { status: 'BLOCKED', detail: 'the product key was refused (credentials are handed over by the window owner)' };
  if (/is required/i.test(m)) return { status: 'BLOCKED', detail: m };
  return { status: 'FAIL', detail: m.slice(0, 240) };
}

/** Rows of the owner journey from the results file pay-load-http writes (PAY_LOAD_OUT). Pure, tested. */
export function journeyRows(out) {
  const rs = out.results ?? []; const sum = (f) => rs.reduce((a, r) => a + (f(r) ?? 0), 0);
  const attempted = sum((r) => r.attempted), planned = sum((r) => r.planned), errors = sum((r) => r.errors);
  const idem = rs.reduce((a, r) => ({ replays: a.replays + (r.idempotency?.replays ?? 0), sameId: a.sameId + (r.idempotency?.sameId ?? 0), mismatchRefused: a.mismatchRefused + (r.idempotency?.mismatchRefused ?? 0), mismatchAccepted: a.mismatchAccepted + (r.idempotency?.mismatchAccepted ?? 0) }), { replays: 0, sameId: 0, mismatchRefused: 0, mismatchAccepted: 0 });
  const hk = rs.reduce((a, r) => ({ sent: a.sent + (r.webhookReplays?.sent ?? 0), ok: a.ok + (r.webhookReplays?.ok ?? 0) }), { sent: 0, ok: 0 });
  const v = out.verification ?? {};
  const row = (id, title, ok, detail) => ({ id, title, status: ok ? 'PASS' : 'FAIL', detail });
  return [
    row('J1', 'synthetic payments created and captured by the signed synthetic webhook', !out.aborted && attempted === planned && planned > 0 && errors === 0, `attempted ${attempted}/${planned}, errors ${errors}${out.aborted ? `, ABORTED: ${out.aborted}` : ''}`),
    row('J2', 'the same idempotency key and body returns the same payment', idem.replays > 0 && idem.sameId === idem.replays, `${idem.sameId}/${idem.replays} replays returned the same id`),
    row('J3', 'the same key with another amount is refused 409 IDEMPOTENCY_KEY_REUSED', idem.replays > 0 && idem.mismatchRefused === idem.replays && idem.mismatchAccepted === 0, `${idem.mismatchRefused} refused, ${idem.mismatchAccepted} accepted`),
    row('J4', 'a replayed capture webhook is acknowledged and captures nothing twice', hk.sent > 0 && hk.ok === hk.sent, `${hk.ok}/${hk.sent} replays acknowledged`),
    row('J5', 'verification by GET: every payment SUCCEEDED once, one provider session, amount unchanged', v.checked > 0 && v.succeeded === v.checked && !v.notSucceeded && !v.moreThanOneSession && !v.doubleCharge, `checked ${v.checked}, succeeded ${v.succeeded}, notSucceeded ${v.notSucceeded}, moreThanOneSession ${v.moreThanOneSession}, doubleCharge ${v.doubleCharge}`),
  ];
}

export function renderMarkdown(ev) {
  const lines = [`# Kiorly Pay smoke evidence (${ev.kind})`, '', `- window: \`${ev.window ?? 'none (dry run)'}\``, `- api host: \`${ev.apiHost ?? 'n/a'}\``, `- started: ${ev.startedAt}, finished: ${ev.finishedAt}`, `- verdict: **${ev.verdict}** (PASS ${ev.summary.PASS}, FAIL ${ev.summary.FAIL}, BLOCKED ${ev.summary.BLOCKED}, NOT_RUN ${ev.summary.NOT_RUN})`, `- PSP: ${ev.psp}`, '', '| Row | Check | Status | Label | Detail |', '|---|---|---|---|---|'];
  for (const r of ev.rows) lines.push(`| ${r.id} | ${r.title} | **${r.status}** | ${r.label} | ${String(r.detail).replace(/\|/g, '/')} |`);
  lines.push('', ev.kind === 'DRY_RUN' ? 'Dry run: nothing was sent to any environment; every row is UNVERIFIED.' : 'MEASURED rows were observed on the named host with the synthetic PSP. A BLOCKED row is not a pass: it names the prerequisite another owner must provide.');
  return lines.join('\n') + '\n';
}

export function buildEvidence({ kind, window: win, apiHost, rows, startedAt, finishedAt }) {
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 }; for (const r of rows) summary[r.status]++;
  const verdict = summary.FAIL ? 'FAIL' : summary.BLOCKED || summary.NOT_RUN ? 'INCOMPLETE' : 'PASS';
  return { schema: 'kiorly.pay-smoke/1', kind, window: win ?? null, apiHost: apiHost ?? null, psp: 'mock (synthetic provider), synthetic organisation and patient, no real payment', startedAt, finishedAt, node: process.version, verdict, summary, rows };
}

const runLoad = (env, args = []) => new Promise((resolve) => {
  const c = spawn(process.execPath, [LOAD_SCRIPT, ...args], { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = ''; c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
  const t = setTimeout(() => c.kill('SIGKILL'), 240_000);
  c.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 1, stdout, stderr }); });
});

async function http(base, path, token) {
  const r = await fetch(`${base}${path}`, { headers: token ? { authorization: `Bearer ${token}`, accept: 'application/json' } : { accept: 'application/json' } });
  const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = undefined; }
  return { status: r.status, body };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const flag = (n) => argv.includes(n); const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const execute = flag('--execute'); const probe = flag('--probe') || execute; const win = arg('--window');
  const startedAt = new Date().toISOString(); const rows = []; const outDir = env.PAYSMOKE_OUT || './pay-smoke-evidence';
  const api = (env.PAYSMOKE_API ?? '').replace(/\/$/, '');
  const stop = (msg) => { console.error(`PAY_SMOKE STOP: ${msg}`); return 2; };
  if (probe) {
    if (!win || !/^[A-Za-z0-9_.:-]{3,80}$/.test(win)) return stop('--window <id> is required for any network mode: the coordinator grants the TEST window (the TEST lock); do not run this before it is granted');
    if (!api) return stop('PAYSMOKE_API is required (https://api.test.kiorly.com)');
  }
  if (api && !allowedHost(api)) return stop(`host of ${api} is not allowed (localhost or https://*.test.kiorly.com only; never production or the pilot)`);
  const org = env.PAY_LOAD_ORG ?? '';
  if (org && !/^loadtest-[a-z0-9-]{1,60}$/.test(org)) return stop('PAY_LOAD_ORG must look like loadtest-<tag> (a tagged test organisation, never a real clinic)');
  const loadEnv = { PAY_LOAD_BASE_URL: api, ...Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('PAY_LOAD_') && k !== 'PAY_LOAD_BASE_URL' && k !== 'PAY_LOAD_OUT' && k !== 'PAY_LOAD_DRY' && k !== 'PAY_LOAD_PHASES')) };
  const token = env.PAYSMOKE_PATIENT_TOKEN;

  const planned = [
    ['P1', 'owner preflight: orchestration on and a synthetic merchant for the loadtest- organisation (read-only)'],
    ['J1', 'synthetic payments created and captured by the signed synthetic webhook'], ['J2', 'the same idempotency key and body returns the same payment'],
    ['J3', 'the same key with another amount is refused 409 IDEMPOTENCY_KEY_REUSED'], ['J4', 'a replayed capture webhook is acknowledged and captures nothing twice'],
    ['J5', 'verification by GET: every payment SUCCEEDED once, one provider session, amount unchanged'],
    ['R0', 'negative control: /me/refunds without a token is 401 from the guard (route exists on the owner)'],
    ['R1', 'GET /me/payments/<synthetic unknown id> is a domain 404 PAYMENT_NOT_FOUND from the Pay owner'], ['R2', 'GET /me/refunds is 200 with a refunds list'],
    ['R3', 'GET /me/saved-methods is 200'], ['R4', 'GET /me/passport/finance is 200 with plans, receipts and refunds'], ['R5', 'GET /me/care/expenses is 200 (care hub gate)'],
  ];
  const notRun = (ids, why) => ids.map((id) => ({ id, title: planned.find((p) => p[0] === id)[1], status: 'NOT_RUN', label: 'UNVERIFIED', detail: why }));
  const measured = (r, title) => ({ ...r, title, label: r.status === 'PASS' || r.status === 'FAIL' ? 'MEASURED' : 'UNVERIFIED' });

  if (!probe) {
    rows.push(...notRun(planned.map((p) => p[0]), 'dry run: no network call was made'));
  } else {
    // 1. owner preflight (read-only)
    const pre = await runLoad({ ...loadEnv, PAY_LOAD_DRY: '1' });
    rows.push(measured(pre.code === 0 ? { id: 'P1', status: 'PASS', detail: (/PAY_LOAD preflight ok: (.*)/.exec(pre.stdout)?.[1] ?? 'preflight ok').replace(/merchant \S+/, 'merchant <selected>') } : { id: 'P1', ...classifyLoadStop(pre.stderr) }, planned[0][1]));
    // 2. owner journey (writes synthetic payments on the mock PSP)
    const jIds = ['J1', 'J2', 'J3', 'J4', 'J5'];
    if (!execute) rows.push(...notRun(jIds, 'read-only run (--probe): the journey needs --execute'));
    else if (rows[0].status !== 'PASS') rows.push(...notRun(jIds, 'the preflight is not PASS, so no write was attempted'));
    else {
      const dir = mkdtempSync(join(tmpdir(), 'pay-smoke-')); const outFile = join(dir, 'load.json');
      const run = await runLoad({ ...loadEnv, PAY_LOAD_PHASES: 'smoke:1:10', PAY_LOAD_OUT: outFile });
      let data = null; try { data = JSON.parse(readFileSync(outFile, 'utf8')); } catch { /* no results file */ }
      if (!data) rows.push(...jIds.map((id) => ({ id, title: planned.find((p) => p[0] === id)[1], status: 'FAIL', label: 'MEASURED', detail: `no results file (exit ${run.code}): ${classifyLoadStop(run.stderr).detail}` })));
      else rows.push(...journeyRows(data).map((r) => ({ ...r, title: planned.find((p) => p[0] === r.id)[1], label: 'MEASURED' })));
    }
    // 3. patient read paths (read-only)
    const anon = await http(api, '/api/v1/me/refunds');
    rows.push(measured({ id: 'R0', ...classify(anon, { status: 401 }) }, planned[6][1]));
    if (!token) rows.push(...notRun(['R1', 'R2', 'R3', 'R4', 'R5'], 'PAYSMOKE_PATIENT_TOKEN (synthetic patient bearer) was not provided'));
    else {
      const probes = [['R1', '/api/v1/me/payments/pay_w265_synthetic_unknown', { status: 404, code: 'PAYMENT_NOT_FOUND' }], ['R2', '/api/v1/me/refunds', { status: 200, key: 'refunds' }], ['R3', '/api/v1/me/saved-methods', { status: 200 }], ['R4', '/api/v1/me/passport/finance', { status: 200, key: 'plans' }], ['R5', '/api/v1/me/care/expenses', { status: 200 }]];
      for (const [id, p, expect] of probes) rows.push(measured({ id, ...classify(await http(api, p, token), expect) }, planned.find((x) => x[0] === id)[1]));
    }
  }
  const ev = buildEvidence({ kind: probe ? (execute ? 'REAL_TEST_MOCK_PSP' : 'REAL_TEST_READ_ONLY') : 'DRY_RUN', window: win, apiHost: api ? new URL(api).host : null, rows, startedAt, finishedAt: new Date().toISOString() });
  mkdirSync(outDir, { recursive: true });
  const stamp = ev.finishedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  writeFileSync(join(outDir, `pay-smoke-${stamp}.json`), JSON.stringify(ev, null, 2) + '\n'); writeFileSync(join(outDir, `pay-smoke-${stamp}.md`), renderMarkdown(ev));
  console.log(renderMarkdown(ev)); console.log(`PAY_SMOKE evidence written to ${outDir}/pay-smoke-${stamp}.{json,md}`);
  return ev.verdict === 'PASS' ? 0 : ev.verdict === 'FAIL' ? 1 : 3;
}

if (import.meta.url === `file://${process.argv[1]}`) main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(`PAY_SMOKE ERROR: ${e?.message ?? e}`); process.exitCode = 1; });
