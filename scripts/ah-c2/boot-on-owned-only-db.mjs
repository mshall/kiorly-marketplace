#!/usr/bin/env node
// AH-C2 Phase B, test T-A8: does the Marketplace API boot and serve its owned routes on a database that holds ONLY the Marketplace-owned tables?
// Offline-first: no network, no TEST, LIVE or AWS host. The only database is a SCRATCH local PostgreSQL container started here and removed on exit.
//
//   node scripts/ah-c2/boot-on-owned-only-db.mjs [--out <report.json>] [--static-only] [--keep-container] [--settle-ms 20000] [--port 0] [--image postgres:18]
//
// Steps (each one is recorded in the report):
//   1. owner manifest   apps/api/boundaries/table-database-map.json: owned = db MARKETPLACE or ALL (replicated kernel); non-owned = PLATFORM, PROVIDER, unmanaged EMPI tables
//   2. static reach     CODE-READ: every non-owned model that code loaded by the Marketplace service (MARKETPLACE and SHARED zone modules) names, with file hints
//   3. scratch database docker run postgres, bound to 127.0.0.1 only, unique name, random password, `--rm`, removed again in `finally` and on SIGINT/SIGTERM
//   4. owned-only schema `prisma7 migrate diff --from-empty` of the derived apps/api/prisma/split/marketplace/schema.prisma (tables, indexes, foreign keys; no triggers/CHECK supplement)
//   5. boot             `node dist/main-marketplace.js` with an ALLOW-LIST environment (the parent environment is never inherited) and a localhost DATABASE_URL
//   6. probe            a fixed list of owned health and public read routes; then a settle window so start-up jobs run their first ticks
//   7. collect          `relation "X" does not exist` (SQLSTATE 42P01), Prisma P2021 and column (42703, P2022) errors from the application log, the PostgreSQL log and HTTP bodies
// Exit codes: 0 criterion met (0 missing relations, API served), 1 criterion not met (report written), 2 refused (non-local database, bad usage), 3 prerequisites missing (report written, UNVERIFIED).
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const API_ROOT = join(REPO_ROOT, 'apps', 'api');

/**
 * Fixed route list with the UNAUTHENTICATED expectation of each route (G2). `allow` is the exact set of statuses an anonymous request may get:
 * [200] a public read that must be served from the owned tables; [401, 403] a guarded route (the guard ran first: listed, not counted as served);
 * [400] a public route that needs query parameters the probe does not send (validation ran). Any other status, and every 5xx, fails the criterion.
 */
export const ROUTE_EXPECTATIONS = {
  '/api/v1/health/live': { allow: [200], why: 'public health' },
  '/api/v1/health/ready': { allow: [200], why: 'public health' },
  '/api/v1/health/service': { allow: [200], why: 'public health' },
  '/api/v1/health/providers': { allow: [200], why: 'public health' },
  '/api/v1/markets': { allow: [200], why: 'public read of owned market data' },
  '/api/v1/bootstrap': { allow: [200], why: 'public client bootstrap' },
  '/api/v1/flags/effective': { allow: [200], why: 'public effective flags' },
  '/api/v1/control/v1/flags/snapshot': { allow: [401, 403], why: 'guarded control read' },
  '/api/v1/reference/v1/catalogues': { allow: [401, 403], why: 'guarded reference read' },
  '/api/v1/discovery/providers': { allow: [200], why: 'public discovery read' },
  '/api/v1/public/leads/config': { allow: [200], why: 'public config' },
  '/api/v1/public/early-access/area-status': { allow: [401, 403], why: 'public route behind a gate (flag or market); the gate answers first' },
  '/api/v1/public/passport/waitlist/options': { allow: [401, 403], why: 'public route behind a gate (flag or market); the gate answers first' },
  '/api/v1/public/passport/launch/gate': { allow: [400], why: 'needs context, action and audience query parameters; 400 shows validation ran' },
  '/api/v1/public/passport-v2/service-concepts': { allow: [200], why: 'public read' },
  '/api/v1/public/passport-v2/geography/units': { allow: [401, 403], why: 'public route behind a gate (flag or market); the gate answers first' },
  '/api/v1/surgical-care/discovery/hospitals': { allow: [401, 403], why: 'guarded read' },
  '/api/v1/surgical-care/discovery/surgeons': { allow: [401, 403], why: 'guarded read' },
  '/api/v1/surgical-care/procedures': { allow: [401, 403], why: 'guarded read' },
};
export const ROUTES = Object.keys(ROUTE_EXPECTATIONS);

