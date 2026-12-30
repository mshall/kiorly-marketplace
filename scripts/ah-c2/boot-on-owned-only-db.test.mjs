// Offline tests for the T-A8 harness: no docker, no database, no network. Run: node --test scripts/ah-c2/boot-on-owned-only-db.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, createPublicKey, createVerify } from 'node:crypto';
import * as harness from './boot-on-owned-only-db.mjs';
import { API_ROOT, REPO_ROOT, ROUTES, ROUTE_EXPECTATIONS, WIDENED_DEGRADED_OK_PROBES, WIDENED_FAMILIES, WIDENED_MOVED_TO_OWNER_PROBES, WIDENED_OWNER_SERVED_PROBES, WIDENED_PROBES, WIDENED_ROUTE_EXPECTATIONS, collectUnmanagedRawReach, rawReachRoots, scanUnmanagedRawReach, assertLocalDatabaseUrl, assertLocalJwksOrigin, containerName, evaluateCriterion, evaluateRouteExpectations, evaluateWidenedProbes, groupRelations, main, matchesDegradedOk, mintWidenedToken, newWidenedKeys, normaliseHint, ownerManifest, parseMissingObjects, readPostgresLog, routeExpectations, validateWidenedProbes, webhookSignature, widenedAdminProbes, widenedCatalogue } from './boot-on-owned-only-db.mjs';

const NEST_LOG = [
  '\x1b[33m[Nest] 72019  - 12/26/2026, 4:45:33 PM \x1b[33m   WARN\x1b[39m \x1b[38;5;3m[policy] \x1b[39m\x1b[33minitial policy load failed: ',
  'Invalid `this.prisma.policySetting.findMany()` invocation in',
  '/Users/x/_worktrees/kiorly-marketplace/w1/vendor/kiorly-platform/dist/policy/policy.service.js:35:54',
  '',
  '→ 35     this.rows = (await this.prisma.policySetting.findMany(',
  'The table `public.PolicySetting` does not exist in the current database.\x1b[39m',
  '[Nest] 72019  - 12/26/2026, 4:45:33 PM   ERROR [flag-definition-sync] definition sync failed (will retry): ',
  'The table `public.FlagDefinition` does not exist in the current database.',
].join('\n');
const PG_LOG = '2026-12-26 12:45:33.100 UTC [88] ERROR:  relation "LedgerTx" does not exist at character 15\n2026-12-26 12:45:33.100 UTC [88] STATEMENT:  select 1 from "LedgerTx"\n2026-12-26 12:46:00 UTC [90] ERROR:  column "foo" of relation "Booking" does not exist';

test('guard accepts only local postgres URLs', () => {
  for (const ok of ['postgresql://u:p@127.0.0.1:5433/d?schema=public', 'postgres://u:p@localhost/d', 'postgresql://u:p@[::1]:5432/d']) assert.ok(assertLocalDatabaseUrl(ok));
  for (const bad of ['postgresql://u:p@db.example.com/d', 'postgresql://u:p@10.0.0.5/d', 'postgresql://u:p@x.rds.amazonaws.com:5432/d', 'postgresql://u:p@127.0.0.1.nip.io/d', 'mysql://u:p@127.0.0.1/d', 'not a url', '']) assert.throws(() => assertLocalDatabaseUrl(bad), /refused/);
});

test('guard error never prints the password', () => {
  try { assertLocalDatabaseUrl('postgresql://user:SECRETPW@db.example.com/d'); assert.fail('should throw'); } catch (e) { assert.ok(!String(e.message).includes('SECRETPW')); }
});

test('main refuses a remote DATABASE_URL in the caller environment before touching docker', async () => {
  await assert.rejects(() => main(['--static-only', '--out', '/dev/null'], { DATABASE_URL: 'postgresql://u:p@prod.example.com/d' }), /refused/);
  await assert.rejects(() => main(['--static-only', '--out', '/dev/null'], { DATABASE_URL_PROVIDER: 'postgresql://u:p@prod.example.com/d' }), /refused/);
});

test('container name is unique and carries the scratch prefix', () => {
  const a = containerName(); const b = containerName();
  assert.match(a, /^kx-w655-bootowned-\d+-[0-9a-f]{6}$/);
  assert.notEqual(a, b);
});

test('parser reads Prisma P2021, PostgreSQL 42P01 and column errors with module and file hints', () => {
  const nest = parseMissingObjects(NEST_LOG, 'app-log');
  assert.deepEqual(nest.map((f) => [f.kind, f.name, f.context]), [['relation', 'PolicySetting', 'policy'], ['relation', 'FlagDefinition', 'flag-definition-sync']]);
  assert.deepEqual(nest[0].hints, ['vendor/kiorly-platform/dist/policy/policy.service.js:35']);
  const pg = parseMissingObjects(PG_LOG, 'postgres-log');
  assert.deepEqual(pg.map((f) => [f.kind, f.name, f.relation]), [['relation', 'LedgerTx', undefined], ['column', 'foo', 'Booking']]);
});

test('parser reads schema-qualified relation names of the PostgreSQL log', () => {
  assert.deepEqual(parseMissingObjects('ERROR:  relation "public.FlagDefinition" does not exist at character 9\nERROR:  relation "public"."AuditLog" does not exist', 'postgres-log').map((f) => f.name), ['FlagDefinition', 'AuditLog']);
});

test('parser ignores unrelated lines', () => { assert.deepEqual(parseMissingObjects('listening on :4000\nrelation ok', 'app-log'), []); });

test('42P01 is a missing relation at any HTTP status: Prisma raw-query 400 warning, schema-qualified name, unnamed fallback, JSON/SQLSTATE forms', () => {
  // the AllExceptionsFilter warning for Prisma P2010 (42P01 mapped to 400 "client fault") carries the raw-query message and the relation name
  const warn = '[Nest] 72019  - 12/28/2026, 12:00:00 AM     WARN [http] client fault mapped to 400: Raw query failed. Code: `42P01`. Message: `relation "PaymentIntent" does not exist`';
  const f = parseMissingObjects(warn, 'app-log');
  assert.deepEqual(f.map((x) => [x.kind, x.name, x.context, x.sqlState]), [['relation', 'PaymentIntent', 'http', '42P01']]);
  assert.deepEqual(parseMissingObjects('Raw query failed. Code: `42P01`. Message: `ERROR: relation "public.EmpiVerifierSource" does not exist`', 'widened-http:admin-empi-sources').map((x) => [x.kind, x.name, x.sqlState]), [['relation', 'EmpiVerifierSource', '42P01']]);
  // an HTTP error body is JSON: its double quotes are escaped, the relation name must still be read
  assert.deepEqual(parseMissingObjects('{"code":"INVALID_INPUT","detail":"Raw query failed. Code: `42P01`. Message: `ERROR: relation \\"PaymentIntent\\" does not exist`"}', 'widened-http:worker-rewards-reconcile').map((x) => [x.kind, x.name, x.sqlState]), [['relation', 'PaymentIntent', '42P01']]);
  // relation name truncated away or absent: the SQLSTATE itself is still one missing relation, never dropped
  assert.deepEqual(parseMissingObjects('Raw query failed. Code: `42P01`. Message: `ERROR: permission denied`', 'app-log').map((x) => [x.kind, x.name, x.sqlState]), [['relation', '42P01', '42P01']]);
  assert.deepEqual(parseMissingObjects('{"code":"42P01","message":"raw query failed"}', 'widened-http:x').map((x) => [x.kind, x.name]), [['relation', '42P01']]);
  assert.deepEqual(parseMissingObjects('ERROR:  SQLSTATE 42P01 while reading the reference source', 'app-log').map((x) => x.name), ['42P01']);
  // unrelated 400 bodies and other raw-query SQLSTATEs are not missing relations
  assert.deepEqual(parseMissingObjects('{"code":"INVALID_INPUT","message":"A value is malformed or out of range"}', 'widened-http:x'), []);
  assert.deepEqual(parseMissingObjects('Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint`', 'app-log'), []);
});

test('hint normalisation drops the worktree prefix', () => {
  assert.equal(normaliseHint('/a/b/apps/api/dist/x/y.js', 3), 'apps/api/dist/x/y.js:3');
  assert.equal(normaliseHint('/a/b/vendor/kiorly-platform/dist/p.js', 9), 'vendor/kiorly-platform/dist/p.js:9');
});

test('groupRelations classifies owner and counts occurrences', () => {
  const f = [...parseMissingObjects(NEST_LOG, 'app-log'), ...parseMissingObjects(NEST_LOG, 'app-log'), ...parseMissingObjects(PG_LOG, 'postgres-log')];
  const g = groupRelations(f, { PolicySetting: 'PLATFORM', FlagDefinition: 'PLATFORM' }, ['Booking']);
  const by = Object.fromEntries(g.map((r) => [r.relation, r]));
  assert.equal(by.PolicySetting.occurrences, 2);
  assert.equal(by.PolicySetting.classification, 'non-owned (PLATFORM)');
  assert.match(by.LedgerTx.classification, /unknown to the manifest/);
  assert.deepEqual(by.PolicySetting.modules, ['policy']);
});

test('criterion is met only when every number is at its threshold', () => {
  const base = { missingRelationCount: 0, booted: true, healthOk: true, ownedTablesMissing: 0, ownedTablesExtra: 0, routes5xx: 0, routeExpectationMismatches: 0, postgresLogRead: true, routeTotal: 19 };
  assert.equal(evaluateCriterion(base).met, true);
  for (const bad of [{ missingRelationCount: 1 }, { booted: false }, { healthOk: false }, { ownedTablesMissing: 2 }, { ownedTablesExtra: 1 }, { routes5xx: 1 }, { routeExpectationMismatches: 1 }, { postgresLogRead: false }]) assert.equal(evaluateCriterion({ ...base, ...bad }).met, false);
  // a number that was never supplied is not met (no silent default to pass)
  for (const k of ['routes5xx', 'routeExpectationMismatches', 'postgresLogRead']) { const { [k]: _omit, ...rest } = base; assert.equal(evaluateCriterion(rest).met, false, k); }
  // G1: a 5xx with NO relation error still fails the criterion, and the check names 0 of 19
  const only5xx = evaluateCriterion({ ...base, routes5xx: 1 });
  assert.equal(only5xx.met, false);
  assert.equal(only5xx.checks.missingRelationCount.ok, true);
  assert.equal(only5xx.checks.routesWith5xx.ok, false);
  assert.equal(only5xx.checks.routesWith5xx.of, 19);
});

test('manifest splits owned and non-owned from the committed map', () => {
  const m = ownerManifest({ models: { A: { db: 'MARKETPLACE' }, B: { db: 'PLATFORM' }, C: { db: 'PROVIDER' }, K: { db: 'ALL' } }, unmanagedTables: { db: 'PLATFORM', tables: ['EmpiX', 'B'] } });
  assert.deepEqual(m.owned, ['A', 'K']);
  assert.deepEqual(m.nonOwned, { B: 'PLATFORM', C: 'PROVIDER', EmpiX: 'PLATFORM' });
});

test('manifest of the repository: owned count equals the map counts, no overlap', { skip: !existsSync(join(API_ROOT, 'boundaries', 'table-database-map.json')) }, () => {
  const map = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
  const m = ownerManifest(map);
  assert.equal(m.owned.length, map.counts.MARKETPLACE + map.counts.REPLICATED);
  assert.ok(m.owned.every((t) => !(t in m.nonOwned)));
  assert.ok(Object.keys(m.nonOwned).length >= map.counts.PLATFORM + map.counts.PROVIDER);
});

test('route list is fixed, unique and read-only paths', () => {
  assert.equal(new Set(ROUTES).size, ROUTES.length);
  assert.ok(ROUTES.every((r) => r.startsWith('/api/v1/')));
  assert.ok(ROUTES.includes('/api/v1/health/live'));
});

// ---------------------------------------------------------------- G1, G2, G3: route verdict and PostgreSQL log read
const okRoutes = () => ROUTES.map((path) => ({ path, status: ROUTE_EXPECTATIONS[path].allow[0] }));

test('G2: every route states its unauthenticated expectation: 200, 401/403, a named 400 or an owner-served 404, never a 5xx', () => {
  assert.deepEqual(Object.keys(ROUTE_EXPECTATIONS), ROUTES);
  for (const [path, e] of Object.entries(ROUTE_EXPECTATIONS)) {
    assert.ok(e.allow.length > 0 && e.why, path);
    assert.ok(e.allow.every((c) => c < 500), `${path} must not allow a 5xx`);
    const kind = JSON.stringify(e.allow);
    assert.ok(['[200]', '[401,403]', '[400]', '[404]'].includes(kind), `${path}: ${kind}`);
  }
  assert.deepEqual(ROUTE_EXPECTATIONS['/api/v1/health/live'].allow, [200]);
  // 404 is the owner-served answer and is allowed for exactly one baseline route: the flags snapshot (#604)
  assert.deepEqual(Object.entries(ROUTE_EXPECTATIONS).filter(([, e]) => e.allow.includes(404)).map(([p]) => p), ['/api/v1/control/v1/flags/snapshot']);
});

