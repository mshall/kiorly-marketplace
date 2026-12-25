// Self-test of contract-route-ownership.mjs (W455). Synthetic fixtures prove the contract can FAIL (22 Dec pay-route class, reverse direction, fail-closed inputs).
// When PROVIDER_OPENAPI points at the provider's committed OpenAPI at provider.ref (the CI job sets it) the REAL committed route map and the REAL controller scan are checked too,
// plus a mutation of the real map. Needs the @kiorly/platform sources for the scan (the job installs them with setup `install: platform-only`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify, gateway, operationsOf, InputError, MIN_OPERATIONS, PER_SERVICE_ENDPOINTS } from './contract-route-ownership.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const doc = (paths) => ({ paths: Object.fromEntries(paths.map((p) => [p.replace(/^POST /, ''), p.startsWith('POST ') ? { post: { responses: {} } } : { get: { responses: {} } }])) });
const filler = (prefix) => Array.from({ length: MIN_OPERATIONS }, (_, i) => `/api/v1/${prefix}/n${i}`);
const scanOf = (...extra) => [...Array.from({ length: MIN_OPERATIONS }, (_, i) => ({ path: ['filler-m', `n${i}`], zone: 'MARKETPLACE' })), ...extra];
const map = (extra = {}) => ({ providerRules: [{ pattern: 'pay', regex: '^/api/v1/pay(/.*)?$' }, { pattern: 'filler-p', regex: '^/api/v1/filler-p(/.*)?$' }], marketplaceRules: [], unresolved: [], ...extra });
const base = () => ({ routeMap: map(), providerDoc: doc([...filler('filler-p'), '/api/v1/pay/intents/{id}', '/api/v1/shared/ping']), marketplaceRoutes: scanOf({ path: ['shared', 'ping'], zone: 'SHARED' }) });

test('positive: provider-only op goes to the provider, shared op is served by the marketplace scan', () => {
  const r = verify(base());
  assert.equal(r.ok, true, JSON.stringify(r.findings));
  assert.equal(r.counts.findings, 0);
});

test('22 Dec class: pay rule removed => the provider-only pay op is routed to the marketplace (a 404)', () => {
  const b = base(); b.routeMap = map({ providerRules: [{ pattern: 'filler-p', regex: '^/api/v1/filler-p(/.*)?$' }] });
  const r = verify(b);
  assert.equal(r.ok, false);
  assert.deepEqual(r.findings.filter((f) => f.code === 'PROVIDER_OP_ROUTED_TO_MARKETPLACE').map((f) => f.op), ['GET /api/v1/pay/intents/{id}']);
});

test('a marketplace carve-out wins over a provider rule (receipt carve-out shape) and is then a finding for a provider-only op', () => {
  const b = base(); b.routeMap = map({ marketplaceRules: [{ regex: '^/api/v1/pay/intents/[^/]+$' }] });
  assert.equal(verify(b).findings[0]?.code, 'PROVIDER_OP_ROUTED_TO_MARKETPLACE');
  assert.equal(gateway(b.routeMap).ownerOf('/api/v1/pay/intents/{id}'), 'marketplace');
  b.marketplaceRoutes = scanOf({ path: ['shared', 'ping'], zone: 'SHARED' }, { path: ['pay', 'intents', ':'], zone: 'SHARED' }); // the marketplace really serves it: the carve-out is legitimate
  assert.equal(verify(b).ok, true);
});

test('reverse direction: a marketplace-only route under a provider rule that the provider does not document is a finding; a shared one is not', () => {
  const b = base(); b.marketplaceRoutes = scanOf({ path: ['shared', 'ping'], zone: 'SHARED' }, { path: ['pay', 'legacy-receipt'], zone: 'MARKETPLACE' }, { path: ['pay', 'intents', ':', 'receipt.pdf'], zone: 'SHARED' });
  assert.deepEqual(verify(b).findings.map((f) => `${f.code} ${f.op}`), ['MARKETPLACE_ROUTE_ROUTED_TO_PROVIDER ANY /api/v1/pay/legacy-receipt']);
});

test('a scanned parameter route covers a literal document segment; a document parameter does not match a literal route', () => {
  const b = base(); b.providerDoc = doc([...filler('filler-p'), '/api/v1/shared/ping']); b.routeMap = map({ providerRules: [{ regex: '^/api/v1/filler-p(/.*)?$' }] });
  b.marketplaceRoutes = scanOf({ path: ['shared', ':'], zone: 'SHARED' });
  assert.equal(verify(b).ok, true);
  b.providerDoc = doc([...filler('filler-p'), '/api/v1/shared/{id}']);
  b.marketplaceRoutes = scanOf({ path: ['shared', 'ping'], zone: 'SHARED' });
  assert.equal(verify(b).findings[0]?.code, 'PROVIDER_OP_ROUTED_TO_MARKETPLACE');
});