/** Per-route verdict against the expectation: 5xx count (the "0 of N routes with 5xx" check, independent of any relation error) and every status outside its allow-list. */
export function evaluateRouteExpectations(routes) {
  const status5xx = routes.filter((r) => typeof r.status === 'number' && r.status >= 500).map((r) => r.path);
  const mismatches = routes.filter((r) => !(ROUTE_EXPECTATIONS[r.path]?.allow ?? []).includes(r.status)).map((r) => ({ path: r.path, status: r.status, allow: ROUTE_EXPECTATIONS[r.path]?.allow ?? null }));
  return { total: routes.length, status5xx, status5xxCount: status5xx.length, mismatches, mismatchCount: mismatches.length };
}

/** G3: a PostgreSQL log that could not be read (or came back empty) is UNVERIFIED, never "0 findings". */
export function readPostgresLog(read) {
  try {
    const text = String(read());
    if (text.trim() === '') return { read: false, text: '', error: 'postgres log empty' };
    return { read: true, text };
  } catch (e) { return { read: false, text: '', error: String(e?.message ?? e).slice(0, 200) }; }
}

// ------------------------------------------------------------------ guards
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Refuse anything that is not a plain local database URL. Throws; never prints the password. */
export function assertLocalDatabaseUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error('refused: DATABASE_URL is not a parseable URL'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error(`refused: DATABASE_URL protocol ${u.protocol} is not postgres`);
  if (!LOCAL_HOSTS.has(u.hostname.toLowerCase())) throw new Error(`refused: DATABASE_URL host "${u.hostname}" is not localhost (this harness only talks to a scratch container on 127.0.0.1)`);
  return u;
}

// ------------------------------------------------------------------ manifest
/** Owned and non-owned tables from the committed table-database-map.json (table name = model name: schema.prisma has no @@map). */
export function ownerManifest(map) {
  const owned = []; const nonOwned = {};
  for (const [model, v] of Object.entries(map.models ?? {})) {
    if (v.db === 'MARKETPLACE' || v.db === 'ALL') owned.push(model);
    else nonOwned[model] = v.db;
  }
  for (const t of map.unmanagedTables?.tables ?? []) if (!(t in nonOwned) && !owned.includes(t)) nonOwned[t] = map.unmanagedTables.db ?? 'PLATFORM';
  owned.sort();
  return { owned, nonOwned: Object.fromEntries(Object.entries(nonOwned).sort(([a], [b]) => a.localeCompare(b))) };
}

// ------------------------------------------------------------------ log parsing
export const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const NEST_HEADER = /^\[Nest\] \d+\s+- .*?\s(LOG|WARN|ERROR|DEBUG|VERBOSE)\s+\[([^\]]+)\]/;
const PATTERNS = [
  { kind: 'column', re: /column "(\w+)" of relation "(\w+)" does not exist/, cols: 'colRel' }, // 42703 with relation
  { kind: 'column', re: /The column `(?:(\w+)\.)?(\w+)` does not exist/, cols: 'prismaCol' }, // Prisma P2022
  { kind: 'relation', re: /relation "(?:\w+"?\."?)?(\w+)" does not exist/ }, // SQLSTATE 42P01 (PostgreSQL log, pg driver message)
  { kind: 'relation', re: /The table `(?:\w+\.)?(\w+)` does not exist/ }, // Prisma P2021
  { kind: 'column', re: /column "(?:\w+"\."|\w+\.)?(\w+)" does not exist/, cols: 'colOnly' }, // 42703
];
const FILE_HINT = /((?:[\w@.\-/]*\/)?(?:dist|src|vendor)\/[\w@.\-/]*\.(?:js|ts)):(\d+)(?::\d+)?/;