test('W0 #604: flags/snapshot is owner-served on the marketplace role and expects 404 only; the stale 401/403 answers are mismatches now', () => {
  const e = ROUTE_EXPECTATIONS['/api/v1/control/v1/flags/snapshot'];
  assert.deepEqual(e.allow, [404]);
  assert.match(e.why, /#604/);
  assert.match(e.why, /e004775a/);
  assert.match(e.why, /W0/);
  assert.match(e.why, /service-bootstrap\.ts:124/);
  assert.match(e.why, /marketplace-flags-root\.ts:10-21/);
  assert.match(e.why, /not mounted/i);
  assert.equal(evaluateRouteExpectations(okRoutes()).mismatchCount, 0);
  for (const old of [401, 403]) {
    const r = okRoutes(); r.find((x) => x.path === '/api/v1/control/v1/flags/snapshot').status = old;
    const v = evaluateRouteExpectations(r);
    assert.equal(v.mismatchCount, 1, `stale status ${old} must not be accepted`);
    assert.equal(v.mismatches[0].path, '/api/v1/control/v1/flags/snapshot');
  }
});

test('V22.5 B-2: under the widened declared view the reference feed is owner-served and expects 404; the default table still expects the guarded answer', () => {
  assert.deepEqual(WIDENED_ROUTE_EXPECTATIONS['/api/v1/reference/v1/catalogues'].allow, [404]);
  assert.match(WIDENED_ROUTE_EXPECTATIONS['/api/v1/reference/v1/catalogues'].why, /P12-06/);
  assert.match(WIDENED_ROUTE_EXPECTATIONS['/api/v1/reference/v1/catalogues'].why, /SERVICE_EXCLUSIONS_DECLARED/);
  assert.equal(routeExpectations(false), ROUTE_EXPECTATIONS);
  assert.deepEqual(routeExpectations(true)['/api/v1/reference/v1/catalogues'].allow, [404]);
  assert.deepEqual(routeExpectations(true)['/api/v1/control/v1/flags/snapshot'].allow, [404]);
  // default mode still expects the guarded answer and a 404 there is a mismatch
  const rDefault = okRoutes(); rDefault.find((x) => x.path === '/api/v1/reference/v1/catalogues').status = 404;
  assert.equal(evaluateRouteExpectations(rDefault).mismatchCount, 1, 'default mode must not accept a 404 reference feed');
  // widened (declared) mode accepts 404 there and rejects the un-migrated guarded answer
  const rWide = okRoutes(); rWide.find((x) => x.path === '/api/v1/reference/v1/catalogues').status = 404;
  assert.equal(evaluateRouteExpectations(rWide, routeExpectations(true)).mismatchCount, 0);
  const rWideOld = okRoutes(); rWideOld.find((x) => x.path === '/api/v1/reference/v1/catalogues').status = 401;
  assert.equal(evaluateRouteExpectations(rWideOld, routeExpectations(true)).mismatchCount, 1);
});

test('G2: a status outside the route expectation is a mismatch (200 route answering 401, guarded route answering 200)', () => {
  assert.equal(evaluateRouteExpectations(okRoutes()).mismatchCount, 0);
  const r = okRoutes(); r.find((x) => x.path === '/api/v1/health/ready').status = 401; r.find((x) => x.path === '/api/v1/surgical-care/procedures').status = 200;
  const v = evaluateRouteExpectations(r);
  assert.deepEqual(v.mismatches.map((m) => m.path).sort(), ['/api/v1/health/ready', '/api/v1/surgical-care/procedures']);
  assert.equal(evaluateRouteExpectations([{ path: '/api/v1/unknown', status: 200 }]).mismatchCount, 1);
  assert.equal(evaluateRouteExpectations([{ path: '/api/v1/health/live', status: 'ERR TimeoutError' }]).mismatchCount, 1);
});

test('G1: 5xx routes are counted from the route list, whatever the body says', () => {
  const r = okRoutes(); r.find((x) => x.path === '/api/v1/markets').status = 500; r.find((x) => x.path === '/api/v1/bootstrap').status = 503;
  const v = evaluateRouteExpectations(r);
  assert.equal(v.status5xxCount, 2);
  assert.equal(v.total, ROUTES.length);
});

test('G3: an unreadable or empty PostgreSQL log is not read, a readable one is', () => {
  assert.equal(readPostgresLog(() => { throw new Error('docker logs failed'); }).read, false);
  assert.match(readPostgresLog(() => { throw new Error('docker logs failed'); }).error, /docker logs failed/);
  assert.equal(readPostgresLog(() => '  \n').read, false);
  assert.deepEqual(readPostgresLog(() => 'LOG: ready'), { read: true, text: 'LOG: ready' });
});

// ---------------------------------------------------------------- G4, G5: offline wiring of main() with every outside dependency faked
const PG_READY = '2026-12-26 12:45:00 UTC [1] LOG:  database system is ready to accept connections';

/**
 * Default answers of the fake app when the declared view is on (widened run): the 8 owner-served probes and the moved-to-owner audit-chain probe answer 404, the baseline reference feed answers 404 (ReferenceCatalogueModule is excluded),
 * and the two remote-owner probes answer the typed 503 degrade. Every other route keeps the statuses[path]/ROUTE_EXPECTATIONS fallbacks of fakeWorld.
 */
function declaredViewAnswer(method, path, { payAdminOwnerRemote = false } = {}) {
  if (method === 'GET' && path === '/api/v1/reference/v1/catalogues') return { status: 404, body: '{"code":"NOT_FOUND","message":"reference feed is owner-served under the declared view"}' };
  const probe = widenedCatalogue(readProbeSet()).find((p) => p.method === method && p.path === path);
  if (!probe) return null;
  if (WIDENED_OWNER_SERVED_PROBES[probe.id]) return { status: 404, body: '{"code":"NOT_FOUND","message":"owner-served slot unmounted on the marketplace role"}' };
  if (WIDENED_MOVED_TO_OWNER_PROBES[probe.id]) return { status: 404, body: '{"code":"NOT_FOUND","message":"owner-only audit-chain module is not mounted on the marketplace role"}' };
  // the 4 group 4/5 seams answer their typed 503 only when the child runs the pay-admin-owner port in REMOTE mode
  const degraded = WIDENED_DEGRADED_OK_PROBES[probe.id] ?? (payAdminOwnerRemote ? harness.WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES?.[probe.id] : undefined);
  if (degraded) {
    return {
      status: degraded.status,
      body: JSON.stringify({
        code: degraded.code, message: 'fake typed owner-remote degrade',
        ...(degraded.port ? { port: degraded.port } : {}),
        ...(degraded.reasons ? { reason: degraded.reasons[0] } : {}),
        ...(degraded.retryable !== undefined ? { retryable: degraded.retryable } : {}),
      }),
    };
  }
  return null;
}

/** Fake outside world: docker, prisma, the child process and HTTP are replaced; nothing real is started. */
function fakeWorld({ statuses = {}, bodies = {}, appLog = '', pgLog = PG_READY, pgLogThrows = false } = {}) {
  const calls = { removed: [], docker: [], requests: [] };
  const out = [];
  const sh = (cmd, args = []) => {
    calls.docker.push([cmd, ...args].join(' '));
    if (cmd === 'docker' && args[0] === 'rm') { calls.removed.push(args[2]); return ''; }
    if (cmd === 'docker' && args[0] === 'ps') return '';
    if (cmd === 'docker' && args.some((a) => /information_schema\.tables/.test(a))) return globalThis.__OWNED_TABLES__.join('\n');
    return '';
  };
  const spawn = (_cmd, _args, opts = {}) => {
    calls.childEnv = opts.env;
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.kill = () => { child.exitCode = 137; return true; };
    queueMicrotask(() => child.stderr.emit('data', appLog));
    return child;
  };
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const method = String(init.method ?? 'GET').toUpperCase();
    calls.requests.push({ method, path, headers: init.headers ?? {}, body: init.body });
    const key = `${method} ${path}`;
    const dv = calls.childEnv?.SERVICE_EXCLUSIONS_DECLARED === 'true' ? declaredViewAnswer(method, path, { payAdminOwnerRemote: calls.childEnv?.SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE === 'true' }) : null;
    const status = statuses[key] ?? statuses[path] ?? dv?.status ?? ROUTE_EXPECTATIONS[path]?.allow[0] ?? 200;
    return { status, text: async () => bodies[key] ?? bodies[path] ?? (dv && status === dv.status ? dv.body : '{}') };
  };
  return {
    calls, out,
    deps: {
      sh, spawn, fetch, sleep: async () => {}, freePort: async () => 4999,
      startScratchDatabase: async () => ({ name: 'kx-fake-db', port: 5999, url: 'postgresql://postgres:x@127.0.0.1:5999/owned?schema=public' }),
      startJwks: async (jwks) => { calls.jwks = jwks; return { port: 5001, origin: 'http://127.0.0.1:5001', close: async () => { calls.jwksClosed = true; } }; },
      readPgLog: () => { if (pgLogThrows) throw new Error('docker logs: no such container'); return pgLog; },
      exists: () => true,
      staticReach: async () => ({ label: 'CODE-READ', modelCount: 0, models: [] }),
      log: (m) => out.push(m),
    },
  };
}

async function runMain(world, extraArgs = [], callerEnv = { PATH: '/usr/bin' }) {
  const dir = mkdtempSync(join(tmpdir(), 'ta8-main-'));
  const outFile = join(dir, 'report.json');
  // the owned tables the fake information_schema query returns: exactly the manifest, so the schema step passes
  const map = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
  globalThis.__OWNED_TABLES__ = ownerManifest(map).owned;
  const code = await main(['--out', outFile, '--settle-ms', '0', ...extraArgs], callerEnv, world.deps);
  return { code, report: JSON.parse(readFileSync(outFile, 'utf8')), outFile, raw: readFileSync(outFile, 'utf8') };
}

const skipWiring = { skip: !existsSync(join(API_ROOT, 'boundaries', 'table-database-map.json')) };

test('G4: main wiring, all 19 routes meet their expectation, PostgreSQL log read, 0 missing relations: exit 0, container removed', skipWiring, async () => {
  const w = fakeWorld();
  const { code, report } = await runMain(w);
  assert.equal(code, 0);
  assert.equal(report.criterion.met, true);
  assert.equal(report.criterion.checks.routesWith5xx.value, 0);
  assert.equal(report.criterion.checks.routesWith5xx.of, 19);
  assert.equal(report.missingRelations.count, 0);
  assert.deepEqual(w.calls.removed.includes('kx-fake-db'), true);
});

test('G4/G1: main wiring, a 5xx with NO relation error anywhere fails the criterion (exit 1)', skipWiring, async () => {
  const w = fakeWorld({ statuses: { '/api/v1/markets': 500 }, bodies: { '/api/v1/markets': '{"message":"Internal server error"}' } });
  const { code, report } = await runMain(w);
  assert.equal(code, 1);
  assert.equal(report.missingRelations.count, 0, 'no relation error was present');
  assert.equal(report.criterion.met, false);
  assert.equal(report.criterion.checks.missingRelationCount.ok, true);
  assert.equal(report.criterion.checks.routesWith5xx.ok, false);
  assert.deepEqual(report.routesSummary.routesWith5xx, ['/api/v1/markets']);
  assert.match(w.out.join('\n'), /routes with 5xx: 1 of 19/);
});

test('G4: main wiring, a missing relation in the application log fails the criterion (exit 1) and is named', skipWiring, async () => {
  const w = fakeWorld({ appLog: 'The table `public.PolicySetting` does not exist in the current database.' });
  const { code, report } = await runMain(w);
  assert.equal(code, 1);
  assert.equal(report.missingRelations.count, 1);
  assert.equal(report.criterion.checks.missingRelationCount.ok, false);
});

test('G4: main wiring, a route answering outside its unauthenticated expectation fails the criterion (exit 1)', skipWiring, async () => {
  const w = fakeWorld({ statuses: { '/api/v1/surgical-care/procedures': 200 } });
  const { code, report } = await runMain(w);
  assert.equal(code, 1);
  assert.equal(report.criterion.checks.routeExpectationMismatches.ok, false);
  assert.equal(report.routesSummary.expectationMismatches[0].path, '/api/v1/surgical-care/procedures');
});

