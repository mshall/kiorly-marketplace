// Offline tests for the T-A8 harness: no docker, no database, no network. Run: node --test scripts/ah-c2/boot-on-owned-only-db.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, createPublicKey, createVerify } from 'node:crypto';
import { API_ROOT, REPO_ROOT, ROUTES, ROUTE_EXPECTATIONS, WIDENED_FAMILIES, WIDENED_PROBES, assertLocalDatabaseUrl, assertLocalJwksOrigin, containerName, evaluateCriterion, evaluateRouteExpectations, evaluateWidenedProbes, groupRelations, main, mintWidenedToken, newWidenedKeys, normaliseHint, ownerManifest, parseMissingObjects, readPostgresLog, validateWidenedProbes, webhookSignature, widenedAdminProbes, widenedCatalogue } from './boot-on-owned-only-db.mjs';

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
    const status = statuses[key] ?? statuses[path] ?? ROUTE_EXPECTATIONS[path]?.allow[0] ?? 200;
    return { status, text: async () => bodies[key] ?? bodies[path] ?? '{}' };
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

async function runMain(world, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'ta8-main-'));
  const outFile = join(dir, 'report.json');
  // the owned tables the fake information_schema query returns: exactly the manifest, so the schema step passes
  const map = JSON.parse(readFileSync(join(API_ROOT, 'boundaries', 'table-database-map.json'), 'utf8'));
  globalThis.__OWNED_TABLES__ = ownerManifest(map).owned;
  const code = await main(['--out', outFile, '--settle-ms', '0', ...extraArgs], { PATH: '/usr/bin' }, world.deps);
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

test('B-2 criterion: widened checks are added only when widened results are supplied and never weakened by a quiet baseline', () => {
  const base = { missingRelationCount: 0, booted: true, healthOk: true, ownedTablesMissing: 0, ownedTablesExtra: 0, routes5xx: 0, routeExpectationMismatches: 0, postgresLogRead: true, routeTotal: 19 };
  assert.equal(evaluateCriterion(base).met, true);
  assert.deepEqual(Object.keys(evaluateCriterion(base).checks).filter((k) => /widened/.test(k)), []);
  const withWidened = { ...base, widened: { total: 45, sent: 45, status5xx: 0, noAnswer: 0, familiesCovered: 4, familiesTotal: 4 } };
  const ok = evaluateCriterion(withWidened);
  assert.equal(ok.met, true);
  assert.deepEqual(Object.keys(ok.checks).filter((k) => /widened/.test(k)).sort(), ['widenedFamiliesExercised', 'widenedProbesNoAnswer', 'widenedProbesSent', 'widenedProbesWith5xx']);
  for (const [mut, key] of [[{ status5xx: 1 }, 'widenedProbesWith5xx'], [{ noAnswer: 1 }, 'widenedProbesNoAnswer'], [{ sent: 44 }, 'widenedProbesSent'], [{ familiesCovered: 3 }, 'widenedFamiliesExercised']]) {
    const r = evaluateCriterion({ ...withWidened, widened: { ...withWidened.widened, ...mut } });
    assert.equal(r.met, false, key);
    assert.equal(r.checks[key].ok, false, key);
  }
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
  const w = fakeWorld({ statuses: { 'GET /api/v1/admin/policy': 403 } });
  const { code, report, raw } = await runMain(w, ['--widened']);
  assert.equal(code, 0, 'a 403 is a guard answer, not a 5xx');
  const p = report.widened.probes.find((x) => x.id === 'admin-policy');
  assert.equal(p.status, 403);
  assert.deepEqual(p.attempts, [403, 403, 403, 403, 403]);
  assert.equal(p.rung, 'super_admin');
  const callsForProbe = w.calls.requests.filter((r) => r.path === '/api/v1/admin/policy');
  assert.equal(callsForProbe.length, 5);
  assert.equal(new Set(callsForProbe.map((r) => r.headers.authorization)).size, 5, 'each rung uses its own minted token');
  for (const r of callsForProbe) assert.ok(!raw.includes(r.headers.authorization.slice(7)), 'a token was written to the report');
  // a probe that is allowed on the first rung stops after one attempt
  const channels = report.widened.probes.find((x) => x.id === 'admin-channels');
  assert.deepEqual(channels.attempts, [200]);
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
