// Offline tests for the T-A8 harness: no docker, no database, no network. Run: node --test scripts/ah-c2/boot-on-owned-only-db.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_ROOT, ROUTES, ROUTE_EXPECTATIONS, assertLocalDatabaseUrl, containerName, evaluateCriterion, evaluateRouteExpectations, groupRelations, main, normaliseHint, ownerManifest, parseMissingObjects, readPostgresLog } from './boot-on-owned-only-db.mjs';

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

test('G2: every route states its unauthenticated expectation: 200, 401/403 or a named 400, never a 5xx', () => {
  assert.deepEqual(Object.keys(ROUTE_EXPECTATIONS), ROUTES);
  for (const [path, e] of Object.entries(ROUTE_EXPECTATIONS)) {
    assert.ok(e.allow.length > 0 && e.why, path);
    assert.ok(e.allow.every((c) => c < 500), `${path} must not allow a 5xx`);
    const kind = JSON.stringify(e.allow);
    assert.ok(['[200]', '[401,403]', '[400]'].includes(kind), `${path}: ${kind}`);
  }
  assert.deepEqual(ROUTE_EXPECTATIONS['/api/v1/health/live'].allow, [200]);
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

/** Fake outside world: docker, prisma, the child process and HTTP are replaced; nothing real is started. */
function fakeWorld({ statuses = {}, bodies = {}, appLog = '', pgLog = PG_READY, pgLogThrows = false } = {}) {
  const calls = { removed: [], docker: [] };
  const out = [];
  const sh = (cmd, args = []) => {
    calls.docker.push([cmd, ...args].join(' '));
    if (cmd === 'docker' && args[0] === 'rm') { calls.removed.push(args[2]); return ''; }
    if (cmd === 'docker' && args[0] === 'ps') return '';
    if (cmd === 'docker' && args.some((a) => /information_schema\.tables/.test(a))) return globalThis.__OWNED_TABLES__.join('\n');
    return '';
  };
  const spawn = () => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null; child.kill = () => { child.exitCode = 137; return true; };
    queueMicrotask(() => child.stderr.emit('data', appLog));
    return child;
  };
  const fetch = async (url) => {
    const path = new URL(url).pathname;
    const status = statuses[path] ?? ROUTE_EXPECTATIONS[path]?.allow[0] ?? 200;
    return { status, text: async () => bodies[path] ?? '{}' };
  };
  return {
    calls, out,
    deps: {
      sh, spawn, fetch, sleep: async () => {}, freePort: async () => 4999,
      startScratchDatabase: async () => ({ name: 'kx-fake-db', port: 5999, url: 'postgresql://postgres:x@127.0.0.1:5999/owned?schema=public' }),
      readPgLog: () => { if (pgLogThrows) throw new Error('docker logs: no such container'); return pgLog; },
      exists: () => true,
      staticReach: async () => ({ label: 'CODE-READ', modelCount: 0, models: [] }),
      log: (m) => out.push(m),
    },
  };
}

async function runMain(world) {
  const dir = mkdtempSync(join(tmpdir(), 'ta8-main-'));
  const outFile = join(dir, 'report.json');
  // the owned tables the fake information_schema query returns: exactly the manifest, so the schema step passes
  const map = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
  globalThis.__OWNED_TABLES__ = ownerManifest(map).owned;
  const code = await main(['--out', outFile, '--settle-ms', '0'], { PATH: '/usr/bin' }, world.deps);
  return { code, report: JSON.parse(readFileSync(outFile, 'utf8')) };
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