test('G3/G4: main wiring, an unreadable PostgreSQL log is UNVERIFIED (exit 3), never "0 findings met"', skipWiring, async () => {
  const w = fakeWorld({ pgLogThrows: true });
  const { code, report } = await runMain(w);
  assert.equal(code, 3);
  assert.equal(report.criterion.met, false);
  assert.equal(report.criterion.checks.postgresLogRead.ok, false);
  assert.equal(report.postgresLog.read, false);
  assert.equal(report.missingRelations.label, 'UNVERIFIED');
  assert.ok(report.labels.includes('UNVERIFIED'));
  assert.ok(!report.labels.includes('MEASURED-SCRATCH'));
  assert.match(w.out.join('\n'), /UNVERIFIED: PostgreSQL log not read/);
});

test('G5: the relation count is printed and written as a floor with the route count and settle window', skipWiring, async () => {
  const w = fakeWorld();
  const { report } = await runMain(w);
  assert.equal(report.missingRelations.scope, 'FLOOR, not a total');
  assert.match(report.missingRelations.note, /a floor: only the 19 unauthenticated routes .* settle window of 0 ms/);
  assert.match(report.criterion.statement, /count is a floor: 19 unauthenticated routes, 0 ms settle window/);
  assert.match(w.out.join('\n'), /missing relations: 0 \(a FLOOR, not a total: 19 unauthenticated routes, settle window 0 ms\)/);
});


// ---------------------------------------------------------------- V22.5 B-2: widened probe families (workers, webhooks, queues, admin)
const probeSetFile = join(REPO_ROOT, 'scripts', 'ah-c2', 'probe-set.json');
const readProbeSet = () => JSON.parse(readFileSync(probeSetFile, 'utf8'));
const widenedTotal = () => widenedCatalogue(readProbeSet()).length;

test('B-2 catalogue: every widened probe belongs to one of the four families, is unique and is a read-only-safe definition', () => {
  const all = widenedCatalogue(readProbeSet());
  assert.deepEqual(validateWidenedProbes(all), []);
  assert.deepEqual([...new Set(all.map((p) => p.family))].sort(), [...WIDENED_FAMILIES].sort());
  assert.equal(new Set(all.map((p) => p.id)).size, all.length);
  assert.ok(all.every((p) => p.path.startsWith('/api/v1/')));
  assert.ok(all.every((p) => ['GET', 'POST'].includes(p.method)));
  assert.ok(all.every((p) => typeof p.why === 'string' && p.why.length > 0));
  for (const fam of WIDENED_FAMILIES) assert.ok(all.filter((p) => p.family === fam).length >= 4, `${fam} has too few probes`);
  assert.ok(WIDENED_PROBES.some((p) => p.family === 'workers' && p.method === 'POST'));
  assert.ok(WIDENED_PROBES.some((p) => p.family === 'webhooks' && p.sign === true));
  assert.ok(WIDENED_PROBES.some((p) => p.family === 'webhooks' && p.sign === false));
  assert.ok(WIDENED_PROBES.some((p) => p.family === 'queues' && p.method === 'POST' && p.auth === 'super'));
  // definitions carry no token, header or secret: those are minted per run in memory
  assert.ok(all.every((p) => !('headers' in p) && !('token' in p) && !('secret' in p)));
  assert.ok(!JSON.stringify(all).includes('Bearer '));
});

test('B-2 catalogue: admin family reuses the existing probe-set ops_admin GET routes; webhooks-inbox is exercised once under queues', () => {
  const set = readProbeSet();
  const admin = widenedAdminProbes(set);
  assert.equal(admin.length, set.probes.filter((p) => p.auth === 'ops_admin' && p.method === 'GET').length - 1);
  assert.ok(admin.length >= 20);
  assert.ok(admin.every((p) => p.family === 'admin' && p.method === 'GET' && p.auth === 'ops'));
  assert.ok(!admin.some((p) => p.id === 'webhooks-inbox'));
  const all = widenedCatalogue(set);
  assert.equal(all.filter((p) => p.path === '/api/v1/webhooks/inbox').length, 1);
  assert.ok(all.some((p) => p.id === 'queue-webhooks-inbox' && p.family === 'queues' && p.method === 'GET' && p.auth === 'ops'));
  // an incomplete probe set cannot silently shrink the admin family
  assert.ok(validateWidenedProbes(widthAdminOrEmpty(set)).some((e) => /admin/.test(e)));
});
function widthAdminOrEmpty(set) { return widenedCatalogue(set).filter((p) => p.family !== 'admin'); }

test('B-2 catalogue: validateWidenedProbes rejects duplicate ids, unknown families, foreign prefixes and a missing family', () => {
  const base = widenedCatalogue(readProbeSet());
  assert.ok(validateWidenedProbes([...base, base[0]]).some((e) => /duplicate/.test(e)));
  assert.ok(validateWidenedProbes([...base, { ...base[0], id: 'probe-x', family: 'cron' }]).some((e) => /family/.test(e)));
  assert.ok(validateWidenedProbes([...base, { ...base[0], id: 'probe-y', path: '/admin/no-prefix' }]).some((e) => /path/.test(e)));
  assert.ok(validateWidenedProbes([...base, { ...base[0], id: 'probe-z', method: 'DELETE' }]).some((e) => /method/.test(e)));
  assert.ok(validateWidenedProbes(base.filter((p) => p.family !== 'webhooks')).some((e) => /webhooks/.test(e)));
  assert.ok(validateWidenedProbes([]).length >= 4);
});

test('B-2 webhook signature is sha256=hex(HMAC-SHA256(secret, `${ts}.${rawBody}`)) and binds timestamp and body', () => {
  const secret = 'scratch-webhook-secret-b2';
  const ts = 1767225600; const raw = '{"eventId":"b2-probe-x","type":"COMMISSION_CHARGE_CREATED"}';
  const want = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  assert.equal(webhookSignature(secret, ts, raw), want);
  assert.match(webhookSignature(secret, ts, raw), /^sha256=[0-9a-f]{64}$/);
  assert.notEqual(webhookSignature(secret, ts + 1, raw), want, 'timestamp is signed');
  assert.notEqual(webhookSignature(secret, ts, raw + ' '), want, 'raw body is signed');
  assert.notEqual(webhookSignature('other-secret', ts, raw), want, 'secret is bound');
  assert.ok(!webhookSignature(secret, ts, raw).includes(secret), 'signature never contains the secret');
});