test('per-service endpoints are exempt exactly (service entry points add them to each service); a look-alike is not', () => {
  assert.deepEqual([...PER_SERVICE_ENDPOINTS].sort(), ['GET /api/v1/health/service', 'POST /api/v1/internal/ports/{port}/{op}']);
  const b = base(); b.providerDoc = doc([...filler('filler-p'), '/api/v1/pay/intents/{id}', '/api/v1/health/service', 'POST /api/v1/internal/ports/{port}/{op}']);
  assert.equal(verify(b).ok, true);
  b.providerDoc = doc([...filler('filler-p'), '/api/v1/pay/intents/{id}', '/api/v1/health/serviceX']);
  assert.deepEqual(verify(b).findings.map((f) => f.op), ['GET /api/v1/health/serviceX']);
});

test('an unresolved entry routes to the provider like the harness gateway does', () => {
  const b = base(); b.routeMap = map({ providerRules: [{ regex: '^/api/v1/filler-p(/.*)?$' }], unresolved: ['pay/intents/:id'] });
  assert.equal(verify(b).ok, true);
});

test('informational: a provider rule with no documented operation is reported but does not fail', () => {
  const b = base(); b.routeMap = map({ providerRules: [...map().providerRules, { pattern: 'ghost', regex: '^/api/v1/ghost(/.*)?$' }] });
  const r = verify(b);
  assert.equal(r.ok, true); assert.deepEqual(r.unmatchedRules, ['ghost']);
});

test('fail closed: empty, truncated or malformed inputs throw InputError (never a pass)', () => {
  assert.throws(() => verify({ ...base(), providerDoc: { paths: {} } }), InputError);
  assert.throws(() => verify({ ...base(), providerDoc: doc(['/a', '/b']) }), InputError);
  assert.throws(() => verify({ ...base(), marketplaceRoutes: [] }), InputError);
  assert.throws(() => verify({ ...base(), marketplaceRoutes: undefined }), InputError);
  assert.throws(() => verify({ ...base(), routeMap: { providerRules: [] } }), InputError);
  assert.throws(() => verify({ ...base(), routeMap: map({ providerRules: [{ regex: '(' }] }) }), InputError);
  assert.throws(() => operationsOf(null), InputError);
});

test('CLI exit codes: 0 holds, 1 findings, 2 invalid input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'w455-'));
  const w = (n, o) => { const f = join(dir, n); writeFileSync(f, JSON.stringify(o)); return f; };
  const b = base();
  const run = (rm, p, sc) => spawnSync('node', [join(here, 'contract-route-ownership.mjs'), '--route-map', rm, '--provider', p, '--scan-json', sc, '--report', join(dir, 'r.json')], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  const rm = w('rm.json', b.routeMap), p = w('p.json', b.providerDoc), sc = w('s.json', b.marketplaceRoutes);
  assert.equal(run(rm, p, sc).status, 0);
  assert.equal(run(w('rm2.json', map({ providerRules: [{ regex: '^/api/v1/filler-p(/.*)?$' }] })), p, sc).status, 1);
  assert.equal(run(rm, w('p3.json', { paths: {} }), sc).status, 2);
  assert.equal(run(rm, join(dir, 'missing.json'), sc).status, 2);
  assert.equal(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf8')).ok, false); // the last real report is the failing run's
});

const PROVIDER = process.env.PROVIDER_OPENAPI;
test('REAL data: committed route map + the real controller scan vs the provider OpenAPI at provider.ref hold the contract; a mutated map is caught', { skip: PROVIDER ? false : 'PROVIDER_OPENAPI not set (the CI job sets it; local runs may export it)' }, async () => {
  const { routes } = await import(new URL('../../apps/api/scripts/gen-service-route-map.mjs', import.meta.url));
  const real = { routeMap: JSON.parse(readFileSync(join(root, 'apps/api/boundaries/service-route-map.json'), 'utf8')), providerDoc: JSON.parse(readFileSync(PROVIDER, 'utf8')), marketplaceRoutes: routes() };
  const r = verify(real);
  assert.equal(r.ok, true, JSON.stringify(r.findings.slice(0, 10)));
  assert.ok(r.counts.providerOperations > 500 && r.counts.marketplaceRoutes > 1000, JSON.stringify(r.counts));
  // mutation sweep over the real map: removing a provider rule whose operations no marketplace controller serves must be caught (a contract that cannot fail proves nothing)
  let caught = 0; const first = [];
  for (const rule of real.routeMap.providerRules) {
    const m = verify({ ...real, routeMap: { ...real.routeMap, providerRules: real.routeMap.providerRules.filter((x) => x !== rule) } });
    if (!m.ok) { caught += 1; if (first.length < 3) first.push(rule.pattern); }
  }
  assert.ok(caught >= 10, `only ${caught} of ${real.routeMap.providerRules.length} single-rule removals were caught`);
  // limit stated, not hidden: the controller scan cannot see runtime wiring (SHARED pay controllers exist in the scan although a service profile may not register them); the two-service pay-route regression covers that
  console.log(`# real mutation sweep: ${caught} of ${real.routeMap.providerRules.length} single-rule removals caught (e.g. ${first.join(', ')})`);
});
