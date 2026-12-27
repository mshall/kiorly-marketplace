// Selection matrix (W149): synthetic changed-path scenarios => which expensive jobs run => the ci-required verdict.
// Reads ALWAYS and SELECTABLE from .github/workflows/ci.yml, so the test fails when the workflow and the selection script drift apart.
// For every scenario: jobs selected by decide() succeed, the others are skipped => aggregate.sh must PASS; then each broken variant must FAIL
// (a selected job skipped because an upstream job broke, a selected job failed, an unselected job that ran). The two-service aggregate is checked the same way.
// The module scan needs the @kiorly/platform sources (the `changes` job installs them with setup `install: platform-only`); without them this test FAILS unless ALLOW_NO_SCAN=1 (local runs only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from './changed-zones.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const wf = readFileSync(join(here, '..', 'workflows', 'ci.yml'), 'utf8');
const ALWAYS = (/^ {6}ALWAYS: (.+)$/m.exec(wf) ?? [])[1].trim().split(/\s+/);
const sb = /^ {6}SELECTABLE: >-\n((?: {8}.+\n)+)/m.exec(wf);
assert.ok(sb, 'SELECTABLE block found in ci.yml');
const SELECTABLE = [...sb[1].matchAll(/([\w-]+)=\$\{\{ needs\.changes\.outputs\.(\w+) \}\}/g)].map((m) => ({ job: m[1], output: m[2] }));
assert.ok(SELECTABLE.length >= 5, 'five selectable jobs parsed');
const OUT = { integration: 'integration', mobile: 'mobile', web: 'web', playwright: 'playwright', site_audit: 'siteAudit', two_service: 'twoService' };