test('B-2 synthetic token: ES256, local issuer, audience, roles, fresh step-up and assignments verify against the run key', () => {
  const keys = newWidenedKeys();
  assert.equal(keys.jwks.keys.length, 1);
  assert.equal(keys.jwks.keys[0].alg, 'ES256');
  assert.equal(keys.jwks.keys[0].kid, keys.kid);
  const issuer = 'http://127.0.0.1:5001';
  const token = mintWidenedToken(keys, { issuer, cls: 'super_admin', runIndex: 0, roles: ['super_admin', 'ops_admin'], stepUp: true, assignments: true });
  const [h, p, s] = token.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  assert.equal(header.alg, 'ES256'); assert.equal(header.kid, keys.kid); assert.equal(header.typ, 'JWT');
  assert.equal(payload.iss, issuer); assert.equal(payload.aud, 'kiorly-api');
  assert.deepEqual(payload.kx_roles, ['super_admin', 'ops_admin']);
  assert.equal(payload.acr, 'urn:kiorly:acr:mfa'); assert.ok(payload.amr.includes('mfa')); assert.ok(Number.isFinite(payload.auth_time));
  assert.equal(payload.kx_role_assignments[0].role, 'super_admin');
  assert.match(payload.email, /@example\.invalid$/);
  assert.ok(payload.exp - payload.iat <= 600 && payload.exp > Math.floor(Date.now() / 1000));
  const v = createVerify('SHA256'); v.update(`${h}.${p}`); v.end();
  assert.equal(v.verify({ key: createPublicKey(keys.privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), true);
  const other = newWidenedKeys();
  const w = createVerify('SHA256'); w.update(`${h}.${p}`); w.end();
  assert.equal(w.verify({ key: createPublicKey(other.privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), false);
  // local-only JWKS origin guard
  assert.ok(assertLocalJwksOrigin('http://127.0.0.1:5001'));
  for (const bad of ['https://127.0.0.1:5001', 'http://localhost:5001', 'http://10.0.0.5:5001', 'http://example.com', 'not a url']) assert.throws(() => assertLocalJwksOrigin(bad), /refused/);
  // two runs never share a key id
  assert.notEqual(newWidenedKeys().kid, keys.kid);
});

test('B-2 evaluateWidenedProbes: per-family status classes, 5xx list, no-answer list and families exercised', () => {
  const results = [
    { id: 'w1', family: 'workers', status: 500 }, { id: 'w2', family: 'workers', status: 200 },
    { id: 'q1', family: 'queues', status: 403 }, { id: 'q2', family: 'queues', status: 'ERR TimeoutError' },
    { id: 'wh1', family: 'webhooks', status: 401 }, { id: 'a1', family: 'admin', status: 200 }, { id: 'a2', family: 'admin', status: 404 },
  ];
  const v = evaluateWidenedProbes(results);
  assert.equal(v.total, 7); assert.equal(v.sent, 7); assert.equal(v.status5xx, 1); assert.equal(v.noAnswer, 1);
  assert.equal(v.familiesCovered, 4); assert.equal(v.familiesTotal, 4);
  assert.equal(v.byFamily.workers.status5xx, 1); assert.equal(v.byFamily.workers.status2xx, 1);
  assert.equal(v.byFamily.queues.status4xx, 1); assert.equal(v.byFamily.queues.noAnswer, 1);
  assert.equal(v.byFamily.webhooks.status4xx, 1); assert.equal(v.byFamily.admin.status2xx, 1); assert.equal(v.byFamily.admin.status4xx, 1);
  assert.deepEqual(v.status5xxProbes.map((p) => p.id), ['w1']);
  assert.deepEqual(v.noAnswerProbes.map((p) => p.id), ['q2']);
  const partial = evaluateWidenedProbes(results.filter((r) => r.family !== 'admin'));
  assert.equal(partial.familiesCovered, 3);
  assert.deepEqual(partial.familiesMissing, ['admin']);
});

const CATALOGUE = widenedCatalogue(readProbeSet());
const probeOf = (id) => { const p = CATALOGUE.find((x) => x.id === id); assert.ok(p, `catalogue has ${id}`); return p; };
const resultFor = (id, status, extra = {}) => ({ id, family: probeOf(id).family, path: probeOf(id).path, status, ...extra });

test('B-2 owner-served: the 10 probes of groups 1, 2 and 8 expect 404 only, name their slot flag, and a missing one fails catalogue validation', () => {
  assert.deepEqual(Object.keys(WIDENED_OWNER_SERVED_PROBES).sort(), ['admin-empi-sources', 'admin-help-catalogue', 'admin-policy', 'admin-provider-adapters', 'admin-qualification', 'admin-reference-catalogues', 'admin-status-events', 'queue-empi-queue', 'queue-webhooks-inbox', 'queue-webhooks-replay']);
  for (const [id, spec] of Object.entries(WIDENED_OWNER_SERVED_PROBES)) {
    assert.ok(probeOf(id), id);
    assert.equal(spec.status, 404, id);
    assert.match(spec.flag, /^SERVICE_EXCLUSIONS_[A-Z_]+_OWNER$/, id);
    assert.ok(typeof spec.why === 'string' && spec.why.length > 0, id);
  }
  assert.equal(WIDENED_OWNER_SERVED_PROBES['admin-policy'].flag, 'SERVICE_EXCLUSIONS_POLICY_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['admin-reference-catalogues'].flag, 'SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['admin-help-catalogue'].flag, 'SERVICE_EXCLUSIONS_HELP_STATUS_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['admin-status-events'].flag, 'SERVICE_EXCLUSIONS_HELP_STATUS_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['admin-qualification'].flag, 'SERVICE_EXCLUSIONS_QUALIFICATION_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['admin-provider-adapters'].flag, 'SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['queue-webhooks-inbox'].flag, 'SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER');
  assert.equal(WIDENED_OWNER_SERVED_PROBES['queue-webhooks-replay'].flag, 'SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER');
  // an expectation cannot silently disappear together with its probe
  const sansPolicy = CATALOGUE.filter((p) => p.id !== 'admin-policy');
  assert.ok(validateWidenedProbes(sansPolicy).some((e) => /admin-policy/.test(e)));
  // the declared view env name is the app's own constant (not a private spelling)
  assert.match(readFileSync(join(API_ROOT, 'src', 'service-exclusions', 'service-exclusions-public.ts'), 'utf8'), /DECLARED_VIEW_ENV = 'SERVICE_EXCLUSIONS_DECLARED'/);
});

test('B-2 owner-served: 404 passes; any other answer (200, 403, 500) is an expectation failure and a 500 is still counted as 5xx', () => {
  const ids = Object.keys(WIDENED_OWNER_SERVED_PROBES);
  const ok = evaluateWidenedProbes(ids.map((id) => resultFor(id, 404)));
  assert.equal(ok.total, 10); assert.equal(ok.status4xx, 10); assert.equal(ok.status5xx, 0);
  assert.equal(ok.expectationFailureCount, 0); assert.equal(ok.degradedOk, 0);
  assert.equal(ok.byFamily.admin.status4xx, 7); assert.equal(ok.byFamily.queues.status4xx, 3);
  const wrong = evaluateWidenedProbes([resultFor('admin-policy', 200), resultFor('admin-qualification', 403), resultFor('queue-webhooks-inbox', 500)]);
  assert.equal(wrong.expectationFailureCount, 3);
  assert.deepEqual(wrong.expectationFailures.map((e) => [e.id, e.expectedStatus, e.status]).sort(), [['admin-policy', 404, 200], ['admin-qualification', 404, 403], ['queue-webhooks-inbox', 404, 500]]);
  assert.equal(wrong.status5xx, 1);
  assert.deepEqual(wrong.status5xxProbes.map((p) => p.id), ['queue-webhooks-inbox']);
});

test('Q-030: admin-audit-integrity-verify is pinned to 404 after Marketplace 695 moved the chain handlers to the owner-only module', () => {
  const id = 'admin-audit-integrity-verify';
  assert.deepEqual(Object.keys(WIDENED_MOVED_TO_OWNER_PROBES), [id]);
  const spec = WIDENED_MOVED_TO_OWNER_PROBES[id];
  assert.equal(spec.status, 404);
  assert.equal(spec.movedIn, '175acfad');
  assert.ok(typeof spec.why === 'string' && spec.why.length > 0);
  // the probe is the existing ops_admin GET of probe-set.json (the digest-pinned 66-probe set is not edited)
  const probe = probeOf(id);
  assert.equal(probe.family, 'admin'); assert.equal(probe.method, 'GET'); assert.equal(probe.path, '/api/v1/admin/audit-integrity/verify'); assert.equal(probe.auth, 'ops');
  // 404 (route absent) passes; every other answer is an expectation failure; a 500 is still counted as 5xx and a 200 is not accepted
  const ok = evaluateWidenedProbes([resultFor(id, 404)]);
  assert.equal(ok.expectationFailureCount, 0); assert.equal(ok.status4xx, 1); assert.equal(ok.status5xx, 0);
  for (const [status, is5xx] of [[200, 0], [401, 0], [403, 0], [500, 1]]) {
    const v = evaluateWidenedProbes([resultFor(id, status)]);
    assert.equal(v.expectationFailureCount, 1, `status ${status}`);
    assert.equal(v.expectationFailures[0].id, id);
    assert.equal(v.expectationFailures[0].expectedStatus, 404);
    assert.equal(v.expectationFailures[0].status, status);
    assert.equal(v.status5xx, is5xx, `5xx count for ${status}`);
  }
  // the expectation cannot silently disappear together with its probe
  const sans = CATALOGUE.filter((p) => p.id !== id);
  assert.ok(validateWidenedProbes(sans).some((e) => e.includes(id)));
  // the owner-served slot entries stay untouched: this move has no service-exclusion flag
  assert.equal(id in WIDENED_OWNER_SERVED_PROBES, false);
});

test('Q-143 group 8: under the declared view the EMPI slot unmounts EmpiModule, so admin-empi-sources and queue-empi-queue are owner-served 404 naming the empi slot flag', () => {
  // the slot and its flag are the app's own (Marketplace 705, P12-28-E E-1), read from source, not re-spelled
  const slotSource = readFileSync(join(API_ROOT, 'src', 'service-exclusions', 'empi.ts'), 'utf8');
  assert.match(slotSource, /EMPI_OWNER_FLAG = 'SERVICE_EXCLUSIONS_EMPI_OWNER'/);
  for (const id of ['admin-empi-sources', 'queue-empi-queue']) {
    const spec = WIDENED_OWNER_SERVED_PROBES[id];
    assert.ok(spec, `${id} has an owner-served expectation`);
    assert.equal(spec.status, 404, id); assert.equal(spec.slot, 'empi', id); assert.equal(spec.flag, 'SERVICE_EXCLUSIONS_EMPI_OWNER', id);
    assert.match(spec.why, /P12-28-E/, id);
    assert.equal(probeOf(id).method, 'GET');
    // 404 (route absent) passes; the pre-slot answers (200 served, 400 INVALID_INPUT from 42P01 on an owned-only database) and a 5xx fail the expectation
    assert.equal(evaluateWidenedProbes([resultFor(id, 404)]).expectationFailureCount, 0, id);
    for (const status of [200, 400, 403, 500]) assert.equal(evaluateWidenedProbes([resultFor(id, status)]).expectationFailureCount, 1, `${id} ${status}`);
    assert.ok(validateWidenedProbes(CATALOGUE.filter((p) => p.id !== id)).some((e) => e.includes(id)), `${id} expectation cannot disappear with its probe`);
  }
  assert.equal(probeOf('admin-empi-sources').path, '/api/v1/admin/empi/sources');
  assert.equal(probeOf('queue-empi-queue').path, '/api/v1/admin/empi/queue');
  assert.doesNotMatch(probeOf('queue-empi-queue').why, /still mounted/);
  // the identity governance queue stays on the marketplace role (OrganizationRegistryModule is shared, no slot): it gets no owner-served expectation
  assert.equal('queue-identity-governance-queues' in WIDENED_OWNER_SERVED_PROBES, false);
  assert.match(probeOf('queue-identity-governance-queues').why, /PATIENT_CONFLICT_COUNT/);
});

test('owner-served expectations name a real slot: each slot file exists under apps/api/src/service-exclusions and declares exactly the flag of the expectation', () => {
  for (const [id, spec] of Object.entries(WIDENED_OWNER_SERVED_PROBES)) {
    const file = join(API_ROOT, 'src', 'service-exclusions', `${spec.slot}.ts`);
    assert.ok(existsSync(file), `${id}: slot file ${spec.slot}.ts`);
    assert.ok(readFileSync(file, 'utf8').includes(`'${spec.flag}'`), `${id}: ${spec.slot}.ts declares ${spec.flag}`);
  }
});

test('B-2 degraded-ok: only the two typed 503 degrade answers count in their own counter; wrong code, port, reason, retryable or a 200 fail', () => {
  assert.deepEqual(Object.keys(WIDENED_DEGRADED_OK_PROBES).sort(), ['admin-kiorly-markets', 'worker-seo-automation-run']);
  const worker = WIDENED_DEGRADED_OK_PROBES['worker-seo-automation-run'];
  const markets = WIDENED_DEGRADED_OK_PROBES['admin-kiorly-markets'];
  assert.equal(worker.status, 503); assert.equal(worker.code, 'OWNER_PORT_UNAVAILABLE'); assert.equal(worker.port, 'owner-provider-directory-reads');
  assert.ok(worker.reasons.includes('PORT_NETWORK'));
  assert.equal(markets.status, 503); assert.equal(markets.code, 'CLINIC_UNAVAILABLE'); assert.equal(markets.retryable, true);
  const good = [
    resultFor('worker-seo-automation-run', 503, { response: { code: 'OWNER_PORT_UNAVAILABLE', port: 'owner-provider-directory-reads', reason: 'PORT_NETWORK' } }),
    resultFor('admin-kiorly-markets', 503, { response: { code: 'CLINIC_UNAVAILABLE', retryable: true } }),
  ];
  const v = evaluateWidenedProbes(good);
  assert.equal(v.degradedOk, 2); assert.equal(v.status5xx, 0); assert.equal(v.expectationFailureCount, 0); assert.equal(v.noAnswer, 0);
  assert.deepEqual(v.degradedOkProbes.map((p) => p.id).sort(), ['admin-kiorly-markets', 'worker-seo-automation-run']);
  assert.equal(v.byFamily.workers.degradedOk, 1); assert.equal(v.byFamily.admin.degradedOk, 1);
  assert.equal(v.byFamily.workers.status5xx, 0); assert.equal(v.byFamily.admin.status5xx, 0);
  assert.equal(matchesDegradedOk(good[0], worker), true);
  assert.equal(matchesDegradedOk(good[1], markets), true);
  const badVariants = [
    ['worker wrong code', resultFor('worker-seo-automation-run', 503, { response: { code: 'CLINIC_UNAVAILABLE', port: 'owner-provider-directory-reads', reason: 'PORT_NETWORK' } })],
    ['worker wrong port', resultFor('worker-seo-automation-run', 503, { response: { code: 'OWNER_PORT_UNAVAILABLE', port: 'owner-pay-reads', reason: 'PORT_NETWORK' } })],
    ['worker wrong reason', resultFor('worker-seo-automation-run', 503, { response: { code: 'OWNER_PORT_UNAVAILABLE', port: 'owner-provider-directory-reads', reason: 'PORT_NOT_CONFIGURED' } })],
    ['worker without response fields', resultFor('worker-seo-automation-run', 503)],
    ['markets not retryable', resultFor('admin-kiorly-markets', 503, { response: { code: 'CLINIC_UNAVAILABLE' } })],
    ['markets wrong code', resultFor('admin-kiorly-markets', 503, { response: { code: 'OWNER_PORT_UNAVAILABLE', retryable: true } })],
    ['markets 200', resultFor('admin-kiorly-markets', 200)],
  ];
  for (const [label, r] of badVariants) {
    const x = evaluateWidenedProbes([r]);
    assert.equal(x.degradedOk, 0, label);
    assert.equal(x.expectationFailureCount, 1, label);
    if (r.status === 503) { assert.equal(x.status5xx, 1, label); assert.equal(x.byFamily[r.family].status5xx, 1, label); }
    else assert.equal(x.status5xx, 0, label);
  }
  // a degraded-ok expectation cannot silently disappear together with its probe
  const sansWorker = CATALOGUE.filter((p) => p.id !== 'worker-seo-automation-run');
  assert.ok(validateWidenedProbes(sansWorker).some((e) => /worker-seo-automation-run/.test(e)));
});

test('B-2 criterion: widened checks are added only when widened results are supplied and never weakened by a quiet baseline', () => {
  const base = { missingRelationCount: 0, booted: true, healthOk: true, ownedTablesMissing: 0, ownedTablesExtra: 0, routes5xx: 0, routeExpectationMismatches: 0, postgresLogRead: true, routeTotal: 19 };
  assert.equal(evaluateCriterion(base).met, true);
  assert.deepEqual(Object.keys(evaluateCriterion(base).checks).filter((k) => /widened/.test(k)), []);
  const withWidened = { ...base, widened: { total: 45, sent: 45, status5xx: 0, noAnswer: 0, familiesCovered: 4, familiesTotal: 4, expectationFailures: 0 } };
  const ok = evaluateCriterion(withWidened);
  assert.equal(ok.met, true);
  assert.deepEqual(Object.keys(ok.checks).filter((k) => /widened/.test(k)).sort(), ['widenedFamiliesExercised', 'widenedProbeExpectations', 'widenedProbesNoAnswer', 'widenedProbesSent', 'widenedProbesWith5xx']);
  for (const [mut, key] of [[{ status5xx: 1 }, 'widenedProbesWith5xx'], [{ noAnswer: 1 }, 'widenedProbesNoAnswer'], [{ sent: 44 }, 'widenedProbesSent'], [{ familiesCovered: 3 }, 'widenedFamiliesExercised'], [{ expectationFailures: 1 }, 'widenedProbeExpectations']]) {
    const r = evaluateCriterion({ ...withWidened, widened: { ...withWidened.widened, ...mut } });
    assert.equal(r.met, false, key);
    assert.equal(r.checks[key].ok, false, key);
  }
  // a missing expectation-failure count is not met (no silent default to pass)
  const { expectationFailures: _omit, ...noExpectation } = withWidened.widened;
  const missing = evaluateCriterion({ ...withWidened, widened: noExpectation });
  assert.equal(missing.met, false);
  assert.equal(missing.checks.widenedProbeExpectations.ok, false);
  const five = evaluateCriterion({ ...withWidened, widened: { ...withWidened.widened, status5xx: 1 } });
  assert.equal(five.checks.routesWith5xx.ok, true, 'the baseline 19-route check stays independent');
  assert.equal(five.checks.widenedProbesWith5xx.of, 45);
});

test('B-2 default mode: the 19-route run starts no JWKS server, calls no widened probe and keeps the old report shape', skipWiring, async () => {
  const w = fakeWorld();
  const { code, report } = await runMain(w);
  assert.equal(code, 0);
  assert.equal(report.criterion.met, true);
  assert.equal(report.widened, undefined);
  assert.equal(w.calls.jwks, undefined);
  assert.ok(w.calls.requests.every((r) => ROUTES.includes(r.path)), 'only the 19 baseline routes were called');
  assert.equal('OIDC_ISSUER' in w.calls.childEnv, false);
  assert.equal('KIORLY_WEBHOOK_SECRET' in w.calls.childEnv, false);
  assert.equal('SERVICE_EXCLUSIONS_DECLARED' in w.calls.childEnv, false, 'the default run must keep every exclusion slot OFF');
  assert.equal(report.routes.find((r) => r.path === '/api/v1/control/v1/flags/snapshot').status, 404);
  assert.equal(report.routes.find((r) => r.path === '/api/v1/reference/v1/catalogues').status, 401, 'default mode keeps the guarded reference feed expectation');
});

test('B-2 widened wiring: all four families are sent, signed webhooks verify with the scratch secret, tokens stay in memory and the JWKS closes', skipWiring, async () => {
  const w = fakeWorld();
  const { code, report, raw } = await runMain(w, ['--widened']);
  const all = widenedCatalogue(readProbeSet());
  assert.equal(code, 0);
  assert.equal(report.criterion.met, true);
  assert.equal(report.widened.enabled, true);
  assert.deepEqual([...report.widened.families].sort(), [...WIDENED_FAMILIES].sort());
  assert.equal(report.widened.probes.length, all.length);
  assert.equal(report.widenedSummary.total, all.length);
  assert.equal(report.widenedSummary.sent, all.length);
  assert.equal(report.widenedSummary.familiesCovered, 4);
  for (const fam of WIDENED_FAMILIES) assert.equal(report.widenedSummary.byFamily[fam].probes, all.filter((p) => p.family === fam).length);
  assert.equal(report.criterion.checks.widenedProbesWith5xx.of, all.length);
  assert.equal(w.calls.jwksClosed, true);
  assert.ok(w.calls.jwks && Array.isArray(w.calls.jwks.keys) && w.calls.jwks.keys.length === 1);
  // child env carries only the local JWKS origin and a fresh random scratch webhook secret
  const env = w.calls.childEnv;
  assert.equal(env.OIDC_ISSUER, 'http://127.0.0.1:5001');
  assert.equal(env.OIDC_AUDIENCE, 'kiorly-api');
  assert.match(env.KIORLY_WEBHOOK_SECRET, /^[0-9a-f]{48}$/);
  // widened runs boot the declared view: every exclusion slot applies (owner-served modules are unmounted on the marketplace role)
  assert.equal(env.SERVICE_EXCLUSIONS_DECLARED, 'true');
  assert.equal(report.widened.composition, 'declared view: SERVICE_EXCLUSIONS_DECLARED=true');
  // baseline routes under the declared view: the snapshot and the reference feed are owner-served 404, everything else meets its expectation
  assert.equal(report.routes.find((r) => r.path === '/api/v1/control/v1/flags/snapshot').status, 404);
  assert.equal(report.routes.find((r) => r.path === '/api/v1/reference/v1/catalogues').status, 404);
  assert.equal(report.routesSummary.expectationMismatches.length, 0);
  // the 10 owner-served probes and the moved-to-owner audit-chain probe answer 404 and meet their expectation; the two remote-owner probes are accepted only as typed 503 degraded-ok, apart from 5xx
  assert.equal(report.widenedSummary.status5xx, 0);
  assert.equal(report.widenedSummary.degradedOk, 2);
  assert.equal(report.widenedSummary.expectationFailureCount, 0);
  assert.equal(report.widenedSummary.byFamily.admin.degradedOk, 1);
  assert.equal(report.widenedSummary.byFamily.workers.degradedOk, 1);
  assert.equal(report.widenedSummary.byFamily.admin.status4xx, 8);
  assert.equal(report.widenedSummary.byFamily.queues.status4xx, 3);
  assert.deepEqual(report.widenedSummary.degradedOkProbes.map((p) => p.id).sort(), ['admin-kiorly-markets', 'worker-seo-automation-run']);
  assert.deepEqual(report.widenedSummary.degradedOkProbes.map((p) => p.code).sort(), ['CLINIC_UNAVAILABLE', 'OWNER_PORT_UNAVAILABLE']);
  for (const id of Object.keys(WIDENED_OWNER_SERVED_PROBES)) assert.equal(report.widened.probes.find((p) => p.id === id).status, 404, id);
  assert.equal(report.widened.probes.find((p) => p.id === 'admin-audit-integrity-verify').status, 404);
  assert.equal(report.criterion.checks.widenedProbeExpectations.ok, true);
  assert.equal(report.criterion.checks.widenedProbeExpectations.value, 0);
  assert.equal(report.widened.probes.find((p) => p.id === 'worker-seo-automation-run').degradedOk, true);
  assert.deepEqual(report.widened.probes.find((p) => p.id === 'worker-seo-automation-run').response, { code: 'OWNER_PORT_UNAVAILABLE', port: 'owner-provider-directory-reads', reason: 'PORT_NETWORK' });
  assert.equal(report.widened.probes.find((p) => p.id === 'admin-kiorly-markets').degradedOk, true);
  assert.deepEqual(report.widened.probes.find((p) => p.id === 'admin-kiorly-markets').response, { code: 'CLINIC_UNAVAILABLE', retryable: true });
  const reqs = w.calls.requests;
  // admin: bearer token on every admin-family request, never an anonymous admin call
  const adminPaths = new Set(all.filter((p) => p.family === 'admin').map((p) => p.path));
  const adminReqs = reqs.filter((r) => adminPaths.has(r.path));
  assert.ok(adminReqs.length >= adminPaths.size);
  assert.ok(adminReqs.every((r) => /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(r.headers.authorization ?? '')));
  // workers: run-now job triggers are POSTs with a bearer token and a JSON body
  const workerReq = reqs.find((r) => r.method === 'POST' && r.path === '/api/v1/admin/growth/fraud/jobs/run');
  assert.ok(workerReq && /^Bearer /.test(workerReq.headers.authorization ?? '') && workerReq.body === '{}');
  // queues: replay POST uses the super_admin bearer and the synthetic body; reads are GET
  const replay = reqs.find((r) => r.method === 'POST' && r.path === '/api/v1/webhooks/inbox/replay');
  assert.ok(replay && /^Bearer /.test(replay.headers.authorization ?? ''));
  assert.deepEqual(JSON.parse(replay.body), { scope: 'kiorly', eventIds: ['b2-probe-nonexistent-event'], reason: 'AH-C2 B-2 scratch probe: replay a synthetic nonexistent event id' });
  // webhooks: signed requests verify with the scratch secret; unsigned control carries no signature
  const webhookReqs = reqs.filter((r) => r.path === '/api/v1/webhooks/kiorly');
  const signed = webhookReqs.filter((r) => r.headers['x-kiorly-signature']);
  const unsigned = webhookReqs.filter((r) => !r.headers['x-kiorly-signature']);
  assert.equal(unsigned.length, 1); assert.equal(unsigned[0].body, '{}');
  assert.equal(signed.length, all.filter((p) => p.family === 'webhooks' && p.sign === true).length);
  for (const r of signed) {
    const ts = r.headers['x-kiorly-timestamp'];
    assert.match(ts, /^\d+$/);
    const want = 'sha256=' + createHmac('sha256', env.KIORLY_WEBHOOK_SECRET).update(`${ts}.${r.body}`).digest('hex');
    assert.equal(r.headers['x-kiorly-signature'], want);
    const event = JSON.parse(r.body);
    assert.ok(event.eventId && event.type && event.occurredAt);
    assert.ok(!r.headers.authorization, 'inbound webhooks use signature auth, not bearer');
  }
  // nothing secret or bearer-like is written to the report
  assert.ok(!raw.includes(env.KIORLY_WEBHOOK_SECRET));
  assert.ok(!raw.includes('Bearer '));
  for (const r of reqs.filter((x) => x.headers.authorization)) assert.ok(!raw.includes(r.headers.authorization.slice(7)), 'a token was written to the report');
  assert.ok(!JSON.stringify(report).includes(env.SEPARATION_PORT_SECRET ?? '\u0000'));
});

test('B-2 widened wiring: a widened 5xx without any relation error fails the criterion, is counted apart from the baseline 19 and is named', skipWiring, async () => {
  const w = fakeWorld({ statuses: { 'POST /api/v1/admin/growth/fraud/jobs/run': 500 }, bodies: { 'POST /api/v1/admin/growth/fraud/jobs/run': '{"message":"Internal server error"}' } });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.met, false);
  assert.equal(report.missingRelations.count, 0, 'no relation error was present');
  assert.equal(report.criterion.checks.routesWith5xx.ok, true, 'baseline 19 routes unchanged');
  assert.equal(report.criterion.checks.routesWith5xx.of, 19);
  assert.equal(report.criterion.checks.widenedProbesWith5xx.ok, false);
  assert.equal(report.criterion.checks.widenedProbesWith5xx.value, 1);
  assert.equal(report.criterion.checks.widenedProbesWith5xx.of, widenedTotal());
  assert.deepEqual(report.widenedSummary.status5xxProbes.map((p) => p.id), ['worker-fraud-job']);
  assert.equal(report.widened.probes.find((p) => p.id === 'worker-fraud-job').status, 500);
  assert.match(w.out.join('\n'), /widened probes: \d+ of \d+ sent, 1 with 5xx/);
});

test('B-2 widened wiring: an ops probe walks the whole role ladder on 403, records attempts and never leaks a token', skipWiring, async () => {
  const w = fakeWorld({ statuses: { 'GET /api/v1/admin/channels': 403 } });
  const { code, report, raw } = await runMain(w, ['--widened']);
  assert.equal(code, 0, 'a 403 is a guard answer, not a 5xx');
  const p = report.widened.probes.find((x) => x.id === 'admin-channels');
  assert.equal(p.status, 403);
  assert.deepEqual(p.attempts, [403, 403, 403, 403, 403]);
  assert.equal(p.rung, 'super_admin');
  const callsForProbe = w.calls.requests.filter((r) => r.path === '/api/v1/admin/channels');
  assert.equal(callsForProbe.length, 5);
  assert.equal(new Set(callsForProbe.map((r) => r.headers.authorization)).size, 5, 'each rung uses its own minted token');
  for (const r of callsForProbe) assert.ok(!raw.includes(r.headers.authorization.slice(7)), 'a token was written to the report');
  // a probe that is allowed on the first rung stops after one attempt
  const firstRung = report.widened.probes.find((x) => x.id === 'admin-passport-v2-hub-contracts');
  assert.deepEqual(firstRung.attempts, [200]);
  assert.equal(report.criterion.checks.widenedProbeExpectations.ok, true, 'a 403 on a probe without an owner-served expectation is not an expectation failure');
});

test('B-2 widened wiring: a probe with no answer fails the widened NoAnswer check and the unreadable PG log stays UNVERIFIED (exit 3)', skipWiring, async () => {
  const w = fakeWorld({ pgLogThrows: true });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 3);
  assert.equal(report.criterion.met, false);
  assert.equal(report.criterion.checks.postgresLogRead.ok, false);
  assert.equal(report.postgresLog.read, false);
  assert.ok(report.labels.includes('UNVERIFIED'));
  assert.equal(w.calls.jwksClosed, true);
});

test('B-2 widened wiring: no-answer probe is counted and exits 1 when the log is readable', skipWiring, async () => {
  const w = fakeWorld();
  const inner = w.deps.fetch;
  w.deps.fetch = async (url, init) => { if (String(url).endsWith('/api/v1/admin/policy')) throw new Error('socket hang up'); return inner(url, init); };
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.checks.widenedProbesNoAnswer.ok, false);
  assert.equal(report.criterion.checks.widenedProbesNoAnswer.value, 1, 'one probe reported without an answer');
  const p = report.widened.probes.find((x) => x.id === 'admin-policy');
  assert.equal(p.status, 'ERR Error');
  assert.equal(report.widenedSummary.noAnswerProbes.length, 1);
});

test('V22.5 B-2 widened wiring: an owner-served probe answering 200 fails the expectation (exit 1); a 404 is the only accepted answer', skipWiring, async () => {
  const w = fakeWorld({ statuses: { 'GET /api/v1/admin/policy': 200 }, bodies: { 'GET /api/v1/admin/policy': '{"ok":true}' } });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.met, false);
  assert.equal(report.criterion.checks.widenedProbeExpectations.ok, false);
  assert.equal(report.criterion.checks.widenedProbeExpectations.value, 1);
  assert.equal(report.criterion.checks.widenedProbesWith5xx.ok, true, 'a wrong 2xx is still not a 5xx');
  assert.deepEqual(report.widenedSummary.expectationFailures.map((e) => [e.id, e.expectedStatus, e.status]), [['admin-policy', 404, 200]]);
  assert.equal(report.widenedSummary.status4xx, 10, 'the other 10 owner-served or moved-to-owner probes still answer 404');
});

