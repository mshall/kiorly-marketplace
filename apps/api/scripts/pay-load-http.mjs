#!/usr/bin/env node
/**
 * Kiorly Pay HTTP load test (WS2): a separate load generator against a DEPLOYED API (kx-test) or a local one. Synthetic provider only.
 *
 * Each payment: signed product-API create (Idempotency-Key) -> signed synthetic `payment.captured` webhook -> later verification by GET.
 * Every 10th payment also replays the create with the same key and body (must return the same payment), reuses the key with another amount
 * (must be refused 409 IDEMPOTENCY_KEY_REUSED), and replays the webhook (must not capture twice).
 *
 * Safety (fail closed, enforced in code, not only in the run plan):
 *  - hosts: localhost, 127.0.0.1, test.kiorly.com and *.test.kiorly.com (plus the temporary legacy alias test.kiorex.com) only; anything else is refused (never production or the pilot);
 *  - tenant: PAY_LOAD_ORG must start with `loadtest-` (a tagged test organisation, never a real clinic); every subject is `loadtest:<runId>:<n>`;
 *  - ceilings: concurrency <= 10, payments per phase <= 200, total <= 400, rate <= 20 creates/s, wall time <= 180 s; abort when the error rate
 *    passes 5 % after 20 payments;
 *  - preflight is read-only: if orchestration is off (404 FEATURE_DISABLED), the org has no merchant, or the route is not the synthetic
 *    provider, the script stops before any write and says what is missing. It never changes a flag or the control plane;
 *  - secrets come from the environment and are never printed or written.
 *
 * Env: PAY_LOAD_BASE_URL (API origin, e.g. https://api.test.kiorly.com), PAY_LOAD_WEBHOOK_BASE_URL (default: base), PAY_LOAD_PRODUCT (default kiorly-clinic),
 *      PAY_LOAD_PRODUCT_KEY_ID, PAY_LOAD_PRODUCT_SECRET, PAY_LOAD_SYNTHETIC_SECRET, PAY_LOAD_ORG, PAY_LOAD_ACCOUNT (synthetic provider account id,
 *      default acct_synth_eg), PAY_LOAD_PHASES (e.g. "smoke:1:10,baseline:5:100,peak:10:200"), PAY_LOAD_OUT (JSON results file), PAY_LOAD_DRY=1 (preflight only).
 * Usage: node apps/api/scripts/pay-load-http.mjs
 */
