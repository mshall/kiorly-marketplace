// Offline tests for the T-A8 harness: no docker, no database, no network. Run: node --test scripts/ah-c2/boot-on-owned-only-db.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_ROOT, ROUTES, assertLocalDatabaseUrl, containerName, evaluateCriterion, groupRelations, main, normaliseHint, ownerManifest, parseMissingObjects } from './boot-on-owned-only-db.mjs';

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
  const base = { missingRelationCount: 0, booted: true, healthOk: true, ownedTablesMissing: 0, ownedTablesExtra: 0 };
  assert.equal(evaluateCriterion(base).met, true);
  for (const bad of [{ missingRelationCount: 1 }, { booted: false }, { healthOk: false }, { ownedTablesMissing: 2 }, { ownedTablesExtra: 1 }]) assert.equal(evaluateCriterion({ ...base, ...bad }).met, false);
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