test('Q-030 widened wiring: admin-audit-integrity-verify answers 404 in the declared view; a 200 fails the expectation (exit 1)', skipWiring, async () => {
  const good = await runMain(fakeWorld(), ['--widened']);
  assert.equal(good.code, 0);
  const p = good.report.widened.probes.find((x) => x.id === 'admin-audit-integrity-verify');
  assert.equal(p.status, 404);
  assert.equal(good.report.widenedSummary.expectationFailureCount, 0);
  const w = fakeWorld({ statuses: { 'GET /api/v1/admin/audit-integrity/verify': 200 }, bodies: { 'GET /api/v1/admin/audit-integrity/verify': '{"ok":true}' } });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.met, false);
  assert.equal(report.criterion.checks.widenedProbeExpectations.ok, false);
  assert.equal(report.criterion.checks.widenedProbeExpectations.value, 1);
  assert.deepEqual(report.widenedSummary.expectationFailures.map((e) => [e.id, e.expectedStatus, e.status]), [['admin-audit-integrity-verify', 404, 200]]);
});

test('V22.5 B-2 widened wiring: typed 503 degrade answers are degraded-ok (exit 0); a 503 with another code still fails and stays a 5xx', skipWiring, async () => {
  const good = await runMain(fakeWorld(), ['--widened']);
  assert.equal(good.code, 0);
  assert.equal(good.report.widenedSummary.degradedOk, 2);
  assert.equal(good.report.widenedSummary.status5xx, 0);
  assert.equal(good.report.criterion.checks.widenedProbesWith5xx.ok, true);
  const w = fakeWorld({ statuses: { 'POST /api/v1/admin/growth/seo-automation/run': 503 }, bodies: { 'POST /api/v1/admin/growth/seo-automation/run': '{"code":"CLINIC_UNAVAILABLE","message":"wrong typed answer"}' } });
  const bad = await runMain(w, ['--widened']);
  assert.equal(bad.code, 1);
  assert.equal(bad.report.criterion.met, false);
  assert.equal(bad.report.widenedSummary.degradedOk, 1, 'only the Clinic one is accepted');
  assert.equal(bad.report.widenedSummary.status5xx, 1);
  assert.deepEqual(bad.report.widenedSummary.status5xxProbes.map((p) => p.id), ['worker-seo-automation-run']);
  assert.deepEqual(bad.report.widenedSummary.expectationFailures.map((e) => e.id), ['worker-seo-automation-run']);
  assert.equal(bad.report.criterion.checks.widenedProbesWith5xx.ok, false);
  assert.equal(bad.report.criterion.checks.widenedProbeExpectations.ok, false);
});