/** Repo-relative file hint from an absolute stack path (worktree or build directory prefixes are dropped). */
export function normaliseHint(p, line) {
  let s = p.replace(/\\/g, '/');
  const v = s.indexOf('/vendor/'); const d = s.lastIndexOf('/dist/'); const a = s.indexOf('/apps/api/');
  if (v >= 0) s = s.slice(v + 1); else if (a >= 0) s = s.slice(a + 1); else if (d >= 0) s = s.slice(d + 1);
  return `${s}:${line}`;
}

/**
 * Missing relations and columns found in a text (application log, PostgreSQL log or HTTP body).
 * @returns {{ kind: 'relation'|'column', name: string, relation?: string, source: string, context?: string, hints: string[], sample: string }[]}
 */
export function parseMissingObjects(text, source) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const out = [];
  let ctx;
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(NEST_HEADER);
    if (h) ctx = h[2];
    for (const pat of PATTERNS) {
      const m = lines[i].match(pat.re);
      if (!m) continue;
      let name; let relation;
      if (pat.kind === 'relation') name = m[1];
      else if (pat.cols === 'colRel') { name = m[1]; relation = m[2]; } else if (pat.cols === 'prismaCol') { name = m[2]; relation = m[1]; } else name = m[1];
      const hints = [];
      for (let j = Math.max(0, i - 14); j <= i; j++) {
        const f = lines[j].match(FILE_HINT);
        if (f && !f[1].includes('node_modules')) hints.push(normaliseHint(f[1], f[2]));
      }
      out.push({ kind: pat.kind, name, ...(relation ? { relation } : {}), source, ...(ctx ? { context: ctx } : {}), hints: [...new Set(hints)].slice(-3), sample: lines[i].trim().slice(0, 200) });
      break; // one finding per line
    }
  }
  return out;
}

/** Group findings per relation: occurrences, sources, Nest contexts (the modules that failed), runtime file hints. */
export function groupRelations(findings, nonOwned, owned) {
  const by = new Map();
  for (const f of findings.filter((x) => x.kind === 'relation')) {
    const e = by.get(f.name) ?? { relation: f.name, occurrences: 0, sources: new Set(), contexts: new Set(), runtimeFileHints: new Set(), sample: f.sample };
    e.occurrences++; e.sources.add(f.source); if (f.context) e.contexts.add(f.context); for (const h of f.hints) e.runtimeFileHints.add(h);
    by.set(f.name, e);
  }
  const ownedSet = new Set(owned);
  return [...by.values()].map((e) => ({
    relation: e.relation,
    classification: e.relation in nonOwned ? `non-owned (${nonOwned[e.relation]})` : ownedSet.has(e.relation) ? 'OWNED but absent (schema apply problem)' : 'unknown to the manifest (raw SQL name or typo)',
    owner: nonOwned[e.relation] ?? null,
    occurrences: e.occurrences,
    sources: [...e.sources].sort(),
    modules: [...e.contexts].sort(),
    runtimeFileHints: [...e.runtimeFileHints].sort(),
    sample: e.sample,
  })).sort((a, b) => a.relation.localeCompare(b.relation));
}