import { createHmac, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { signControlPlaneRequest } from '@kiorly/contracts';

const LIMITS = { concurrency: 10, perPhase: 200, total: 400, ratePerSec: 20, wallMs: 180_000, abortErrorRate: 0.05, abortAfter: 20 };
const API = '/api/v1/kiorly-pay/v1';
const HOOK = '/api/v1/pay/webhooks/synth';

const env = (k, d) => { const v = process.env[k]; if (v === undefined || v === '') { if (d === undefined) fail(`${k} is required`); return d; } return v; };
function fail(msg, code = 2) { console.error(`PAY_LOAD STOP: ${msg}`); process.exit(code); }

export /** Test environment domains only: the canonical Kiorly one and the temporary legacy alias (never a pilot or production host). */
const TEST_HOSTS = ['test.kiorly.com', 'test.kiorex.com'];
function allowedHost(url) {
  let u; try { u = new URL(url); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return true;
  return u.protocol === 'https:' && TEST_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}
export function parsePhases(s) {
  const phases = s.split(',').map((p) => { const [name, c, n] = p.split(':'); return { name, concurrency: Number(c), payments: Number(n) }; });
  for (const p of phases) {
    if (!/^[a-z0-9_-]{1,20}$/.test(p.name ?? '') || !Number.isInteger(p.concurrency) || !Number.isInteger(p.payments) || p.concurrency < 1 || p.payments < 1) fail(`bad phase "${p.name}"`);
    if (p.concurrency > LIMITS.concurrency) fail(`phase ${p.name}: concurrency ${p.concurrency} is above the ceiling ${LIMITS.concurrency}`);
    if (p.payments > LIMITS.perPhase) fail(`phase ${p.name}: ${p.payments} payments is above the ceiling ${LIMITS.perPhase}`);
  }
  if (phases.reduce((a, p) => a + p.payments, 0) > LIMITS.total) fail(`more than ${LIMITS.total} payments in total`);
  return phases;
}
export const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null; };

async function main() {
  const base = env('PAY_LOAD_BASE_URL').replace(/\/$/, '');
  const hookBase = env('PAY_LOAD_WEBHOOK_BASE_URL', base).replace(/\/$/, '');
  for (const u of [base, hookBase]) if (!allowedHost(u)) fail(`host of ${u} is not allowed (localhost or https://*.test.kiorly.com only; https://*.test.kiorex.com is a temporary legacy alias)`);
  const product = env('PAY_LOAD_PRODUCT', 'kiorly-clinic');
  const keyId = env('PAY_LOAD_PRODUCT_KEY_ID'); const secret = env('PAY_LOAD_PRODUCT_SECRET'); const synthSecret = env('PAY_LOAD_SYNTHETIC_SECRET');
  const org = env('PAY_LOAD_ORG'); if (!/^loadtest-[a-z0-9-]{1,60}$/.test(org)) fail('PAY_LOAD_ORG must look like loadtest-<tag> (a tagged test organisation, never a real clinic)');
  const account = env('PAY_LOAD_ACCOUNT', 'acct_synth_eg'); if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(account)) fail('bad PAY_LOAD_ACCOUNT');
  const phases = parsePhases(env('PAY_LOAD_PHASES', 'smoke:1:10,baseline:5:100,peak:10:200'));
  const runId = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${randomBytes(3).toString('hex')}`;

  const call = async (method, path, body, idem) => {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    const { headers } = signControlPlaneRequest({ productKey: keyId, productSecret: secret, method, path: path.split('?')[0], body: raw });
    const h = { ...headers, ...(raw ? { 'content-type': 'application/json' } : {}), ...(idem ? { 'idempotency-key': idem } : {}) };
    const t = performance.now();
    const r = await fetch(`${base}${path}`, { method, headers: h, body: raw });
    const ms = performance.now() - t; let json = null; try { json = await r.json(); } catch { /* empty */ }
    return { status: r.status, body: json, ms };
  };
  const hook = async (type, p) => {
    const ev = JSON.stringify({ eventId: `${type === 'payment.captured' ? 'cap' : 'evt'}_${p.id}`, type, pspRef: `syn_${account}_${p.id}`, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString() });
    const t = performance.now();
    const r = await fetch(`${hookBase}${HOOK}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-synthetic-signature': createHmac('sha256', synthSecret).update(ev).digest('hex') }, body: ev });
    await r.text().catch(() => '');
    return { status: r.status, ms: performance.now() - t };
  };

  // ── preflight (read-only) ──
  const pre = await call('GET', `${API}/methods?orgId=${encodeURIComponent(org)}&country=EG&currency=EGP&amountMinor=10000`);
  if (pre.status === 404 && pre.body?.code === 'FEATURE_DISABLED') fail('Kiorly Pay orchestration is OFF on this environment (KX_PAY_ORCHESTRATION). Ask the coordinator; this script never changes a flag.');
  if (pre.status === 401) fail(`product key refused (${pre.body?.code ?? 401})`);
  if (pre.status !== 200) fail(`preflight GET methods answered ${pre.status} ${pre.body?.code ?? ''}`);
  if (!pre.body?.merchant) fail(`no merchant is selected for ${org} (${pre.body?.choiceRequired ? 'a choice is required' : 'none configured'}); the in-force control plane needs a SIMULATED synthetic merchant for this org (maker-checker change, ask the coordinator)`);
  if (!pre.body.methods?.length) fail(`no method is available for ${org}`);
  console.log(`PAY_LOAD preflight ok: run ${runId}, org ${org}, merchant ${pre.body.merchant.merchantId} (${pre.body.merchant.selectedBy}), methods ${pre.body.methods.map((m) => m.family ?? m.method ?? m).join(',')}`);
  if (process.env.PAY_LOAD_DRY === '1') return;

  // ── load ──
  const started = Date.now(); const created = []; const results = []; let aborted = null;
  let tokens = LIMITS.ratePerSec; let last = Date.now();
  const gate = async () => { for (;;) { const now = Date.now(); tokens = Math.min(LIMITS.ratePerSec, tokens + ((now - last) / 1000) * LIMITS.ratePerSec); last = now; if (tokens >= 1) { tokens -= 1; return; } await new Promise((r) => setTimeout(r, 25)); } };
  for (const ph of phases) {
    if (aborted) break;
    const m = { createMs: [], hookMs: [], e2eMs: [], errors: 0, done: 0, idem: { replays: 0, sameId: 0, mismatchRefused: 0, mismatchAccepted: 0 }, hookReplays: { sent: 0, ok: 0 }, errorCodes: {} };
    let next = 0; const t0 = Date.now();
    const err = (code) => { m.errors++; m.errorCodes[code] = (m.errorCodes[code] ?? 0) + 1; };
    const worker = async () => {
      while (next < ph.payments && !aborted) {
        if (Date.now() - started > LIMITS.wallMs) { aborted = `wall time above ${LIMITS.wallMs / 1000} s`; break; }
        const n = next++; await gate();
        const key = `loadtest-${runId}-${ph.name}-${n}`;
        const body = { merchantRef: { orgId: org }, subject: { type: 'loadtest', id: `${runId}_${ph.name}_${n}` }, amount: { amountMinor: 10_000 + n, currency: 'EGP' }, method: 'card' };
        const a = performance.now();
        const r = await call('POST', `${API}/payment-intents`, body, key).catch((e) => ({ status: 0, body: { code: String(e?.cause?.code ?? e?.name ?? 'FETCH') }, ms: 0 }));
        m.createMs.push(r.ms);
        if (r.status !== 201) { err(`create:${r.status}:${r.body?.code ?? ''}`); m.done++; continue; }
        const p = { id: r.body.id, amountMinor: body.amount.amountMinor };
        const w = await hook('payment.captured', p).catch(() => ({ status: 0, ms: 0 }));
        m.hookMs.push(w.ms); m.e2eMs.push(performance.now() - a);
        if (w.status !== 200) err(`webhook:${w.status}`);
        if (n % 10 === 0) {
          const again = await call('POST', `${API}/payment-intents`, body, key); m.idem.replays++; if (again.status === 201 && again.body?.id === p.id) m.idem.sameId++; else err(`idem-replay:${again.status}`);
          const other = await call('POST', `${API}/payment-intents`, { ...body, amount: { ...body.amount, amountMinor: body.amount.amountMinor + 1 } }, key);
          if (other.status === 409 && other.body?.code === 'IDEMPOTENCY_KEY_REUSED') m.idem.mismatchRefused++; else { m.idem.mismatchAccepted++; err(`idem-mismatch:${other.status}`); }
          const wr = await hook('payment.captured', p); m.hookReplays.sent++; if (wr.status === 200) m.hookReplays.ok++; else err(`webhook-replay:${wr.status}`);
        }
        created.push({ ...p, phase: ph.name }); m.done++;
        if (m.done >= LIMITS.abortAfter && m.errors / m.done > LIMITS.abortErrorRate) aborted = `error rate ${(100 * m.errors / m.done).toFixed(1)} % above ${LIMITS.abortErrorRate * 100} % in ${ph.name}`;
      }
    };
    await Promise.all(Array.from({ length: ph.concurrency }, worker));
    const wall = Date.now() - t0; const r1 = (x) => (x === null ? null : Math.round(x));
    results.push({ phase: ph.name, concurrency: ph.concurrency, planned: ph.payments, attempted: m.done, wallMs: wall, paymentsPerSec: Math.round((m.done / wall) * 10_000) / 10,
      createP50: r1(pct(m.createMs, 50)), createP95: r1(pct(m.createMs, 95)), createP99: r1(pct(m.createMs, 99)), webhookP50: r1(pct(m.hookMs, 50)), webhookP95: r1(pct(m.hookMs, 95)), webhookP99: r1(pct(m.hookMs, 99)),
      e2eP50: r1(pct(m.e2eMs, 50)), e2eP95: r1(pct(m.e2eMs, 95)), e2eP99: r1(pct(m.e2eMs, 99)), errors: m.errors, errorRate: m.done ? Math.round((m.errors / m.done) * 10_000) / 100 : 0, errorCodes: m.errorCodes, idempotency: m.idem, webhookReplays: m.hookReplays });
    console.log(`PAY_LOAD ${JSON.stringify(results.at(-1))}`);
  }

  // ── verification (not timed): every payment captured once, one provider session, no second charge ──
  const v = { checked: 0, succeeded: 0, notSucceeded: 0, doubleCharge: 0, moreThanOneSession: 0, refunded: 0 };
  let i = 0;
  const vworker = async () => {
    while (i < created.length) {
      const p = created[i++]; let g;
      for (let tries = 0; tries < 10; tries++) { g = await call('GET', `${API}/payment-intents/${p.id}?orgId=${encodeURIComponent(org)}`); if (g.body?.status === 'SUCCEEDED') break; await new Promise((r) => setTimeout(r, 500)); }
      v.checked++;
      const sessions = (g.body?.attempts ?? []).filter((a) => a.operation === 'CREATE_SESSION' || a.operation === 'TOKEN_CHARGE').length;
      if (g.body?.status === 'SUCCEEDED') v.succeeded++; else v.notSucceeded++;
      if (sessions > 1) v.moreThanOneSession++;
      if (g.body?.amount?.amountMinor !== p.amountMinor) v.doubleCharge++;
      if ((g.body?.refundedMinor ?? 0) > 0) v.refunded++;
    }
  };
  await Promise.all(Array.from({ length: 4 }, vworker));
  const out = { at: new Date().toISOString(), runId, base: new URL(base).hostname, org, product, account, node: process.version, limits: LIMITS, aborted, results, verification: v,
    tag: `org ${org}, subject type loadtest, subject ids ${runId}_*, idempotency keys loadtest-${runId}-*`, paymentIds: created.map((p) => p.id) };
  if (process.env.PAY_LOAD_OUT) writeFileSync(process.env.PAY_LOAD_OUT, JSON.stringify(out, null, 2));
  console.log(`PAY_LOAD verification ${JSON.stringify(v)}${aborted ? ` ABORTED: ${aborted}` : ''}`);
  if (aborted || v.notSucceeded || v.moreThanOneSession || v.doubleCharge) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => fail(e?.message ?? String(e), 1));