test('42P01 at HTTP 400: a widened probe answering 400 with a raw-query 42P01 body counts the missing relation and fails the criterion, not hidden by the status', skipWiring, async () => {
  const body = JSON.stringify({ code: 'INVALID_INPUT', message: 'A value is malformed or out of range', detail: 'Raw query failed. Code: `42P01`. Message: `ERROR: relation "PaymentIntent" does not exist`' });
  const w = fakeWorld({ statuses: { 'POST /api/v1/admin/growth/credit/reconcile/run': 400 }, bodies: { 'POST /api/v1/admin/growth/credit/reconcile/run': body } });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.met, false);
  assert.equal(report.criterion.checks.missingRelationCount.ok, false);
  assert.equal(report.criterion.checks.missingRelationCount.value, 1);
  assert.equal(report.missingRelations.count, 1);
  assert.equal(report.missingRelations.relations[0].relation, 'PaymentIntent');
  assert.equal(report.missingRelations.relations[0].classification, 'non-owned (PLATFORM)');
  const p = report.widened.probes.find((x) => x.id === 'worker-rewards-reconcile');
  assert.equal(p.status, 400);
  assert.equal(p.missingObjectInBody, true);
  assert.equal(report.widenedSummary.status5xx, 0, 'the HTTP status is 400, the relation is still counted');
  assert.equal(report.widenedSummary.expectationFailureCount, 0);
});

test('42P01 at HTTP 400: the app-log client-fault warning with the raw-query relation counts even when the response body is the generic 400', skipWiring, async () => {
  const appLog = '[Nest] 72019  - 12/28/2026, 12:00:00 AM     WARN [http] client fault mapped to 400: Raw query failed. Code: `42P01`. Message: `ERROR: relation "EmpiVerifierSource" does not exist`\n';
  const w = fakeWorld({ statuses: { 'GET /api/v1/admin/empi/sources': 400 }, bodies: { 'GET /api/v1/admin/empi/sources': '{"code":"INVALID_INPUT","message":"A value is malformed or out of range"}' }, appLog });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.checks.missingRelationCount.ok, false);
  assert.deepEqual(report.missingRelations.relations.map((r) => r.relation), ['EmpiVerifierSource']);
  assert.ok(report.missingRelations.relations[0].sources.includes('app-log'));
  assert.equal(report.widened.probes.find((x) => x.id === 'admin-empi-sources').status, 400);
  assert.equal(report.widenedSummary.status5xx, 0);
});

test('42P01 at HTTP 400: a truncated warning that names only the SQLSTATE is still counted as a missing relation (never dropped)', skipWiring, async () => {
  const appLog = '[Nest] 72019  - 12/28/2026, 12:00:00 AM     WARN [http] client fault mapped to 400: Raw query failed. Code: `42P01`. Message: `ERROR: permiss\n';
  const w = fakeWorld({ statuses: { 'POST /api/v1/admin/growth/rewards/housekeeping/run': 400 }, bodies: { 'POST /api/v1/admin/growth/rewards/housekeeping/run': '{"code":"INVALID_INPUT","message":"A value is malformed or out of range"}' }, appLog });
  const { code, report } = await runMain(w, ['--widened']);
  assert.equal(code, 1);
  assert.equal(report.criterion.checks.missingRelationCount.ok, false);
  assert.equal(report.missingRelations.count, 1);
  assert.equal(report.missingRelations.relations[0].relation, '42P01');
  assert.equal(report.missingRelations.relations[0].owner, null);
  assert.match(report.missingRelations.relations[0].classification, /unknown to the manifest/);
});

