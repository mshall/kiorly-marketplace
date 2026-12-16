import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { effectiveStatus, STATUSES } from '../lib/model.mjs';
import { buildMatrix, toMarkdown } from '../matrix.mjs';

const dep = { id: 'd1', buildId: 'aaa', releaseCheck: { verdict: 'MATCH', releaseSha: 'aaa' } };
const c = (o = {}) => ({ id: 'X', suite: 'IDP', evidenceStatus: 'NOT_STARTED', ...o });
const e = (o = {}) => ({ caseId: 'X', result: 'PASS', status: 'SIGNED_IN_VERIFIED', testedBuild: 'aaa', deploymentId: 'd1', ...o });

test('status model has exactly the 15 allowed labels', () => assert.equal(STATUSES.length, 15));
test('unknown status is rejected', () => assert.throws(() => effectiveStatus(c({ evidenceStatus: 'PASS' }), [], dep)));
test('no evidence is never PASS', () => assert.equal(effectiveStatus(c(), [], dep).pass, false));
test('signed-in evidence on the release build passes a non-journey suite', () => assert.equal(effectiveStatus(c(), [e()], dep).pass, true));
test('journey suites need BUSINESS_JOURNEY_VERIFIED', () => { assert.equal(effectiveStatus(c({ suite: 'AZ' }), [e()], dep).pass, false); assert.equal(effectiveStatus(c({ suite: 'AZ' }), [e({ status: 'BUSINESS_JOURNEY_VERIFIED' })], dep).pass, true); });
test('FAIL, SKIPPED and ERROR runs never raise status', () => { for (const r of ['FAIL', 'SKIPPED', 'ERROR']) assert.equal(effectiveStatus(c(), [e({ result: r })], dep).status, 'NOT_STARTED'); });
test('hosted evidence for another build is stale and ignored', () => assert.equal(effectiveStatus(c(), [e({ testedBuild: 'old' })], dep).status, 'NOT_STARTED'));
test('hosted evidence without a deployment record is ignored', () => assert.equal(effectiveStatus(c(), [e()], null).status, 'NOT_STARTED'));
test('newer release cannot claim PASS on an older deployment', () => {
  const old = { ...dep, releaseCheck: { verdict: 'DEPLOYMENT_OLDER_THAN_RELEASE', releaseSha: 'bbb' } };
  const r = effectiveStatus(c(), [e()], old); assert.equal(r.status, 'SIGNED_IN_VERIFIED'); assert.equal(r.pass, false); assert.match(r.reasons.join(' '), /not release/);
});
test('blocked cases stay blocked', () => assert.equal(effectiveStatus(c({ evidenceStatus: 'BLOCKED_FOUNDER' }), [e()], dep).pass, false));

const m = JSON.parse(readFileSync(new URL('../../../Docs/recovery/acceptance-manifest.json', import.meta.url)));
test('manifest keeps all 150 canonical cases with unmodified hashes and exact suite counts', () => {
  const can = m.cases.filter((x) => x.tier === 'CANONICAL'); assert.equal(can.length, 150);
  for (const x of can) assert.equal(createHash('sha256').update(x.definition).digest('hex'), x.definitionHash, x.id);
  const by = {}; for (const x of can) by[x.suite] = (by[x.suite] ?? 0) + 1;
  assert.deepEqual(by, { AZ: 26, IDP: 12, K: 20, 'CMS-AT': 12, 'COM-AT': 18, 'PROV-AT': 16, 'BIZ-AT': 30, 'VALUE-AT': 16 });
  assert.equal(new Set(m.cases.map((x) => x.id)).size, m.cases.length, 'unique ids');
});
test('manifest has 7 regressions, 10 branding and 25 guide cases, all evidence labels in the model', () => {
  assert.equal(m.preservedRegressions.length, 7);
  assert.equal(m.cases.filter((x) => x.suite === 'BRAND-AT').length, 10); assert.equal(m.cases.filter((x) => x.suite === 'GUIDE-AT').length, 25);
  for (const x of [...m.cases, ...m.preservedRegressions]) assert.ok(STATUSES.includes(x.evidenceStatus), x.id);
});
test('manifest has no PASS label anywhere as a status', () => assert.ok(![...m.cases, ...m.preservedRegressions].some((x) => x.evidenceStatus === 'PASS')));

const inv = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url)));
test('matrix is reproducible and reports gaps', () => {
  const a = buildMatrix(inv, {}, [], dep), b = buildMatrix(inv, {}, [], dep);
  assert.equal(JSON.stringify(a), JSON.stringify(b)); assert.equal(toMarkdown(a), toMarkdown(b));
  assert.equal(a.summary.total, 2); assert.equal(a.rows[1].status, 'BUILT'); assert.deepEqual(a.rows[1].extra, { owner: 'x' }); assert.ok(a.rows[1].gaps.includes('negativeTest'));
});
test('matrix feature status follows the ledger rules', () => {
  const led = [{ featureId: 'F1', result: 'PASS', status: 'DEPLOYED_TEST', testedBuild: 'aaa', deploymentId: 'd1' }, { featureId: 'F2', result: 'PASS', status: 'DEPLOYED_TEST', testedBuild: 'stale', deploymentId: 'd0' }];
  const r = buildMatrix(inv, {}, led, dep).rows; assert.equal(r[0].status, 'DEPLOYED_TEST'); assert.equal(r[0].version, 'aaa'); assert.equal(r[1].status, 'BUILT');
});
test('absent inventory is reported, not invented', () => { const x = buildMatrix(null, {}, [], dep); assert.equal(x.inventory.present, false); assert.equal(x.summary.total, 0); });