const sel = (d) => { try { return decide(d.files); } catch (e) { if (process.env.ALLOW_NO_SCAN === '1' && /not installed|ships no src/.test(e.message)) return null; throw e; } };
const aggregate = (needs, selectable) => spawnSync(join(here, 'aggregate.sh'), { env: { ...process.env, NEEDS: JSON.stringify(needs), ALWAYS: ALWAYS.join(' '), SELECTABLE: selectable, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' }).status;
const verdict = (selected, result) => spawnSync(join(here, 'two-service-verdict.sh'), { env: { ...process.env, SELECTED: String(selected), RESULT: result }, encoding: 'utf8' }).status;

const scenarios = [
  { name: 'docs-only', files: ['Docs/CI_MERGE_GATE.md', 'README.md'], scope: 'docs-only', want: { integration: true, mobile: false, web: false, playwright: false, site_audit: false, two_service: false }, skipsSuites: true },
  { name: 'web-only', files: ['apps/web/src/features/x.tsx', 'apps/ops/src/y.tsx'], scope: 'web-only', want: { integration: false, mobile: false, web: true, playwright: true, site_audit: true, two_service: false } },
  { name: 'api-only, marketplace module the provider suites do not touch', files: ['apps/api/src/analytics/analytics.service.ts', 'apps/api/src/analytics/analytics.unit.spec.ts'], scope: 'partial', want: { integration: true, web: false, two_service: false }, skipsSuites: true },
  { name: 'api-only, marketplace module a two-service suite is named after', files: ['apps/api/src/marketplace-search/marketplace-search.service.ts'], scope: 'partial', want: { integration: true, web: false, two_service: true }, skipsSuites: true },
  { name: 'api-only, controller (route and OpenAPI surface)', files: ['apps/api/src/analytics/analytics.controller.ts'], scope: 'partial', want: { integration: true, two_service: true } },
  { name: 'unit spec and boundary registry only', files: ['apps/api/src/ownership-registry.unit.spec.ts', 'apps/api/boundaries/ownership-registry.json'], scope: 'partial', want: { integration: true, web: false, two_service: false }, skipsSuites: true },
  { name: 'provider-contract-only (provider pin)', files: ['apps/api/test-two-service/provider.ref'], scope: 'partial', want: { integration: true, web: false, mobile: false, two_service: true }, skipsSuites: true },
  { name: 'provider-contract-only (two-service spec)', files: ['apps/api/test-two-service/whatsapp-booking.int.spec.ts'], scope: 'partial', want: { two_service: true, web: false, mobile: false } },
  { name: 'provider route map (runtime + harness)', files: ['apps/api/boundaries/service-route-map.json'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'shard durations only', files: ['.github/ci/integration-durations.json'], scope: 'partial', want: { integration: true, web: false, mobile: false, two_service: false }, noSkips: true },
  { name: 'test helper reached only by two-service suites (pay-route-contract)', files: ['apps/api/test/pay-route-contract.ts'], scope: 'partial', want: { integration: true, two_service: true, web: false } },
  { name: 'jest setup file', files: ['apps/api/test/global-setup.ts'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'non-TypeScript test fixture', files: ['apps/api/test/fixtures/x.json'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'other workflow only (deploy)', files: ['.github/workflows/deploy-kx-test.yml', '.github/dependabot.yml'], scope: 'partial', want: { integration: true, mobile: false, web: false, two_service: false }, skipsSuites: true },
  { name: 'workflow-only', files: ['.github/workflows/ci.yml'], scope: 'full', want: { integration: true, two_service: true, web: true, mobile: true } },
  { name: 'selection script itself', files: ['.github/ci/changed-zones.mjs'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'mixed web + shared api', files: ['apps/web/src/a.ts', 'apps/api/src/common/x.ts'], scope: 'full', want: { integration: true, two_service: true, web: true } },
  { name: 'mixed web + marketplace module', files: ['apps/web/src/a.ts', 'apps/api/src/analytics/analytics.service.ts'], scope: 'partial', want: { integration: true, web: true, two_service: false } },
  { name: 'lockfile + api', files: ['package-lock.json', 'apps/api/src/analytics/analytics.service.ts'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'prisma schema', files: ['apps/api/prisma/schema.prisma'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'unknown path', files: ['somewhere/new.txt'], scope: 'full', want: { integration: true, two_service: true } },
  { name: 'empty list', files: [], scope: 'full', want: { integration: true, two_service: true } },
];

for (const sc of scenarios) {
  test(`${sc.name}: selection, ci-required verdict and two-service verdict`, () => {
    const d = sel(sc);
    if (!d) return;
    assert.equal(d.scope, sc.scope, `${sc.name}: scope (${d.reasons?.[0] ?? ''})`);
    for (const [k, v] of Object.entries(sc.want)) assert.equal(d[OUT[k]], v, `${sc.name}: ${k}`);
    if (sc.skipsSuites) assert.ok(d.skipSuites.length > 0, `${sc.name}: some integration suites are skipped`);
    if (sc.noSkips) assert.equal(d.skipSuites.length, 0, `${sc.name}: every suite runs`);

    const selected = Object.fromEntries(SELECTABLE.map(({ job, output }) => [job, d[OUT[output]] === true]));
    const needs = (override = {}) => ({
      ...Object.fromEntries(ALWAYS.map((j) => [j, { result: 'success' }])),
      ...Object.fromEntries(SELECTABLE.map(({ job }) => [job, { result: selected[job] ? 'success' : 'skipped' }])),
      ...override,
    });
    const selectable = SELECTABLE.map(({ job, output }) => `${job}=${d[OUT[output]]}`).join(' ');
    assert.equal(aggregate(needs(), selectable), 0, `${sc.name}: all selected jobs green and the rest skipped => ci-required passes`);
    for (const { job } of SELECTABLE) {
      assert.equal(aggregate(needs({ [job]: { result: selected[job] ? 'skipped' : 'success' } }), selectable), 1, `${sc.name}: ${job} ${selected[job] ? 'skipped although selected (upstream broke)' : 'ran although not selected'} => ci-required fails`);
      if (selected[job]) assert.equal(aggregate(needs({ [job]: { result: 'failure' } }), selectable), 1, `${sc.name}: ${job} failed => ci-required fails`);
    }
    for (const j of ALWAYS) assert.equal(aggregate(needs({ [j]: { result: 'skipped' } }), selectable), 1, `${sc.name}: always-on ${j} skipped => ci-required fails`);

    // two-service aggregate (in ci-required.needs and ALWAYS since PR 678): same semantics
    const ts = d.twoService === true;
    assert.equal(verdict(ts, ts ? 'success' : 'skipped'), 0, `${sc.name}: two-service ${ts ? 'selected and green' : 'unselected and skipped'} passes`);
    assert.equal(verdict(ts, ts ? 'skipped' : 'success'), 1, `${sc.name}: two-service ${ts ? 'selected but skipped (static broke)' : 'unselected but ran'} fails`);
    if (ts) assert.equal(verdict(ts, 'failure'), 1);
  });
}

test('lighthouse (V22.2): main-only matrix job, selected only off pull_request, required through ci-required', () => {
  assert.match(wf, /\n {2}lighthouse:\n {4}needs: \[gate, changes, static\]\n {4}if: github\.event_name != 'pull_request' && needs\.changes\.outputs\.site_audit == 'true'/, 'lighthouse job gating');
  assert.match(wf, /^ {8}lighthouse=\$\{\{ github\.event_name != 'pull_request' && needs\.changes\.outputs\.site_audit \|\| 'false' \}\}$/m, 'lighthouse SELECTABLE pair');
  assert.match(wf, /needs: \[gate, secrets, api, static, changes, api-integration, workspaces, mobile, security-edge, web-apps, playwright-hermetic, site-audit, lighthouse, boot-check, two-service\]/, 'ci-required needs lighthouse');
  for (const flag of ['--runs 5', '--only ${{ matrix.factor }}', '--locales ${{ matrix.locale }}']) assert.ok(wf.includes(flag), `slice keeps ${flag}`);
  const run = (sel, res) => spawnSync(join(here, 'aggregate.sh'), { env: { ...process.env, NEEDS: JSON.stringify({ lighthouse: { result: res } }), ALWAYS: '', SELECTABLE: `lighthouse=${sel}`, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' }).status;
  assert.equal(run('false', 'skipped'), 0); assert.equal(run('true', 'success'), 0);
  assert.equal(run('true', 'skipped'), 1); assert.equal(run('true', 'failure'), 1); assert.equal(run('false', 'success'), 1);
});

test('empty or missing two_service output means selected (older selection script, failed classification)', () => {
  assert.equal(verdict('', 'skipped'), 1);
  assert.equal(verdict('', 'success'), 0);
});

test('the workflow wires the cheap-first and PR-only-cancel rules', () => {
  assert.match(wf, /two-service-prepare:\n(?: {4}#.*\n)* {4}needs: \[gate, changes, static\]/, 'two-service-prepare waits for static');
  assert.match(wf, /api-integration:\n {4}needs: \[gate, changes, static\]/, 'api-integration waits for static');
  assert.match(wf, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/, 'cancel only pull_request runs, never main');
  assert.match(wf, /concurrency:\n {2}group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/, 'group is per PR number, per ref on main');
});

test('every workflow that runs on pull_request cancels superseded runs of the same PR only, never main (CB-03)', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = join(here, '..', 'workflows');
  for (const f of readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    const t = readFileSync(join(dir, f), 'utf8');
    const onBlock = /^on:\n((?: {2}.*\n|\n)+)/m.exec(t)?.[1] ?? '';
    if (!/^ {2}pull_request:/m.test(onBlock)) continue;
    const c = /^concurrency:\n(?: {2}.*\n)+/m.exec(t)?.[0];
    assert.ok(c, `${f}: has top-level concurrency`);
    assert.match(c, /group:.*(pull_request\.number|github\.ref|head_ref)/, `${f}: group is per PR or ref`);
    if (/^ {2}push:/m.test(onBlock)) assert.match(c, /cancel-in-progress:.*pull_request/, `${f}: also runs on push, so cancel-in-progress must be PR-only`);
  }
});

test('ci.yml keeps its jobs: every `needs` target exists and the required jobs are all defined (guards against a truncated edit)', () => {
  const jobsText = wf.slice(wf.indexOf('\njobs:\n'));
  const ids = new Set([...jobsText.matchAll(/^ {2}([a-z0-9-]+):\s*$/gm)].map((m) => m[1]));
  for (const must of ['gate', 'secrets', 'api', 'static', 'changes', 'api-integration', 'two-service-prepare', 'two-service-shard', 'two-service', 'workspaces', 'mobile', 'security-edge', 'web-apps', 'playwright-hermetic', 'site-audit', 'lighthouse', 'openapi-compat', 'boot-check', 'ci-required']) assert.ok(ids.has(must), `job ${must} is defined`);
  for (const m of jobsText.matchAll(/^ {4}needs: \[([^\]]*)\]/gm)) for (const n of m[1].split(',').map((x) => x.trim()).filter(Boolean)) assert.ok(ids.has(n), `needs target ${n} exists`);
});