test('V22.5 B-2 pay-owner remote: --pay-owner-remote is opt-in and passes PAY_OWNER_PORT_REMOTE=true + SEPARATION_PEER_SHARED_URL into the widened childEnv only; default childEnv unchanged', skipWiring, async () => {
  const peerEnv = { PATH: '/usr/bin', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:5998', PAY_OWNER_PORT_REMOTE: 'false' };
  // default 19-route run: caller env never reaches childEnv, even with the peer URL present
  const d = fakeWorld();
  const dres = await runMain(d, [], peerEnv);
  assert.equal(dres.code, 0);
  assert.equal('PAY_OWNER_PORT_REMOTE' in d.calls.childEnv, false);
  assert.equal('SEPARATION_PEER_SHARED_URL' in d.calls.childEnv, false);
  // widened run without the flag: still not passed through
  const w0 = fakeWorld();
  const w0res = await runMain(w0, ['--widened'], peerEnv);
  assert.equal(w0res.code, 0);
  assert.equal(w0res.report.widened.payOwnerRemote, false);
  assert.equal('PAY_OWNER_PORT_REMOTE' in w0.calls.childEnv, false);
  assert.equal('SEPARATION_PEER_SHARED_URL' in w0.calls.childEnv, false);
  // widened + flag: exactly these two variables are added; the provider peer stays the scratch closed port and the allow-list shape is unchanged
  const w1 = fakeWorld();
  const r1 = await runMain(w1, ['--widened', '--pay-owner-remote'], peerEnv);
  assert.equal(r1.code, 0);
  assert.equal(r1.report.widened.payOwnerRemote, true);
  assert.equal(w1.calls.childEnv.PAY_OWNER_PORT_REMOTE, 'true');
  assert.equal(w1.calls.childEnv.SEPARATION_PEER_SHARED_URL, 'http://127.0.0.1:5998');
  assert.equal(w1.calls.childEnv.SEPARATION_PEER_PROVIDER_URL, 'http://127.0.0.1:9');
  assert.deepEqual(Object.keys(w1.calls.childEnv).sort(), [...Object.keys(w0.calls.childEnv), 'PAY_OWNER_PORT_REMOTE', 'SEPARATION_PEER_SHARED_URL'].sort(), 'the flag adds exactly the two opt-in keys to the widened allow-list');
  assert.equal(r1.report.criterion.met, true);
  // the flag without --widened, without a peer URL, or with a non-loopback peer URL is refused before anything runs
  await assert.rejects(() => runMain(fakeWorld(), ['--pay-owner-remote'], peerEnv), /requires --widened/);
  const w2 = fakeWorld();
  await assert.rejects(() => runMain(w2, ['--widened', '--pay-owner-remote'], { PATH: '/usr/bin' }), /SEPARATION_PEER_SHARED_URL/);
  assert.equal(w2.calls.requests.length, 0);
  for (const bad of ['https://127.0.0.1:5998', 'http://10.0.0.5:5998', 'http://peer.example.com', 'not a url']) {
    await assert.rejects(() => runMain(fakeWorld(), ['--widened', '--pay-owner-remote'], { PATH: '/usr/bin', SEPARATION_PEER_SHARED_URL: bad }), /refused/);
  }
});

// ---------------------------------------------------------------- Q-335: widened-only --pay-admin-owner-remote opt-in (build plan T-36 to T-38)
const PAY_ADMIN_IDS = ['admin-commissions-marketplace', 'admin-payments-settings', 'queue-pay-webhook-inbox-list', 'worker-pay-webhook-inbox-drain'];
const PAY_ADMIN_TYPED_503 = { code: 'PAY_ADMIN_OWNER_UNAVAILABLE', port: 'pay-admin-owner', reason: 'PAY_ADMIN_OWNER_DOWN', retryable: true };
const SECRET_SHAPE = /^[0-9a-f]{48}$/;
/** The child env as JSON in insertion order, with the two per-run random scratch secrets replaced by their checked shape: equal strings mean byte-identical maps apart from fresh randomness. */
function childEnvBytes(childEnv) {
  const out = {};
  for (const [k, v] of Object.entries(childEnv)) {
    if (k === 'SEPARATION_PORT_SECRET' || k === 'KIORLY_WEBHOOK_SECRET') { assert.match(v, SECRET_SHAPE, k); out[k] = '<random 48 hex>'; } else out[k] = v;
  }
  return JSON.stringify(out);
}
const PINNED_DEFAULT_CHILD_ENV = JSON.stringify({ PATH: '/usr/bin', HOME: '/home/synthetic', NODE_ENV: 'development', DATABASE_URL: 'postgresql://postgres:x@127.0.0.1:5999/owned?schema=public', PORT: '4999', KIORLY_SERVICE_ROLE: 'marketplace', SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:9', SEPARATION_PORT_SECRET: '<random 48 hex>' });
const PINNED_WIDENED_CHILD_ENV = JSON.stringify({ ...JSON.parse(PINNED_DEFAULT_CHILD_ENV), OIDC_ISSUER: 'http://127.0.0.1:5001', OIDC_AUDIENCE: 'kiorly-api', KIORLY_WEBHOOK_SECRET: '<random 48 hex>', SERVICE_EXCLUSIONS_DECLARED: 'true' });

test('Q-335 T-37/T-38: the pay-admin-owner degraded-ok table names exactly the 4 group 4/5 probes with the exact typed 503, apart from the always-on table', () => {
  const table = harness.WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES;
  assert.ok(table && Object.isFrozen(table), 'exported and frozen');
  assert.deepEqual(Object.keys(table).sort(), PAY_ADMIN_IDS);
  for (const id of PAY_ADMIN_IDS) {
    const s = table[id];
    assert.ok(Object.isFrozen(s), id);
    assert.equal(s.status, 503, id); assert.equal(s.code, 'PAY_ADMIN_OWNER_UNAVAILABLE', id); assert.equal(s.port, 'pay-admin-owner', id); assert.equal(s.retryable, true, id);
    assert.deepEqual([...s.reasons], ['PAY_ADMIN_OWNER_DOWN'], id);
    assert.ok(s.why, id);
    assert.equal(WIDENED_DEGRADED_OK_PROBES[id], undefined, `${id} is not in the always-on degraded-ok table`);
    assert.equal(WIDENED_OWNER_SERVED_PROBES[id], undefined, id); assert.equal(WIDENED_MOVED_TO_OWNER_PROBES[id], undefined, id);
  }
  // the always-on table is unchanged: still exactly the two probes of group 11
  assert.deepEqual(Object.keys(WIDENED_DEGRADED_OK_PROBES).sort(), ['admin-kiorly-markets', 'worker-seo-automation-run']);
  // T-38: the two admin-family ids come from probe-set.json (ops_admin GETs), the other two are fixed workers/queues probes
  assert.equal(probeOf('admin-payments-settings').family, 'admin'); assert.equal(probeOf('admin-commissions-marketplace').family, 'admin');
  assert.equal(probeOf('worker-pay-webhook-inbox-drain').family, 'workers'); assert.equal(probeOf('queue-pay-webhook-inbox-list').family, 'queues');
  assert.deepEqual(validateWidenedProbes(CATALOGUE), []);
  // an expectation can never silently disappear with its probe
  for (const id of PAY_ADMIN_IDS) assert.ok(validateWidenedProbes(CATALOGUE.filter((p) => p.id !== id)).some((e) => e.includes(`pay-admin-owner degraded-ok expectation names missing probe ${id}`)), id);
});

test('Q-335 T-37: without the opt-in the 4 probes keep their old outcome; with it only the exact typed 503 is degraded-ok and every other answer fails', () => {
  const typed = (id) => resultFor(id, 503, { response: { ...PAY_ADMIN_TYPED_503 } });
  // default: a 500 stays a plain 5xx with no expectation, exactly as before; a typed 503 is NOT degraded-ok
  const d500 = evaluateWidenedProbes(PAY_ADMIN_IDS.map((id) => resultFor(id, 500)));
  assert.equal(d500.status5xx, 4); assert.equal(d500.degradedOk, 0); assert.equal(d500.expectationFailureCount, 0);
  const d503 = evaluateWidenedProbes(PAY_ADMIN_IDS.map(typed));
  assert.equal(d503.status5xx, 4); assert.equal(d503.degradedOk, 0); assert.equal(d503.expectationFailureCount, 0);
  assert.deepEqual(evaluateWidenedProbes(PAY_ADMIN_IDS.map(typed), { payAdminOwnerRemote: false }), d503);
  // opt-in: the exact typed 503 counts apart from 5xx
  const ok = evaluateWidenedProbes(PAY_ADMIN_IDS.map(typed), { payAdminOwnerRemote: true });
  assert.equal(ok.degradedOk, 4); assert.equal(ok.status5xx, 0); assert.equal(ok.expectationFailureCount, 0);
  assert.deepEqual(ok.degradedOkProbes.map((p) => p.id).sort(), PAY_ADMIN_IDS);
  assert.ok(ok.degradedOkProbes.every((p) => p.code === 'PAY_ADMIN_OWNER_UNAVAILABLE'));
  for (const id of PAY_ADMIN_IDS) assert.equal(matchesDegradedOk(typed(id), harness.WIDENED_PAY_ADMIN_OWNER_DEGRADED_OK_PROBES[id]), true, id);
  // the always-on probes keep their verdict in opt-in mode
  const keep = evaluateWidenedProbes([resultFor('worker-seo-automation-run', 503, { response: { code: 'OWNER_PORT_UNAVAILABLE', port: 'owner-provider-directory-reads', reason: 'PORT_NETWORK' } }), resultFor('admin-kiorly-markets', 503, { response: { code: 'CLINIC_UNAVAILABLE', retryable: true } })], { payAdminOwnerRemote: true });
  assert.equal(keep.degradedOk, 2); assert.equal(keep.expectationFailureCount, 0);
  const bad = [
    ['500', (id) => resultFor(id, 500)],
    ['wrong code', (id) => resultFor(id, 503, { response: { ...PAY_ADMIN_TYPED_503, code: 'OWNER_PORT_UNAVAILABLE' } })],
    ['wrong port', (id) => resultFor(id, 503, { response: { ...PAY_ADMIN_TYPED_503, port: 'pay-owner' } })],
    ['wrong reason', (id) => resultFor(id, 503, { response: { ...PAY_ADMIN_TYPED_503, reason: 'PORT_NETWORK' } })],
    ['not retryable', (id) => resultFor(id, 503, { response: { ...PAY_ADMIN_TYPED_503, retryable: false } })],
    ['no response fields', (id) => resultFor(id, 503)],
    ['200', (id) => resultFor(id, 200)],
    ['no answer', (id) => resultFor(id, 'ERR TimeoutError')],
  ];
  for (const [label, mk] of bad) {
    for (const id of PAY_ADMIN_IDS) {
      const r = mk(id);
      const x = evaluateWidenedProbes([r], { payAdminOwnerRemote: true });
      assert.equal(x.degradedOk, 0, `${label} ${id}`);
      assert.equal(x.expectationFailureCount, 1, `${label} ${id}`);
      assert.equal(x.expectationFailures[0].expectedCode, 'PAY_ADMIN_OWNER_UNAVAILABLE', `${label} ${id}`);
      assert.equal(x.status5xx, typeof r.status === 'number' && r.status >= 500 ? 1 : 0, `${label} ${id}: a 5xx is still counted`);
    }
  }
});

test('Q-335 T-36: the default and widened child envs are byte-identical whatever pay-admin-owner variables the caller carries (env maps compared)', skipWiring, async () => {
  const clean = { PATH: '/usr/bin', HOME: '/home/synthetic' };
  const dirty = { ...clean, KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_SERVE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:5998', PAY_OWNER_PORT_REMOTE: 'true' };
  const envOf = async (args, callerEnv) => { const w = fakeWorld(); const r = await runMain(w, args, callerEnv); assert.equal(r.code, 0); return { bytes: childEnvBytes(w.calls.childEnv), report: r.report }; };
  const d0 = await envOf([], clean); const d1 = await envOf([], dirty);
  assert.equal(d0.bytes, PINNED_DEFAULT_CHILD_ENV, 'default childEnv is the pinned allow-list, key order included');
  assert.equal(d1.bytes, d0.bytes, 'caller pay-admin-owner variables never reach the default childEnv');
  const w0 = await envOf(['--widened'], clean); const w1 = await envOf(['--widened'], dirty);
  assert.equal(w0.bytes, PINNED_WIDENED_CHILD_ENV, 'widened childEnv is the pinned allow-list, key order included');
  assert.equal(w1.bytes, w0.bytes, 'caller pay-admin-owner variables never reach the widened childEnv without the opt-in');
  assert.equal(w0.report.widened.payAdminOwnerRemote, false);
  assert.equal(w0.report.widenedSummary.degradedOk, 2, 'without the opt-in the degraded-ok counter is unchanged');
  assert.equal(d0.report.widened, undefined, 'default report shape unchanged');
});

test('Q-335 T-36: --pay-admin-owner-remote (widened only) adds exactly KX_PAY_WEBHOOK_INBOX=true (Q-768 guard), SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE=true and a loopback SEPARATION_PEER_SHARED_URL; the pair secret is the existing scratch secret', skipWiring, async () => {
  const clean = { PATH: '/usr/bin', HOME: '/home/synthetic' };
  const pinned = JSON.parse(PINNED_WIDENED_CHILD_ENV);
  // no caller peer: the synthetic closed loopback peer (same discard port as the provider peer), so the owner is unreachable by design
  const a = fakeWorld(); const ra = await runMain(a, ['--widened', '--pay-admin-owner-remote'], { ...clean, SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'false' });
  assert.equal(childEnvBytes(a.calls.childEnv), JSON.stringify({ ...pinned, KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:9' }));
  assert.equal(a.calls.childEnv.KX_PAY_WEBHOOK_INBOX, 'true', 'Q-768: the caller-mode child must run with the durable inbox on (caller + inbox off refuses to boot)');
  assert.ok(a.calls.childEnv.SEPARATION_PORT_SECRET.length >= 32, 'pair secret satisfies the 32+ character boot check');
  assert.equal(ra.report.widened.payAdminOwnerRemote, true);
  assert.equal(ra.report.widened.payAdminOwnerPeer, 'synthetic closed loopback http://127.0.0.1:9');
  assert.equal(ra.report.widened.payOwnerRemote, false);
  // caller loopback peer: used as is
  const b = fakeWorld(); const rb = await runMain(b, ['--widened', '--pay-admin-owner-remote'], { ...clean, SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:5998' });
  assert.equal(childEnvBytes(b.calls.childEnv), JSON.stringify({ ...pinned, KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:5998' }));
  assert.equal(rb.report.widened.payAdminOwnerPeer, 'caller loopback SEPARATION_PEER_SHARED_URL');
  // both opt-ins: the two pay owner flags share the one caller peer; PAY_OWNER_PORT_REMOTE keeps its existing position
  const c = fakeWorld(); const rc = await runMain(c, ['--widened', '--pay-owner-remote', '--pay-admin-owner-remote'], { ...clean, SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:5998' });
  assert.equal(childEnvBytes(c.calls.childEnv), JSON.stringify({ ...pinned, PAY_OWNER_PORT_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: 'http://127.0.0.1:5998', KX_PAY_WEBHOOK_INBOX: 'true', SEPARATION_PORT_PAY_ADMIN_OWNER_REMOTE: 'true' }));
  assert.equal(rc.report.widened.payOwnerRemote, true); assert.equal(rc.report.widened.payAdminOwnerRemote, true);
  // nothing secret is written to the report
  assert.ok(!rb.raw.includes(b.calls.childEnv.SEPARATION_PORT_SECRET));
  // refused before anything runs: without --widened, or with a non-loopback caller peer
  const r0 = fakeWorld();
  await assert.rejects(() => runMain(r0, ['--pay-admin-owner-remote'], clean), /--pay-admin-owner-remote requires --widened/);
  assert.equal(r0.calls.requests.length, 0); assert.equal(r0.calls.childEnv, undefined);
  for (const bad of ['https://127.0.0.1:5998', 'http://10.0.0.5:5998', 'http://peer.example.com', 'not a url']) {
    const r = fakeWorld();
    await assert.rejects(() => runMain(r, ['--widened', '--pay-admin-owner-remote'], { ...clean, SEPARATION_PEER_SHARED_URL: bad }), /refused/, bad);
    assert.equal(r.calls.childEnv, undefined, bad);
  }
});

test('Q-335 T-37 wiring: with the opt-in the typed 503 of the 4 seams is degraded-ok (2 -> 6, exit 0); a 500 there fails the expectation; without the opt-in a 500 stays a plain 5xx', skipWiring, async () => {
  const good = await runMain(fakeWorld(), ['--widened', '--pay-admin-owner-remote']);
  assert.equal(good.code, 0);
  assert.equal(good.report.criterion.met, true);
  assert.equal(good.report.widenedSummary.degradedOk, 6);
  assert.equal(good.report.widenedSummary.status5xx, 0);
  assert.deepEqual(good.report.widenedSummary.degradedOkProbes.map((p) => p.id).sort(), [...PAY_ADMIN_IDS, 'admin-kiorly-markets', 'worker-seo-automation-run'].sort());
  for (const id of PAY_ADMIN_IDS) {
    const p = good.report.widened.probes.find((x) => x.id === id);
    assert.equal(p.degradedOk, true, id);
    assert.deepEqual(p.response, PAY_ADMIN_TYPED_503, id);
  }
  const fiveHundred = { statuses: {}, bodies: {} };
  for (const id of PAY_ADMIN_IDS) { const p = probeOf(id); fiveHundred.statuses[`${p.method} ${p.path}`] = 500; fiveHundred.bodies[`${p.method} ${p.path}`] = '{"code":"INTERNAL_ERROR","message":"Unexpected error"}'; }
  const bad = await runMain(fakeWorld(fiveHundred), ['--widened', '--pay-admin-owner-remote']);
  assert.equal(bad.code, 1);
  assert.equal(bad.report.widenedSummary.degradedOk, 2);
  assert.equal(bad.report.widenedSummary.status5xx, 4);
  assert.deepEqual(bad.report.widenedSummary.expectationFailures.map((e) => e.id).sort(), PAY_ADMIN_IDS);
  assert.equal(bad.report.criterion.checks.widenedProbeExpectations.ok, false);
  // without the opt-in the same 500s are counted exactly as before: 5xx, no expectation failure
  const plain = await runMain(fakeWorld(fiveHundred), ['--widened']);
  assert.equal(plain.code, 1);
  assert.equal(plain.report.widenedSummary.status5xx, 4);
  assert.equal(plain.report.widenedSummary.degradedOk, 2);
  assert.equal(plain.report.widenedSummary.expectationFailureCount, 0);
  assert.equal(plain.report.criterion.checks.widenedProbeExpectations.ok, true);
});

test('Q-030: EMPI queue and identity governance queue probes are in the queues family and valid', () => {
  for (const [id, path] of [['queue-empi-queue', '/api/v1/admin/empi/queue'], ['queue-identity-governance-queues', '/api/v1/identity/governance/queues']]) {
    const p = WIDENED_PROBES.find((q) => q.id === id);
    assert.ok(p, id);
    assert.equal(p.family, 'queues'); assert.equal(p.method, 'GET'); assert.equal(p.path, path); assert.equal(p.auth, 'ops'); assert.equal(p.body, undefined);
  }
  assert.deepEqual(validateWidenedProbes(widenedCatalogue(JSON.parse(readFileSync(join(REPO_ROOT, 'scripts', 'ah-c2', 'probe-set.json'), 'utf8')))), []);
});

test('Q-030: raw-SQL reach counts whole-word mentions only in files that call a raw query', () => {
  const rows = scanUnmanagedRawReach(['EmpiMaster', 'EmpiVerifierSource', 'EmpiAudit'], [
    { file: 'a.ts', text: 'await this.prisma.$queryRaw`SELECT * FROM "EmpiVerifierSource" v JOIN "EmpiMaster" m`; // EmpiMaster' },
    { file: 'b.ts', text: 'const x = "EmpiVerifierSource"; // no raw call here' },
    { file: 'c.ts', text: 'this.prisma.$executeRawUnsafe(`UPDATE "EmpiMaster" SET a=1`); const EmpiMasterX = 1; const MyEmpiMaster = 2;' },
  ]);
  assert.deepEqual(rows.map((r) => [r.table, r.mentions]), [['EmpiAudit', 0], ['EmpiMaster', 3], ['EmpiVerifierSource', 1]]);
  assert.deepEqual(rows.find((r) => r.table === 'EmpiMaster').files, [{ file: 'a.ts', mentions: 2 }, { file: 'c.ts', mentions: 1 }]);
  assert.deepEqual(rows.find((r) => r.table === 'EmpiAudit').files, []);
});

test('Q-030 B1: the scan reads ONE platform root (src, else dist) so the same query is never counted three times', () => {
  const vs = join(REPO_ROOT, 'vendor', 'kiorly-platform', 'src'); const vd = join(REPO_ROOT, 'vendor', 'kiorly-platform', 'dist'); const nm = join(REPO_ROOT, 'node_modules', '@kiorly', 'platform', 'dist');
  const all = new Set([vs, vd, nm]);
  assert.deepEqual(rawReachRoots((p) => all.has(p)), [join(API_ROOT, 'src'), vs]);
  assert.deepEqual(rawReachRoots((p) => p === vd || p === nm), [join(API_ROOT, 'src'), vd]);
  assert.deepEqual(rawReachRoots((p) => p === nm), [join(API_ROOT, 'src'), nm]);
  assert.deepEqual(rawReachRoots(() => false), [join(API_ROOT, 'src'), vs]);
  // real filesystem: src + dist + a symlinked node_modules copy of the same package, all three roots handed in: each physical file counted once
  const tmp = mkdtempSync(join(tmpdir(), 'q030-reach-'));
  mkdirSync(join(tmp, 'pkg', 'src'), { recursive: true }); mkdirSync(join(tmp, 'pkg', 'dist'), { recursive: true }); mkdirSync(join(tmp, 'nm'), { recursive: true });
  writeFileSync(join(tmp, 'pkg', 'src', 'empi.ts'), 'p.$queryRaw`select 1 from "EmpiMaster"`');
  writeFileSync(join(tmp, 'pkg', 'dist', 'empi.js'), 'p.$queryRaw`select 1 from "EmpiMaster"`');
  symlinkSync(join(tmp, 'pkg'), join(tmp, 'nm', 'platform'));
  const fs = { existsSync, readFileSync, readdirSync, realpathSync };
  const dup = collectUnmanagedRawReach(['EmpiMaster'], [join(tmp, 'pkg', 'dist'), join(tmp, 'nm', 'platform', 'dist')], fs);
  assert.equal(dup.totalMentions, 1, 'the symlinked copy of dist is the same physical file');
  assert.equal(dup.tables[0].files.length, 1);
});

test('Q-051: a platform `dist`-only raw-SQL hit is reported; a dist twin of a src file is not counted twice', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'q051-reach-'));
  const src = join(tmp, 'vendor', 'kiorly-platform', 'src'); const dist = join(tmp, 'vendor', 'kiorly-platform', 'dist');
  mkdirSync(join(src, 'empi'), { recursive: true }); mkdirSync(join(dist, 'empi'), { recursive: true }); mkdirSync(join(dist, 'legacy'), { recursive: true });
  const q = (t) => `p.$queryRaw\`select 1 from "${t}"\``;
  writeFileSync(join(src, 'empi', 'empi.service.ts'), q('EmpiMaster'));
  writeFileSync(join(dist, 'empi', 'empi.service.js'), q('EmpiMaster')); // compiled twin of the src file: same query, counted once
  writeFileSync(join(dist, 'empi', 'empi.service.d.ts'), q('EmpiMaster')); // declarations never count
  writeFileSync(join(dist, 'legacy', 'only-in-dist.js'), q('EmpiAudit')); // no src counterpart: the hit src-only scanning misses
  const fs = { existsSync, readFileSync, readdirSync, realpathSync };
  const r = collectUnmanagedRawReach(['EmpiMaster', 'EmpiAudit'], [src], fs);
  assert.deepEqual(r.tables.map((t) => [t.table, t.mentions]), [['EmpiAudit', 1], ['EmpiMaster', 1]], 'dist-only hit reported, src/dist twin counted once');
  assert.equal(r.distOnlyFiles, 1);
  assert.equal(r.rootsScanned.length, 2, 'src root plus its dist sibling are both named as scanned (labels are REPO_ROOT-relative, so not asserted for a temp tree)');
  assert.match(r.scope, /dist/);
  // the src-only baseline (dist absent) is unchanged: no dist root named, 0 dist-only files
  const noDist = collectUnmanagedRawReach(['EmpiMaster', 'EmpiAudit'], [src], { ...fs, existsSync: (p) => existsSync(p) && p !== dist });
  assert.deepEqual(noDist.tables.map((t) => [t.table, t.mentions]), [['EmpiAudit', 0], ['EmpiMaster', 1]]);
  assert.equal(noDist.distOnlyFiles, 0);
  // an api src root is never given a dist sibling
  const api = join(tmp, 'apps', 'api', 'src'); mkdirSync(api, { recursive: true }); mkdirSync(join(tmp, 'apps', 'api', 'dist'), { recursive: true });
  writeFileSync(join(api, 'a.ts'), 'noop'); writeFileSync(join(tmp, 'apps', 'api', 'dist', 'b.js'), q('EmpiAudit'));
  assert.equal(collectUnmanagedRawReach(['EmpiAudit'], [api], fs).totalMentions, 0, 'only the vendored platform tree gets the dist read');
});

test('Q-030 N3: main() writes report.unmanagedRawReach (injected collector) and a throwing collector gives UNVERIFIED without failing the gate', skipWiring, async () => {
  const w = fakeWorld(); w.deps.unmanagedRawReach = (t) => ({ label: 'CODE-READ', totalMentions: 7, tablesWithMentions: 2, tables: t.slice(0, 0) });
  const { code, report } = await runMain(w);
  assert.equal(code, 0); assert.equal(report.unmanagedRawReach.totalMentions, 7);
  const w2 = fakeWorld(); w2.deps.unmanagedRawReach = () => { throw new Error('boom'); };
  const r2 = await runMain(w2);
  assert.equal(r2.code, 0); assert.equal(r2.report.unmanagedRawReach.label, 'UNVERIFIED');
});

test('Q-030: raw-SQL reach is UNVERIFIED without the platform source and CODE-READ with it; absent roots are named', () => {
  const mk = (tree) => ({ existsSync: (p) => Object.keys(tree).some((k) => k === p || k.startsWith(`${p}/`)), readdirSync: (d) => { const n = new Map(); for (const k of Object.keys(tree)) if (k.startsWith(`${d}/`)) { const rest = k.slice(d.length + 1); const [h, ...r] = rest.split('/'); n.set(h, r.length > 0); } return [...n].map(([name, dir]) => ({ name, isDirectory: () => dir })); }, readFileSync: (p) => tree[p] });
  const api = join(API_ROOT, 'src'); const plat = join(REPO_ROOT, 'vendor', 'kiorly-platform', 'src');
  const none = collectUnmanagedRawReach(['EmpiMaster'], [api, plat], mk({ [`${api}/x.ts`]: 'noop' }));
  assert.equal(none.label, 'UNVERIFIED'); assert.equal(none.totalMentions, 0); assert.equal(none.rootsAbsent.length, 1); assert.ok(none.note);
  const some = collectUnmanagedRawReach(['EmpiMaster', 'EmpiAudit'], [api, plat], mk({ [`${api}/x.ts`]: 'noop', [`${plat}/empi/empi.service.ts`]: 'this.p.$queryRaw`select 1 from "EmpiMaster"`', [`${plat}/empi/empi.service.spec.ts`]: '$queryRaw "EmpiAudit"' }));
  assert.equal(some.label, 'CODE-READ'); assert.equal(some.totalMentions, 1); assert.equal(some.tablesWithMentions, 1); assert.equal(some.rootsAbsent.length, 0);
});

test('Q-030 runtime hint: file hints of a previous Nest log record do not bleed into the raw-SQL 42P01 warning of another probe', () => {
  // Shape measured in the widened scratch report at 7d37e0f9: admin-audit-integrity-verify logs an AuditChainCheckpoint stack with its own hints,
  // then admin-empi-sources logs the client-fault warning for EmpiVerifierSource. The EmpiVerifierSource hint must not be the audit-integrity files.
  const log = [
    '[Nest] 46510  - 12/28/2026, 2:14:10 AM   ERROR [ExceptionsHandler] Invalid `this.prisma.auditChainCheckpoint.findMany()` invocation in',
    '/Users/x/_worktrees/kiorly-marketplace/w/vendor/kiorly-platform/dist/ops/audit-integrity.controller.js:107:30',
    '/Users/x/_worktrees/kiorly-marketplace/w/vendor/kiorly-platform/dist/ops/audit-integrity.service.js:25:12',
    'The table `public.AuditChainCheckpoint` does not exist in the current database.',
    '[Nest] 46510  - 12/28/2026, 2:14:10 AM    WARN [http] client fault mapped to 400: Raw query failed. Code: `42P01`. Message: `relation "EmpiVerifierSource" does not exist`',
  ].join('\n');
  const findings = parseMissingObjects(log, 'app-log');
  const empi = findings.find((f) => f.name === 'EmpiVerifierSource');
  assert.ok(empi);
  assert.deepEqual(empi.hints, [], 'hints of the AuditChainCheckpoint record must not be attributed to EmpiVerifierSource');
  const audit = findings.find((f) => f.name === 'AuditChainCheckpoint');
  assert.ok(audit);
  assert.deepEqual(audit.hints, ['vendor/kiorly-platform/dist/ops/audit-integrity.controller.js:107', 'vendor/kiorly-platform/dist/ops/audit-integrity.service.js:25']);
  const grouped = Object.fromEntries(groupRelations(findings, { AuditChainCheckpoint: 'PLATFORM', EmpiVerifierSource: 'PLATFORM' }, []).map((r) => [r.relation, r]));
  assert.deepEqual(grouped.EmpiVerifierSource.runtimeFileHints, []);
  assert.deepEqual(grouped.AuditChainCheckpoint.runtimeFileHints, ['vendor/kiorly-platform/dist/ops/audit-integrity.controller.js:107', 'vendor/kiorly-platform/dist/ops/audit-integrity.service.js:25']);
});
