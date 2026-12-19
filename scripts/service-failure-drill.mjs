#!/usr/bin/env node
// Failure drill of the separated services (Docs/SERVICE_SEPARATION_RUNTIME.md section 5; failure matrix rows "MARKETPLACE service down" and "PROVIDER services down").
// Stops one service, asserts the other keeps its core journeys, restarts, asserts recovery. Synthetic data only, TEST environments only.
//
//   local (builds nothing: needs `npm run build -w apps/api`, a PRIVATE migrated Postgres, never a shared or real database):
//     node scripts/service-failure-drill.mjs --database-url postgresql://user:pass@127.0.0.1:5433/<private_db>?schema=public [--report out.json]
//   remote (kx-test; you give the commands that stop and start a service, e.g. an SSM or docker compose command; the script runs them verbatim):
//     node scripts/service-failure-drill.mjs --mode remote --marketplace-url https://... --provider-url https://... \
//        --stop-marketplace "<cmd>" --start-marketplace "<cmd>" --stop-provider "<cmd>" --start-provider "<cmd>" [--port-secret <secret>]
//   NOT run against production or any Huawei host: the script refuses non-TEST hosts unless --i-know-this-is-test is passed.
import { spawn, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import http from 'node:http';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const mode = arg('mode', 'local');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const get = async (url, init = {}) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(8000), ...init }); let b; try { b = await r.json(); } catch { b = undefined; } return { status: r.status, body: b }; } catch (e) { return { status: 0, body: undefined, error: String(e.cause?.code ?? e.message) }; } };
const until = async (fn, ms = 60000, every = 1000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(every); } return false; };

let MP, PV, ctl;
if (mode === 'local') {
  const db = arg('database-url', process.env.DRILL_DATABASE_URL);
  if (!db) { console.error('--database-url (a private, migrated, synthetic-data database) is required in local mode'); process.exit(2); }
  const secret = randomBytes(24).toString('hex');
  const ports = { mp: Number(arg('marketplace-port', 4111)), pv: Number(arg('provider-port', 4122)) };
  MP = `http://127.0.0.1:${ports.mp}`; PV = `http://127.0.0.1:${ports.pv}`;
  const base = { ...process.env, DATABASE_URL: db, JOBS_ENABLED: 'false', SEPARATION_PORT_SECRET: secret, SEPARATION_PORT_CALLER: 'marketplace', SEPARATION_PEER_PROVIDER_URL: PV, SEPARATION_PEER_MARKETPLACE_URL: MP, SEPARATION_PEER_SHARED_URL: PV,
    SEPARATION_PORT_PROVIDER_DIRECTORY_REMOTE: 'true', SEPARATION_PORT_PROVIDER_DIRECTORY_SERVE: 'true', SEPARATION_PORT_BOOKING_SERVE: 'true', SEPARATION_PORT_BOOKING_REMOTE: 'false' };
  const procs = {};
  const start = (name) => new Promise((resolve) => {
    const [entry, port] = name === 'marketplace' ? ['main-marketplace.js', ports.mp] : ['main-provider.js', ports.pv];
    const p = spawn(process.execPath, [join(ROOT, 'apps/api/dist', entry)], { env: { ...base, PORT: String(port), KIORLY_SERVICE_ROLE: name }, stdio: 'ignore', cwd: join(ROOT, 'apps/api') });
    procs[name] = p; resolve();
  });
  const stop = (name) => new Promise((resolve) => { const p = procs[name]; if (!p || p.exitCode !== null) return resolve(); p.once('exit', () => resolve()); p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 8000); });
  ctl = { start, stop, secret, cleanup: async () => { await stop('marketplace'); await stop('provider'); } };
} else {
  MP = arg('marketplace-url'); PV = arg('provider-url');
  if (!MP || !PV) { console.error('remote mode needs --marketplace-url and --provider-url'); process.exit(2); }
  for (const u of [MP, PV]) { const h = new URL(u).hostname; if (!flag('i-know-this-is-test') && !/(^localhost$|^127\.|\.test\.|^test\.|kx-test|\.internal$)/.test(h)) { console.error(`refusing ${h}: not recognisably a TEST host (pass --i-know-this-is-test only for a TEST host)`); process.exit(2); } }
  const run = (c) => execSync(c, { stdio: 'inherit', shell: '/bin/sh' });
  ctl = { start: async (n) => run(arg(`start-${n}`)), stop: async (n) => run(arg(`stop-${n}`)), secret: arg('port-secret'), cleanup: async () => {} };
}