/** The T-A8 criterion as numbers. Met only if the owned-only schema is exact, the service booted, health answered 200, 0 relations are missing, 0 routes answered 5xx, every route met its unauthenticated expectation and the PostgreSQL log was read. A field that is absent counts as not met. */
export function evaluateCriterion({ missingRelationCount, booted, healthOk, ownedTablesMissing, ownedTablesExtra, routes5xx, routeExpectationMismatches, postgresLogRead, routeTotal }) {
  const checks = {
    missingRelationCount: { value: missingRelationCount, threshold: 0, ok: missingRelationCount === 0 },
    booted: { value: booted, threshold: true, ok: booted === true },
    healthLive200: { value: healthOk, threshold: true, ok: healthOk === true },
    ownedTablesMissing: { value: ownedTablesMissing, threshold: 0, ok: ownedTablesMissing === 0 },
    nonOwnedTablesPresent: { value: ownedTablesExtra, threshold: 0, ok: ownedTablesExtra === 0 },
    routesWith5xx: { value: routes5xx, threshold: 0, of: routeTotal ?? null, ok: routes5xx === 0 },
    routeExpectationMismatches: { value: routeExpectationMismatches, threshold: 0, ok: routeExpectationMismatches === 0 },
    postgresLogRead: { value: postgresLogRead, threshold: true, ok: postgresLogRead === true },
  };
  return { met: Object.values(checks).every((c) => c.ok), checks };
}

// ------------------------------------------------------------------ static reach (CODE-READ)
/** Non-owned models named by code that the Marketplace service loads (MARKETPLACE and SHARED zone modules), with module and file hints. */
export async function staticReach(nonOwned) {
  const lib = await import(pathToFileURL(join(API_ROOT, 'scripts', 'data-split-lib.mjs')).href);
  const p = lib.buildPlacement();
  const { access } = lib.collectAccess(p.sc.models);
  const per = {};
  for (const a of access) {
    if (!(a.model in nonOwned)) continue;
    const zone = p.zoneOf(a.module);
    if (zone === 'PROVIDER') continue; // the provider zone is not part of this service
    const e = (per[a.model] ??= { model: a.model, owner: nonOwned[a.model], zones: new Set(), modules: new Set(), reads: 0, writes: 0, files: [] });
    e.zones.add(zone); e.modules.add(a.module); e.reads += a.read; e.writes += a.write;
    e.files.push({ file: a.file, module: a.module, zone, read: a.read, write: a.write });
  }
  const models = Object.values(per).map((e) => ({
    model: e.model, owner: e.owner, zones: [...e.zones].sort(), modules: [...e.modules].sort(), reads: e.reads, writes: e.writes,
    fileHints: e.files.sort((x, y) => (y.read + y.write) - (x.read + x.write) || x.file.localeCompare(y.file)).slice(0, 8),
    fileCount: e.files.length,
  })).sort((a, b) => a.model.localeCompare(b.model));
  const byModule = {};
  for (const m of models) for (const mod of m.modules) (byModule[mod] ??= []).push(m.model);
  return { label: 'CODE-READ', scope: 'non-owned models named by MARKETPLACE and SHARED zone modules (static, a lower bound: dynamic delegates and raw SQL naming a table in a variable are not seen)', modelCount: models.length, models, modulesReachingNonOwned: Object.fromEntries(Object.entries(byModule).sort(([a], [b]) => a.localeCompare(b))) };
}

// ------------------------------------------------------------------ docker
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function containerName() { return `kx-w655-bootowned-${process.pid}-${randomBytes(3).toString('hex')}`; }

