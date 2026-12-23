// Unit tests of the OpenAPI compatibility gate: additive changes pass, every breaking kind fails (negative fixtures), a missing baseline fails and never skips. Run: node --test .github/ci/openapi-compat.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compare, applyAccepted } from './openapi-compat.mjs';

const clone = (x) => JSON.parse(JSON.stringify(x));
const BASE = {
  paths: {
    '/a': { get: { operationId: 'A_get', responses: { 200: {}, 404: {} }, parameters: [{ in: 'query', name: 'q', required: false }] }, post: { operationId: 'A_post', requestBody: { required: false, content: { 'application/json': { schema: { $ref: '#/components/schemas/Dto' } } } }, responses: { 201: {} } } },
    '/b': { get: { operationId: 'B_get', responses: { 200: {} } } },
  },
  components: { schemas: { Dto: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, note: { type: 'string' }, addr: { $ref: '#/components/schemas/Addr' } } }, Addr: { type: 'object', properties: { city: { type: 'string' } } } } },
};
const kinds = (h) => compare(BASE, h).map((x) => x.kind).sort();

test('identical documents are compatible', () => assert.deepEqual(compare(BASE, clone(BASE)), []));
test('additive changes pass: new path, new optional field, new response, new optional parameter', () => {
  const h = clone(BASE);
  h.paths['/c'] = { get: { operationId: 'C_get', responses: { 200: {} } } };
  h.components.schemas.Dto.properties.extra = { type: 'string' };
  h.paths['/a'].get.responses[500] = {};
  h.paths['/a'].get.parameters.push({ in: 'query', name: 'page', required: false });
  assert.deepEqual(compare(BASE, h), []);
});
test('removed path fails (operation and operationId)', () => { const h = clone(BASE); delete h.paths['/b']; assert.deepEqual(kinds(h), ['removed-operation', 'removed-operationId']); });
test('removed method fails', () => { const h = clone(BASE); delete h.paths['/a'].post; assert.ok(kinds(h).includes('removed-operation')); });
test('renamed operationId fails', () => { const h = clone(BASE); h.paths['/b'].get.operationId = 'B_get2'; assert.deepEqual(kinds(h), ['removed-operationId']); });
test('removed response code fails', () => { const h = clone(BASE); delete h.paths['/a'].get.responses[404]; assert.deepEqual(kinds(h), ['removed-response']); });
test('a request field that became required fails (through $ref)', () => { const h = clone(BASE); h.components.schemas.Dto.required.push('note'); assert.deepEqual(kinds(h), ['new-required-field']); });
test('a nested required field fails', () => { const h = clone(BASE); h.components.schemas.Addr.required = ['city']; assert.deepEqual(kinds(h), ['new-required-field']); });
test('a request body that became required fails', () => { const h = clone(BASE); h.paths['/a'].post.requestBody.required = true; assert.deepEqual(kinds(h), ['request-body-required']); });
test('a new required or newly required parameter fails', () => {
  const h = clone(BASE); h.paths['/a'].get.parameters.push({ in: 'header', name: 'x-tenant', required: true }); assert.deepEqual(kinds(h), ['new-required-parameter']);
  const g = clone(BASE); g.paths['/a'].get.parameters[0].required = true; assert.deepEqual(kinds(g), ['new-required-parameter']);
});
test('an accepted break needs a reason and then passes; others still fail', () => {
  const h = clone(BASE); delete h.paths['/b'];
  const rest = applyAccepted(compare(BASE, h), [{ kind: 'removed-operation', key: 'GET /b', reason: 'moved to provider' }]);
  assert.deepEqual(rest.map((x) => x.kind), ['removed-operationId']);
  assert.throws(() => applyAccepted(compare(BASE, h), [{ kind: 'removed-operation', key: 'GET /b' }]), /reason/);
});

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'openapi-compat.mjs');
const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
test('CLI: exit codes (0 compatible, 1 breaking, 2 missing or invalid baseline: never skipped)', () => {
  const d = mkdtempSync(join(tmpdir(), 'oac-'));
  const w = (n, o) => { const p = join(d, n); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); return p; };
  const base = w('base.json', BASE), same = w('same.json', BASE);
  const h = clone(BASE); delete h.paths['/b']; const broken = w('broken.json', h);
  assert.equal(run('--base', base, '--head', same).status, 0);
  assert.equal(run('--base', base, '--head', broken).status, 1);
  assert.equal(run('--base', join(d, 'nope.json'), '--head', same).status, 2);
  assert.equal(run('--base', w('empty.json', ''), '--head', same).status, 2);
  assert.equal(run('--base', w('nopaths.json', {}), '--head', same).status, 2);
  assert.equal(run('--base-ref', 'refs/does/not/exist', '--file', same).status, 2);
  assert.equal(run().status, 2);
  const acc = w('acc.json', [{ kind: 'removed-operation', key: 'GET /b', reason: 'moved' }, { kind: 'removed-operationId', key: 'B_get', reason: 'moved' }]);
  assert.equal(run('--base', base, '--head', broken, '--accept', acc).status, 0);
});