const ready = async (u) => (await get(`${u}/api/v1/health/ready`)).status === 200;
const search = (q) => get(`${MP}/api/v1/discovery/providers?q=${encodeURIComponent(q)}&pageSize=5`);
// provider-side journeys that need no login and no real data: directory search, specialties, widget host config, and the booking core answering through its signed port
const providerJourneys = async (label) => {
  check(`${label}: provider ready`, await ready(PV));
  const s = await get(`${PV}/api/v1/search/providers?q=drill`); check(`${label}: provider directory search`, s.status === 200, `status ${s.status}`);
  const sp = await get(`${PV}/api/v1/specialties`); check(`${label}: provider specialties`, sp.status === 200, `status ${sp.status}`);
  const w = await get(`${PV}/api/v1/widget/v1/config`); check(`${label}: widget config route answers (not 5xx)`, w.status > 0 && w.status < 500, `status ${w.status}`);
  if (ctl.secret) {
    const { signKiorlyRequest } = await import(join(ROOT, 'node_modules/@kiorly/contracts/dist/index.js'));
    const path = '/api/v1/internal/ports/booking/statusByReference', body = JSON.stringify({ reference: 'kx_bk_drill_none' });
    const sig = signKiorlyRequest({ clientKey: 'svc:drill', clientSecret: ctl.secret, method: 'POST', path, body });
    const h = { ...sig.headers }; delete h['X-Kiorly-Client-Secret'];
    const r = await get(`${PV}${path}`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body });
    check(`${label}: booking core answers over its signed port (CLINIC_LINK and marketplace bookings share it)`, r.status === 200, `status ${r.status}`);
  }
};

const t0 = Date.now();
try {
  if (mode === 'local') { await ctl.start('provider'); await ctl.start('marketplace'); }
  check('baseline: both services ready', await until(async () => (await ready(MP)) && (await ready(PV)), 120000));
  const seen = await search('dentist'); check('baseline: marketplace search is live through the provider port', seen.status === 200 && seen.body?.source === 'live' && seen.body?.degraded === false, JSON.stringify({ s: seen.status, src: seen.body?.source }));
  await providerJourneys('baseline');

  console.log('\n--- DRILL 1: MARKETPLACE service stopped');
  await ctl.stop('marketplace');
  check('marketplace is really down', (await get(`${MP}/api/v1/health/live`)).status === 0);
  await providerJourneys('marketplace down');
  await ctl.start('marketplace');
  check('marketplace recovers (ready)', await until(() => ready(MP), 120000));
  check('marketplace search is live again after recovery', (await search('dentist')).body?.source === 'live');

  console.log('\n--- DRILL 2: PROVIDER service stopped');
  await ctl.stop('provider');
  check('provider is really down', (await get(`${PV}/api/v1/health/live`)).status === 0);
  check('marketplace stays ready (readiness does not depend on the provider)', await ready(MP));
  const stale = await search('dentist');
  check('marketplace search survives with the last-known-good answer, marked degraded and stale', stale.status === 200 && stale.body?.degraded === true && stale.body?.source === 'cache' && !!stale.body?.cachedAt, JSON.stringify({ s: stale.status, src: stale.body?.source, why: stale.body?.reason }));
  const unseen = await search(`never-seen-${Date.now()}`);
  check('an unseen query answers empty and marked degraded, not an error', unseen.status === 200 && unseen.body?.degraded === true && unseen.body?.source === 'none');
  const own = await get(`${MP}/api/v1/health/service`); check('marketplace reports its role', own.body?.service === 'marketplace');
  await ctl.start('provider');
  check('provider recovers (ready)', await until(() => ready(PV), 120000));
  check('marketplace search is live again once the breaker re-probes', await until(async () => (await search('dentist')).body?.source === 'live', 60000, 2000));
} catch (e) { check('drill ran to completion', false, String(e?.message ?? e)); }
finally { await ctl.cleanup(); }

const failed = results.filter((r) => !r.ok);
const report = { drill: 'service-failure-drill', mode, at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), passed: results.length - failed.length, failed: failed.length, results };
if (arg('report')) writeFileSync(arg('report'), JSON.stringify(report, null, 2) + '\n');
console.log(`\n${report.passed} passed, ${report.failed} failed in ${report.seconds}s`);
process.exit(failed.length ? 1 : 0);