async function startScratchDatabase({ image, hostPort }) {
  const name = containerName();
  const password = randomBytes(18).toString('hex');
  sh('docker', ['run', '-d', '--rm', '--pull', 'never', '--name', name, '--label', 'kiorly.scratch=w655-boot-owned-only', '-p', `127.0.0.1:${hostPort}:5432`, '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=owned', image]);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { sh('docker', ['exec', name, 'pg_isready', '-U', 'postgres', '-d', 'owned']); sh('docker', ['exec', name, 'psql', '-U', 'postgres', '-d', 'owned', '-tAc', 'select 1']); up = true; } catch { await sleep(1000); }
  }
  if (!up) throw new Error('scratch PostgreSQL did not become ready in 60 s');
  const mapping = sh('docker', ['port', name, '5432/tcp']).split('\n')[0];
  const port = Number(mapping.slice(mapping.lastIndexOf(':') + 1));
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/owned?schema=public`;
  assertLocalDatabaseUrl(url);
  return { name, port, url };
}

const removeContainer = (name, run = sh) => { try { run('docker', ['rm', '-f', name]); } catch { /* already gone (--rm) */ } };
const psql = (run, name, sql) => run('docker', ['exec', name, 'psql', '-U', 'postgres', '-d', 'owned', '-tAF', '|', '-c', sql]).trim();

// ------------------------------------------------------------------ main
function parseArgs(argv) {
  const o = { out: undefined, staticOnly: false, keep: false, settleMs: 20000, port: 0, image: 'postgres:18', appPort: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i]; else if (a === '--static-only') o.staticOnly = true; else if (a === '--keep-container') o.keep = true;
    else if (a === '--settle-ms') o.settleMs = Number(argv[++i]); else if (a === '--port') o.port = Number(argv[++i]); else if (a === '--image') o.image = argv[++i];
    else if (a === '--app-port') o.appPort = Number(argv[++i]); else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const gitHead = () => { try { return sh('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']).trim(); } catch { return 'unknown'; } };
const freePort = () => new Promise((res, rej) => { import('node:net').then(({ createServer }) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); }); });

async function waitHealth(port, child, timeoutMs, { fetchFn = fetch, sleepFn = sleep } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) return { ok: false, exited: true, ms: Date.now() - t0 };
    try { const r = await fetchFn(`http://127.0.0.1:${port}/api/v1/health/live`, { signal: AbortSignal.timeout(2000) }); if (r.status === 200) return { ok: true, ms: Date.now() - t0 }; } catch { /* not yet */ }
    await sleepFn(500);
  }
  return { ok: false, exited: false, ms: Date.now() - t0 };
}

/** Everything main() touches outside the process: replaced by fakes in the offline wiring test (G4), real by default. */
export const defaultDeps = () => ({ sh, spawn, fetch: (...a) => fetch(...a), sleep, freePort, startScratchDatabase, readPgLog: spawnSyncLogs, exists: existsSync, staticReach, log: (m) => console.log(m) });

export async function main(argv = process.argv.slice(2), env = process.env, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const opts = parseArgs(argv);
  // Refuse a non-local DATABASE_URL in the caller's environment even though it is never forwarded: a mistaken run against a remote host must stop here.
  for (const k of Object.keys(env)) if (/^DATABASE_URL/.test(k) && env[k]) assertLocalDatabaseUrl(env[k]);
  const outFile = resolve(opts.out ?? join(REPO_ROOT, 'ah-c2-t-a8-boot-owned-only-report.json'));
  const mapFile = join(API_ROOT, 'boundaries', 'table-database-map.json');
  const map = JSON.parse(readFileSync(mapFile, 'utf8'));
  const manifest = ownerManifest(map);
  const report = {
    schema: 'ah-c2-t-a8-boot-owned-only/1',
    test: 'T-A8',
    generatedBy: 'scripts/ah-c2/boot-on-owned-only-db.mjs',
    repoHead: gitHead(),
    safety: 'scratch local PostgreSQL container on 127.0.0.1 only, allow-list child environment, no TEST/LIVE/AWS host, no secret, no real data',
    labels: [],
    manifest: { source: 'apps/api/boundaries/table-database-map.json', ownedCount: manifest.owned.length, nonOwnedCount: Object.keys(manifest.nonOwned).length, owned: manifest.owned, nonOwnedByDatabase: Object.entries(manifest.nonOwned).reduce((a, [, d]) => ({ ...a, [d]: (a[d] ?? 0) + 1 }), {}) },
    steps: [],
  };
  const step = (name, ok, detail) => report.steps.push({ name, ok, ...(detail ? { detail } : {}) });
  const write = () => { mkdirSync(dirname(outFile), { recursive: true }); writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`); };

  try { report.staticReach = await deps.staticReach(manifest.nonOwned); step('static reach', true, `${report.staticReach.modelCount} non-owned models named by loaded code`); } catch (e) { report.staticReach = { label: 'UNVERIFIED', error: String(e.message).slice(0, 300) }; step('static reach', false, report.staticReach.error); }

  const missing = [];
  if (!deps.exists(join(API_ROOT, 'dist', 'main-marketplace.js'))) missing.push('apps/api/dist/main-marketplace.js (run: npx prisma7 generate && npx nest build in apps/api, with node_modules and vendor/kiorly-platform from scripts/bootstrap.mjs)');
  if (!deps.exists(join(API_ROOT, 'node_modules')) && !deps.exists(join(REPO_ROOT, 'node_modules'))) missing.push('node_modules');
  try { deps.sh('docker', ['info', '--format', '{{.ServerVersion}}']); } catch { missing.push('a running docker daemon'); }
  if (opts.staticOnly || missing.length) {
    report.labels = opts.staticOnly ? ['CODE-READ'] : ['CODE-READ', 'UNVERIFIED'];
    report.boot = { ran: false, reason: opts.staticOnly ? '--static-only' : `prerequisites missing: ${missing.join('; ')}` };
    report.criterion = { id: 'T-A8', met: false, reason: 'boot not run', thresholds: { missingRelationCount: 0 } };
    write();
    deps.log(`T-A8: boot not run (${report.boot.reason}); static reach written to ${outFile}`);
    return opts.staticOnly ? 0 : 3;
  }

  let db; let child; const logs = { app: '', pg: '' };
  const cleanup = () => { try { child?.kill('SIGKILL'); } catch { /* gone */ } if (db && !opts.keep) removeContainer(db.name, deps.sh); };
  const onSignal = () => { cleanup(); process.exit(130); };
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, onSignal);
  process.on('exit', cleanup);
  try {
    const hostPort = opts.port || await deps.freePort();
    db = await deps.startScratchDatabase({ image: opts.image, hostPort });
    step('scratch database', true, `container ${db.name}, 127.0.0.1:${db.port}`);

    deps.sh('node', ['scripts/data-split.mjs', 'schemas'], { cwd: API_ROOT });
    const ddl = deps.sh('npx', ['--no-install', 'prisma7', 'migrate', 'diff', '--from-empty', '--to-schema', 'prisma/split/marketplace/schema.prisma', '--script'], { cwd: API_ROOT, env: { PATH: env.PATH, HOME: env.HOME, DATABASE_URL: db.url }, maxBuffer: 64 * 1024 * 1024 });
    deps.sh('docker', ['exec', '-i', db.name, 'psql', '-U', 'postgres', '-d', 'owned', '-v', 'ON_ERROR_STOP=1', '-q'], { input: ddl, stdio: ['pipe', 'pipe', 'pipe'] });
    const present = psql(deps.sh, db.name, "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1").split('\n').filter(Boolean);
    const presentSet = new Set(present); const ownedSet = new Set(manifest.owned);
    const ownedMissing = manifest.owned.filter((t) => !presentSet.has(t));
    const extra = present.filter((t) => !ownedSet.has(t));
    report.database = { image: opts.image, schemaSource: 'prisma7 migrate diff --from-empty of prisma/split/marketplace/schema.prisma (tables, indexes, foreign keys; triggers and CHECK supplement NOT applied)', tablesPresent: present.length, ownedMissing, nonOwnedPresent: extra.filter((t) => t in manifest.nonOwned), otherPresent: extra.filter((t) => !(t in manifest.nonOwned)) };
    step('owned-only schema', ownedMissing.length === 0 && extra.length === 0, `${present.length} tables present, ${ownedMissing.length} owned missing, ${extra.length} extra`);

    const appPort = opts.appPort || await deps.freePort();
    const secret = randomBytes(24).toString('hex'); // 48 chars, scratch only, never printed
    const childEnv = { PATH: env.PATH, HOME: env.HOME, NODE_ENV: 'development', DATABASE_URL: db.url, PORT: String(appPort), KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:9', SEPARATION_PORT_SECRET: secret };
    assertLocalDatabaseUrl(childEnv.DATABASE_URL);
    child = deps.spawn('node', ['dist/main-marketplace.js'], { cwd: API_ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { logs.app += d; }); child.stderr.on('data', (d) => { logs.app += d; });
    const t0 = Date.now();
    const ready = await waitHealth(appPort, child, 120000, { fetchFn: deps.fetch, sleepFn: deps.sleep });
    report.boot = { ran: true, started: ready.ok, msToHealthLive200: ready.ok ? ready.ms : null, exitedEarly: !!ready.exited, exitCode: child.exitCode, fatal: (stripAnsi(logs.app).match(/FATAL: .*/) ?? [])[0]?.slice(0, 300) ?? null, listenLine: /listening on :\d+/.test(stripAnsi(logs.app)) };
    step('boot', ready.ok, ready.ok ? `health/live 200 after ${ready.ms} ms` : 'service did not answer health/live');

    report.routes = [];
    if (ready.ok) {
      for (const path of ROUTES) {
        const r0 = Date.now(); let status = null; let body = '';
        try { const r = await deps.fetch(`http://127.0.0.1:${appPort}${path}`, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } }); status = r.status; body = (await r.text()).slice(0, 2000); } catch (e) { status = `ERR ${e.name}`; }
        const http = parseMissingObjects(body, `http:${path}`);
        report.routes.push({ path, status, ms: Date.now() - r0, missingObjectInBody: http.length > 0, ...(typeof status === 'number' && status >= 500 ? { bodyHead: body.slice(0, 160) } : {}) });
        logs.app += `\n[http ${path}] ${body}\n`;
      }
      const wait = Math.max(0, opts.settleMs - (Date.now() - t0));
      await deps.sleep(wait); // start-up jobs: policy 15 s, market profile 15 s, flag definition sync, outbox 5 s
    }
    report.routesSummary = { total: ROUTES.length, answered200: report.routes.filter((r) => r.status === 200).length, status4xx: report.routes.filter((r) => typeof r.status === 'number' && r.status >= 400 && r.status < 500).length, status5xx: report.routes.filter((r) => typeof r.status === 'number' && r.status >= 500).length, noAnswer: report.routes.filter((r) => typeof r.status !== 'number').length };
    const pgRead = readPostgresLog(() => deps.readPgLog(db.name)); // the server log goes to stderr of docker logs
    logs.pg = pgRead.text;
    report.postgresLog = pgRead.read ? { read: true, lines: logs.pg.split('\n').length, errorLines: (logs.pg.match(/\bERROR:/g) ?? []).length } : { read: false, label: 'UNVERIFIED', error: pgRead.error };
    const findings = [...parseMissingObjects(logs.app, 'app-log'), ...parseMissingObjects(logs.pg, 'postgres-log')];
    const relations = groupRelations(findings, manifest.nonOwned, manifest.owned);
    const columns = [...new Map(findings.filter((f) => f.kind === 'column').map((f) => [`${f.relation ?? ''}.${f.name}`, { relation: f.relation ?? null, column: f.name, sources: [f.source], sample: f.sample }])).values()];
    const staticByModel = new Map((report.staticReach.models ?? []).map((m) => [m.model, m]));
    for (const r of relations) { const s = staticByModel.get(r.relation); r.staticFileHints = s ? s.fileHints.slice(0, 5).map((f) => f.file) : []; }
    const settledMs = Math.max(0, opts.settleMs);
    report.missingRelations = {
      label: pgRead.read ? 'MEASURED-SCRATCH' : 'UNVERIFIED',
      count: relations.length, relations,
      scope: 'FLOOR, not a total',
      note: `a floor: only the ${ROUTES.length} unauthenticated routes of the fixed probe set and a bounded settle window of ${settledMs} ms were exercised; authenticated routes, later scheduled jobs and unprobed paths may reach more missing relations`,
      ...(pgRead.read ? {} : { warning: 'the PostgreSQL log was not read: queries that failed only there are not counted, so this count is UNVERIFIED' }),
    };
    report.missingColumns = { count: columns.length, columns };
    report.modulesFailing = [...new Set(relations.flatMap((r) => r.modules))].sort();
    const verdict = evaluateRouteExpectations(report.routes);
    report.routesSummary.expectationMismatches = verdict.mismatches;
    report.routesSummary.routesWith5xx = verdict.status5xx;
    const crit = evaluateCriterion({ missingRelationCount: relations.length, booted: ready.ok, healthOk: report.routes.find((r) => r.path === '/api/v1/health/live')?.status === 200, ownedTablesMissing: ownedMissing.length, ownedTablesExtra: extra.length, routes5xx: verdict.status5xxCount, routeExpectationMismatches: verdict.mismatchCount, postgresLogRead: pgRead.read, routeTotal: ROUTES.length });
    report.criterion = { id: 'T-A8', met: crit.met, checks: crit.checks, statement: `the Marketplace boots on a database with only its owned tables, 0 of ${ROUTES.length} unauthenticated routes answer 5xx, every route meets its expectation and 0 queries reach a missing relation (count is a floor: ${ROUTES.length} unauthenticated routes, ${settledMs} ms settle window)`, ...(pgRead.read ? {} : { reason: 'UNVERIFIED: the PostgreSQL log could not be read' }) };
    report.labels = [pgRead.read ? 'MEASURED-SCRATCH' : 'UNVERIFIED', ...(report.staticReach.label === 'CODE-READ' ? ['CODE-READ'] : [])];
    step('collect', true, `${relations.length} missing relation(s), ${columns.length} missing column(s), ${report.modulesFailing.length} module context(s)`);
    report.cleanup = { appStopped: true, containerRemoved: !opts.keep };
  } catch (e) {
    report.error = String(e.message ?? e).slice(0, 400);
    report.labels = ['UNVERIFIED']; report.criterion = { id: 'T-A8', met: false, reason: 'harness error' };
    step('harness', false, report.error);
  } finally {
    for (const sig of ['SIGINT', 'SIGTERM']) process.removeListener(sig, onSignal);
    process.removeListener('exit', cleanup);
    cleanup();
    if (db && !opts.keep) { let gone = false; try { gone = deps.sh('docker', ['ps', '-aq', '--filter', `name=${db.name}`]).trim() === ''; } catch { /* unknown */ } report.cleanup = { ...(report.cleanup ?? {}), containerRemoved: gone, containerName: db.name }; }
    write();
  }
  deps.log(`T-A8 report: ${outFile}`);
  const mr = report.missingRelations;
  deps.log(`criterion met: ${report.criterion?.met === true}; missing relations: ${mr ? `${mr.count} (a FLOOR, not a total: ${ROUTES.length} unauthenticated routes, settle window ${Math.max(0, opts.settleMs)} ms)` : 'n/a'}; routes with 5xx: ${report.routesSummary?.status5xx ?? 'n/a'} of ${ROUTES.length}`);
  if (report.postgresLog?.read === false) deps.log(`UNVERIFIED: PostgreSQL log not read (${report.postgresLog.error})`);
  return report.criterion?.met ? 0 : (report.error || report.postgresLog?.read === false) ? 3 : 1;
}

function spawnSyncLogs(name) {
  // docker logs puts the server log on stderr; capture both streams together
  return execFileSync('sh', ['-c', `docker logs ${name} 2>&1`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(String(e.message ?? e)); process.exitCode = 2; });
}
