// Phase C recorder tests (W495). node --test .github/ci/test-phase-c.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyFiles, classifyFile, sampleDecision, jobGroup, groupResults, compare, computeStats, renderTable, parseJsonl, CLASSES, DEFAULT_RATES } from './phase-c/lib.mjs';
import { buildSelection, parseOutputs } from './phase-c/record-selection.mjs';
import { collect, finalize, dispatchShadow, isLiveShadowRequest, MAX_SHADOW_ATTEMPTS, SHADOW_STALE_H } from './phase-c/collect.mjs';
import { decide } from './changed-zones.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const wf = readFileSync(join(here, '..', 'workflows', 'ci.yml'), 'utf8');

test('every one of the ten founder classes is produced by some path, unknown paths are ambiguous', () => {
  const sample = { docs: 'Docs/X.md', ui: 'apps/web/src/a.tsx', backend: 'apps/api/src/analytics/analytics.service.ts', 'shared-library': 'libs/x/index.ts', api: 'apps/api/src/analytics/analytics.controller.ts', database: 'apps/api/prisma/schema.prisma', financial: 'apps/api/src/payouts/payout.service.ts', security: 'apps/api/src/auth/auth.service.ts', 'cross-repo': 'apps/api/test-two-service/provider.ref', ambiguous: 'somewhere/new.txt' };
  for (const c of CLASSES) assert.ok(classifyFile(sample[c]).has(c), `${c} from ${sample[c]}`);
  assert.deepEqual(classifyFiles(['somewhere/new.txt']).classes, ['ambiguous']);
  assert.equal(classifyFiles([]).primary, 'ambiguous');
  assert.ok(classifyFiles(['.github/workflows/ci.yml']).classes.includes('ci-infra'));
  const mixed = classifyFiles(['Docs/X.md', 'apps/api/src/billing/billing.service.ts']);
  assert.equal(mixed.primary, 'financial', 'highest-risk class wins as primary');
  assert.ok(!classifyFile('Docs/payments.md').has('financial'), 'a doc about payments is a doc');
});

test('sampling: full selection never needs a shadow, high-risk narrowed PRs are always sampled, others are deterministic at the stated rate', () => {
  const narrowed = { integration: true, mobile: false, web: false, playwright: false, site_audit: false, two_service: false };
  const full = { integration: true, mobile: true, web: true, playwright: true, site_audit: true, two_service: true };
  assert.equal(sampleDecision({ pr: 1, classes: ['financial'], selected: full }).sampled, false);
  for (const c of ['financial', 'security', 'database', 'cross-repo', 'shared-library', 'ambiguous', 'ci-infra']) for (let pr = 1; pr <= 50; pr++) assert.equal(sampleDecision({ pr, classes: [c, 'backend'], selected: narrowed }).sampled, true, `${c} always`);
  assert.deepEqual(sampleDecision({ pr: 77, classes: ['docs'], selected: narrowed }), sampleDecision({ pr: 77, classes: ['docs'], selected: narrowed }));
  for (const c of Object.keys(DEFAULT_RATES)) {
    let n = 0; for (let pr = 1; pr <= 4000; pr++) if (sampleDecision({ pr, classes: [c], selected: narrowed }).sampled) n++;
    assert.ok(Math.abs(n / 4000 - DEFAULT_RATES[c]) < 0.04, `${c} rate ${n / 4000} ~ ${DEFAULT_RATES[c]}`);
  }
  assert.equal(sampleDecision({ pr: 5, classes: ['docs'], selected: narrowed, forced: true }).sampled, true === false, 'force-full on a narrowed selection is not a thing, forced PRs arrive with full selection');
});

test('job names from real runs map to the selection groups; one failed shard fails the group', () => {
  assert.equal(jobGroup('api-integration (7)'), 'api-integration');
  assert.equal(jobGroup('two-service shard 3/10'), 'two-service');
  assert.equal(jobGroup('two-service-prepare'), 'two-service');
  assert.equal(jobGroup('patient mobile app (typecheck, jest, test users)'), 'mobile');
  assert.equal(jobGroup('web, ops, widget, public site (unit, build, budgets, bundle hygiene)'), 'web-apps');
  assert.equal(jobGroup('deep links + widget (Playwright)'), 'playwright-hermetic');
  assert.equal(jobGroup('SEO audit + Lighthouse (public site)'), 'site-audit');
  assert.equal(jobGroup('secrets'), 'secrets');
  const g = groupResults([{ name: 'api-integration (1)', conclusion: 'success' }, { name: 'api-integration (2)', conclusion: 'failure' }, { name: 'api-integration (3)', conclusion: 'success' }]);
  assert.equal(g['api-integration'], 'failure');
});

const sel = (o = {}) => ({ selected: { integration: true, mobile: false, web: false, playwright: false, site_audit: false, two_service: false }, classes: ['backend'], scope: 'partial', skip_suites_count: 3, touched: { api: true, mobile: false, web: false }, ...o });
test('compare: a skipped job that fails in the full run is a missed-failure candidate; partial suite selection is flagged; clean pairs are OK', () => {
  const ok = compare({ selection: sel(), prGroups: { 'api-integration': 'success' }, fullGroups: { 'api-integration': 'success', 'two-service': 'success', mobile: 'success' } });
  assert.equal(ok.status, 'OK'); assert.equal(ok.accurate, true);
  const miss = compare({ selection: sel(), prGroups: { 'api-integration': 'success' }, fullGroups: { 'api-integration': 'success', 'two-service': 'failure' } });
  assert.equal(miss.status, 'MISSED_CANDIDATE'); assert.deepEqual(miss.missed_candidates, [{ job: 'two-service', kind: 'skipped-by-selection', full: 'failure' }]);
  const part = compare({ selection: sel(), prGroups: { 'api-integration': 'success' }, fullGroups: { 'api-integration': 'failure' } });
  assert.equal(part.missed_candidates[0].kind, 'partial-suite-selection');
  const alwaysOn = compare({ selection: sel(), prGroups: {}, fullGroups: { secrets: 'failure' } });
  assert.equal(alwaysOn.status, 'OK'); assert.equal(alwaysOn.other_full_failures[0].job, 'secrets');
});
test('compare: false-positive candidates need the group selected, passing both times, its paths untouched and no global fallback', () => {
  const s = sel({ selected: { integration: true, mobile: true, web: false, playwright: false, site_audit: false, two_service: false }, touched: { api: true, mobile: false, web: false } });
  const r = compare({ selection: s, prGroups: { 'api-integration': 'success', mobile: 'success' }, fullGroups: { 'api-integration': 'success', mobile: 'success' } });
  assert.deepEqual(r.false_positive_candidates, [{ job: 'mobile' }]);
  const g = compare({ selection: { ...s, classes: ['shared-library'] }, prGroups: { 'api-integration': 'success', mobile: 'success' }, fullGroups: { 'api-integration': 'success', mobile: 'success' } });
  assert.equal(g.false_positive_candidates.length, 0, 'global fallback is conservative by design, not a false positive');
});

test('selection record: parses the real step output format, unknown output fails closed to run, classes and sampling attached', () => {
  const out = 'scope=partial\nintegration=true\nmobile=false\nweb=false\nplaywright=false\nsite_audit=false\ntwo_service=false\nskip_suites<<__SKIP__\ntest/a.int.spec.ts\ntest/b.int.spec.ts\n__SKIP__\n';
  const o = parseOutputs(out); assert.deepEqual(o.skip_suites, ['test/a.int.spec.ts', 'test/b.int.spec.ts']);
  const r = buildSelection({ files: ['apps/api/src/billing/billing.service.ts'], outputs: o, env: { PR: '9', HEAD_SHA: 'abc', BASE_REF: 'main', RUN_ID: '5', REPO: 'x/y' }, now: '2026-12-26T00:00:00Z' });
  assert.equal(r.primary_class, 'financial'); assert.equal(r.narrowed, true); assert.equal(r.sampled, true); assert.equal(r.skip_suites_count, 2);
  assert.deepEqual(r.skipped_groups.sort(), ['mobile', 'playwright-hermetic', 'site-audit', 'two-service', 'web-apps']);
  const unk = buildSelection({ files: ['x'], outputs: parseOutputs('scope=partial\n'), env: { PR: '1' } });
  assert.equal(unk.narrowed, false, 'missing outputs are treated as run');
});

const clock = { start: '2026-12-26T10:00:00Z' };
const cmpEv = (pr, classes, over = {}) => [
  { type: 'selection', pr, narrowed: true, sampled: true, classes },
  { type: 'comparison', pr, missed_candidates: [], false_positive_candidates: [], pr_run: { runner_min: 37, duration_s: 900, queue_s: 60 }, full_run: { source: 'main', runner_min: 111 }, ...over },
];
test('counters start at 0 of 7 days and 0 of 30 PRs and never claim completion early', () => {
  const z = computeStats({ events: [], clock, now: clock.start });
  assert.equal(z.days_elapsed, 0); assert.equal(z.prs_sampled_compared, 0); assert.equal(z.ready_for_coordinator_review, false);
  assert.match(renderTable(z), /0 of 7/); assert.match(renderTable(z), /0 of 30/);
  assert.equal(computeStats({ events: [], clock: null }).ready_for_coordinator_review, false, 'no clock = never ready');
  const ev = []; let pr = 1;
  for (const c of CLASSES) for (let k = 0; k < 3; k++) ev.push(...cmpEv(pr++, [c]));
  assert.equal(computeStats({ events: ev, clock, now: '2026-12-30T10:00:00Z' }).ready_for_coordinator_review, false, '30 PRs but only 4 days');
  const done = computeStats({ events: ev, clock, now: '2027-01-02T10:00:00Z' });
  assert.equal(done.prs_sampled_compared, 30); assert.equal(done.days_elapsed, 7); assert.equal(done.ready_for_coordinator_review, true);
  assert.equal(computeStats({ events: ev.slice(2), clock, now: '2027-01-02T10:00:00Z' }).ready_for_coordinator_review, false, '28 PRs and a class below minimum');
});
test('an open missed candidate blocks readiness until triaged; a confirmed miss blocks it permanently', () => {
  const ev = []; let pr = 1;
  for (const c of CLASSES) for (let k = 0; k < 3; k++) ev.push(...cmpEv(pr++, [c]));
  ev.push(...cmpEv(99, ['backend'], { missed_candidates: [{ job: 'two-service', kind: 'skipped-by-selection', full: 'failure' }] }));
  const at = '2027-01-05T00:00:00Z';
  let s = computeStats({ events: ev, clock, now: at }); assert.equal(s.missed.open_candidates, 1); assert.equal(s.ready_for_coordinator_review, false); assert.ok(s.classification_accuracy < 1);
  s = computeStats({ events: [...ev, { type: 'triage', pr: 99, verdict: 'flake' }], clock, now: at }); assert.equal(s.missed.explained, 1); assert.equal(s.ready_for_coordinator_review, true);
  s = computeStats({ events: [...ev, { type: 'triage', pr: 99, verdict: 'confirmed_miss' }], clock, now: at }); assert.equal(s.missed.confirmed, 1); assert.equal(s.ready_for_coordinator_review, false);
});
test('ledger parse rejects a corrupted line (append-only file must stay JSON lines)', () => {
  assert.equal(parseJsonl('{"a":1}\n\n{"b":2}\n').length, 2);
  assert.throws(() => parseJsonl('{"a":1}\nnot json\n'), /line 2/);
});

// ---- collector with a fake gh
const fakeGh = ({ prs, runsBySha = {}, mainRuns = {}, artifacts = {}, jobsByRun = {}, posts = [] }) => ({
  api: (path) => {
    if (path.startsWith('pulls?')) return prs;
    let m = /^actions\/runs\?head_sha=(\w+)&event=pull_request/.exec(path); if (m) return { workflow_runs: runsBySha[m[1]] ?? [] };
    m = /^actions\/workflows\/ci\.yml\/runs\?head_sha=(\w+)/.exec(path); if (m) return { workflow_runs: mainRuns[m[1]] ?? [] };
    m = /^actions\/runs\/(\d+)$/.exec(path); if (m) return { id: Number(m[1]), conclusion: 'success', created_at: '2026-12-26T10:00:00Z', updated_at: '2026-12-26T10:30:00Z' };
    throw new Error(`unexpected ${path}`);
  },
  jobs: (id) => jobsByRun[id] ?? [],
  download: (id) => artifacts[id] ?? null, post: (p, f) => posts.push([p, f]), del: () => {},
});
const J = (name, c, s = '2026-12-26T10:01:00Z', e = '2026-12-26T10:11:00Z') => ({ name, conclusion: c, started_at: s, completed_at: e });
const selEv = (pr, extra = {}) => JSON.stringify({ v: 1, type: 'selection', ts: 'x', pr, run_id: 100 + pr, head_sha: `h${pr}`, classes: ['backend'], primary_class: 'backend', scope: 'partial', selected: { integration: true, mobile: false, web: false, playwright: false, site_audit: false, two_service: false }, skip_suites_count: 0, touched: { api: true, mobile: false, web: false }, narrowed: true, sampled: true, ...extra });
const pr = (n, merged = '2026-12-26T11:00:00Z') => ({ number: n, merged_at: merged, merge_commit_sha: `m${n}`, head: { sha: `h${n}` } });
const ciRun = (id, over = {}) => ({ id, name: 'ci', status: 'completed', conclusion: 'success', created_at: '2026-12-26T10:00:00Z', updated_at: '2026-12-26T10:30:00Z', ...over });

test('collector: pairs the PR selection with the exact main push run, flags the miss, skips PRs without an artifact', async () => {
  const gh = fakeGh({
    prs: [pr(1), pr(2)],
    runsBySha: { h1: [ciRun(101)], h2: [ciRun(102)] }, artifacts: { 101: selEv(1) },
    mainRuns: { m1: [ciRun(900, { event: 'push', created_at: '2026-12-26T11:01:00Z', updated_at: '2026-12-26T11:40:00Z' })] },
    jobsByRun: { 101: [J('api-integration (1)', 'success'), J('two-service shard 1/10', 'skipped')], 900: [J('api-integration (1)', 'success'), J('two-service shard 1/10', 'failure'), J('secrets', 'success')] },
  });
  const c = collect({ gh, events: [], clock, now: '2026-12-26T14:00:00Z' });
  const { final } = await finalize({ gh, collected: c, events: [], now: '2026-12-26T14:00:00Z' });
  assert.deepEqual(final.map((e) => `${e.type}:${e.pr}`), ['selection:1', 'comparison:1', 'skip:2']);
  const cmp = final[1]; assert.equal(cmp.status, 'MISSED_CANDIDATE'); assert.equal(cmp.full_run.source, 'main'); assert.equal(cmp.full_run.runner_min, 30);
  assert.equal(cmp.pr_run.queue_s, 60); assert.match(final[2].reason, /no phase-c-selection artifact/);
  const again = collect({ gh, events: final, clock, now: '2026-12-26T15:00:00Z' });
  assert.deepEqual(again.out, [], 'idempotent: nothing appended twice');
});
test('collector: shadow run only after the wait, only without a completed main run, capped per day, never twice, never for full or unsampled PRs', async () => {
  const mk = (extra) => fakeGh({ prs: [pr(1), pr(2), pr(3), pr(4)], runsBySha: { h1: [ciRun(101)], h2: [ciRun(102)], h3: [ciRun(103)], h4: [ciRun(104)] }, artifacts: { 101: selEv(1), 102: selEv(2), 103: selEv(3, { narrowed: false, sampled: false }), 104: selEv(4, { sampled: false }) }, ...extra });
  const early = collect({ gh: mk({}), events: [], clock, now: '2026-12-26T11:30:00Z' });
  assert.equal(early.out.filter((e) => e.type === 'shadow_requested').length, 0, 'main push run gets 90 min first');
  const late = collect({ gh: mk({}), events: [], clock, now: '2026-12-26T14:00:00Z', cfg: { maxShadowPerDay: 1 } });
  assert.deepEqual(late.out.filter((e) => e.type === 'shadow_requested').map((e) => e.pr), [1], 'cap of 1 per day defers PR 2');
  assert.ok(late.log.some((l) => /cap 1\/day/.test(l)));
  const inflight = collect({ gh: mk({ mainRuns: { m1: [ciRun(5, { event: 'push', status: 'in_progress', conclusion: null })] } }), events: [], clock, now: '2026-12-26T14:00:00Z' });
  assert.ok(!inflight.out.some((e) => e.type === 'shadow_requested' && e.pr === 1), 'a main run in flight is waited for');
  const cancelled = collect({ gh: mk({ mainRuns: { m1: [ciRun(5, { event: 'push', conclusion: 'cancelled' })] } }), events: [], clock, now: '2026-12-26T14:00:00Z' });
  assert.ok(cancelled.out.some((e) => e.type === 'shadow_requested' && e.pr === 1), 'a cancelled (coalesced) main run does not count as a comparator');
  const twice = collect({ gh: mk({}), events: late.out, clock, now: '2026-12-26T15:00:00Z', cfg: { maxShadowPerDay: 9 } });
  assert.ok(!twice.out.some((e) => e.type === 'shadow_requested' && e.pr === 1), 'not requested twice within the 6 h stale window (see the stale-retry test for the later retry)');
});
test('collector: merged PRs before the clock start are not recorded', () => {
  const gh = fakeGh({ prs: [pr(1, '2026-12-25T23:00:00Z')] });
  assert.deepEqual(collect({ gh, events: [], clock, now: '2026-12-26T14:00:00Z' }).out, []);
});

// ---- rollback to conservative
const aggregate = (needs, selectable) => spawnSync(join(here, 'aggregate.sh'), { env: { ...process.env, NEEDS: JSON.stringify(needs), ALWAYS: 'gate', SELECTABLE: selectable, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' }).status;
test('rollback: CI_FORCE_FULL=true makes every selectable group run, even for a PR that is otherwise narrowed; the aggregate then requires them all', () => {
  const webOnly = ['apps/web/src/a.tsx'];
  const saved = { a: process.env.CI_FORCE_FULL, b: process.env.CI_FORCE_FULL_CLASSES };
  try {
    delete process.env.CI_FORCE_FULL; delete process.env.CI_FORCE_FULL_CLASSES;
    const base = decide(webOnly); assert.equal(base.integration, false); assert.equal(base.twoService, false); assert.equal(base.scope, 'web-only');
    process.env.CI_FORCE_FULL = 'true';
    const forced = decide(webOnly);
    for (const k of ['integration', 'mobile', 'web', 'playwright', 'siteAudit', 'twoService']) assert.equal(forced[k], true, `${k} forced on`);
    assert.equal(forced.scope, 'full'); assert.deepEqual(forced.skipSuites, []); assert.match(forced.reasons.join(' '), /CI_FORCE_FULL/);
    process.env.CI_FORCE_FULL = 'false'; assert.equal(decide(webOnly).integration, false, 'any value but true leaves selection alone');
    // what the forced selection means for ci-required: a forced-on group that is skipped must FAIL the aggregate
    const sel = 'api-integration=true web-apps=true';
    assert.equal(aggregate({ gate: { result: 'success' }, 'api-integration': { result: 'success' }, 'web-apps': { result: 'success' } }, sel), 0);
    assert.equal(aggregate({ gate: { result: 'success' }, 'api-integration': { result: 'skipped' }, 'web-apps': { result: 'success' } }, sel), 1, 'selected but skipped = fail');
  } finally { for (const [k, v] of [['CI_FORCE_FULL', saved.a], ['CI_FORCE_FULL_CLASSES', saved.b]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});
test('rollback by class: CI_FORCE_FULL_CLASSES restores the full suite only for PRs in that class', () => {
  const saved = process.env.CI_FORCE_FULL_CLASSES;
  try {
    process.env.CI_FORCE_FULL_CLASSES = 'ui';
    const ui = decide(['apps/web/src/a.tsx']); assert.equal(ui.scope, 'full'); assert.equal(ui.twoService, true); assert.match(ui.reasons.join(' '), /CI_FORCE_FULL_CLASSES: ui/);
    process.env.CI_FORCE_FULL_CLASSES = 'financial,security';
    assert.equal(decide(['apps/web/src/a.tsx']).scope, 'web-only', 'other classes keep the selective behaviour');
    assert.equal(decide(['apps/web/src/payments/checkout.tsx']).scope, 'full', 'the restricted class is full');
  } finally { if (saved === undefined) delete process.env.CI_FORCE_FULL_CLASSES; else process.env.CI_FORCE_FULL_CLASSES = saved; }
});

test('workflow wiring: the switch variables reach the changes step, the record step is report-only, ci-required is unchanged by the recorder', () => {
  assert.match(wf, /CI_FORCE_FULL: \$\{\{ vars\.CI_FORCE_FULL \}\}/);
  assert.match(wf, /CI_FORCE_FULL_CLASSES: \$\{\{ vars\.CI_FORCE_FULL_CLASSES \}\}/);
  const rec = /- name: Phase C selection record[\s\S]*?(?=\n  \S|\n      - name: (?!Phase C))/.exec(wf)?.[0] ?? '';
  assert.match(rec, /continue-on-error: true/); assert.match(rec, /record-selection\.mjs/);
  const needs = /ci-required:[\s\S]*?needs: \[([^\]]+)\]/.exec(wf)[1];
  assert.ok(!/phase-c/i.test(needs), 'the recorder is not a required check');
  assert.match(wf, /workflow_dispatch:/);
});

test('pr594-test-only-int-spec: an api integration spec is test-only (not ambiguous, not high-risk) and still narrows', () => {
  const f = 'apps/api/test/seed-dev-guard.int.spec.ts';
  assert.deepEqual(classifyFiles([f]).classes, ['test-only']); assert.ok(!classifyFile(f).has('ambiguous'));
  const narrowed = { integration: true, mobile: false, web: false, playwright: false, site_audit: false, two_service: false };
  assert.equal(sampleDecision({ pr: 594, classes: ['test-only'], selected: narrowed }).sampled, true, 'unlisted class rate defaults to 1: always sampled');
  assert.ok(!CLASSES.includes('test-only'), 'readiness coverage list is unchanged');
});

// ---- committed regression tests for the V22.4 fixes (review of PR 680)
const clean = (fn) => { const saved = [process.env.CI_FORCE_FULL, process.env.CI_FORCE_FULL_CLASSES]; delete process.env.CI_FORCE_FULL; delete process.env.CI_FORCE_FULL_CLASSES; try { fn(); } finally { for (const [k, v] of [['CI_FORCE_FULL', saved[0]], ['CI_FORCE_FULL_CLASSES', saved[1]]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } } };
test('unmatched-path-full-fallback: ambiguous paths that base narrowed now run everything, with the reason', () => clean(() => {
  for (const f of ['apps/api/test/growth-helpers.ts', 'apps/api/test/two-service.ts', 'some/unknown/path.bin']) {
    const r = decide([f]);
    assert.equal(r.scope, 'full', f);
    for (const k of ['integration', 'twoService', 'mobile', 'web', 'playwright', 'siteAudit']) assert.equal(r[k], true, `${f}: ${k}`);
    assert.deepEqual(r.skipSuites, []); assert.match(r.reasons.join(' '), /ambiguous classification \(/);
  }
  process.env.CI_FORCE_FULL = 'true'; assert.match(decide(['some/unknown/path.bin']).reasons[0], /CI_FORCE_FULL=true/, 'rollback switch wins the reason');
  delete process.env.CI_FORCE_FULL; process.env.CI_FORCE_FULL_CLASSES = 'ambiguous'; assert.match(decide(['some/unknown/path.bin']).reasons[0], /CI_FORCE_FULL_CLASSES: ambiguous/);
}));
test('sampling: a PR with a test-only spec plus a backend file is still always sampled (it was ambiguous before the label)', () => {
  const narrowed = { integration: true, mobile: false, web: false, playwright: false, site_audit: false, two_service: false };
  for (let pr = 1; pr <= 200; pr++) assert.equal(sampleDecision({ pr, classes: classifyFiles(['apps/api/test/a.int.spec.ts', 'apps/api/src/x/x.service.ts']).classes, selected: narrowed }).sampled, true);
});
const shEv = { v: 1, type: 'shadow_requested', ts: 't', pr: 588, merge_sha: 'm', branch: 'phase-c-shadow/pr-588', reason: 'r' };
test('dispatchShadow: failure keeps fields and the full error and is not live; success returns the request; "already exists" still dispatches; other ref errors do not dispatch', () => {
  const long = `Resource not accessible by integration ${'x'.repeat(400)}`;
  const f = dispatchShadow({ post: () => { throw new Error(long); } }, shEv);
  assert.equal(f.type, 'shadow_dispatch_failed'); assert.equal(f.error, long); assert.equal(isLiveShadowRequest(f), false);
  for (const k of ['pr', 'merge_sha', 'branch', 'ts', 'reason']) assert.equal(f[k], shEv[k], k);
  assert.equal(shEv.type, 'shadow_requested', 'input not mutated');
  const calls = []; assert.equal(dispatchShadow({ post: (p) => calls.push(p) }, shEv), shEv); assert.deepEqual(calls, ['git/refs', 'actions/workflows/ci.yml/dispatches']);
  const c2 = []; assert.equal(dispatchShadow({ post: (p) => { c2.push(p); if (p === 'git/refs') throw new Error('Reference already exists (HTTP 422)'); } }, shEv).type, 'shadow_requested'); assert.equal(c2.length, 2);
  const c3 = []; const o = dispatchShadow({ post: (p) => { c3.push(p); throw new Error('HTTP 403 forbidden'); } }, shEv); assert.equal(o.type, 'shadow_dispatch_failed'); assert.deepEqual(c3, ['git/refs'], 'no dispatch after a real ref error');
  const c4 = []; assert.equal(dispatchShadow({ post: (p) => { c4.push(p); if (p !== 'git/refs') throw new Error('dispatch 422'); } }, shEv).type, 'shadow_dispatch_failed', 'dispatch error after a good ref is a failure too');
});
const sg = (extra = {}, prs = [pr(1)]) => fakeGh({ prs, runsBySha: Object.fromEntries(prs.map((p) => [`h${p.number}`, [ciRun(100 + p.number)]])), artifacts: Object.fromEntries(prs.map((p) => [100 + p.number, selEv(p.number)])), ...extra });
const failedAt = (n, h) => ({ v: 1, type: 'shadow_dispatch_failed', ts: `2026-12-26T${h}:00:00Z`, pr: n, merge_sha: `m${n}`, branch: `phase-c-shadow/pr-${n}`, error: 'e' });
const liveAt = (n, ts) => ({ v: 1, type: 'shadow_requested', ts, pr: n, merge_sha: `m${n}`, branch: `phase-c-shadow/pr-${n}` });
const NOW = '2026-12-26T14:00:00Z';
const reqs = (r) => r.out.filter((e) => e.type === 'shadow_requested');
test('failed events and legacy dispatch_error events do not consume the daily cap and are retried', () => {
  assert.equal(isLiveShadowRequest({ type: 'shadow_requested', dispatch_error: 'x' }), false); assert.equal(isLiveShadowRequest({ type: 'shadow_dispatch_failed' }), false);
  assert.equal(reqs(collect({ gh: sg(), events: [failedAt(1, '10')], clock, now: NOW, cfg: { maxShadowPerDay: 1 } })).length, 1, 'retry despite cap 1 consumed by nothing');
  const legacy = { ...liveAt(1, '2026-12-26T13:26:08Z'), dispatch_error: 'Resource not accessible by integrati' };
  assert.equal(reqs(collect({ gh: sg(), events: [legacy], clock, now: NOW })).length, 1);
  const withLive = collect({ gh: sg({}, [pr(1), pr(2)]), events: [liveAt(9, '2026-12-26T12:00:00Z')], clock, now: NOW, cfg: { maxShadowPerDay: 1 } });
  assert.equal(reqs(withLive).length, 0, 'a live request today still consumes the cap'); assert.ok(withLive.log.some((l) => /cap 1\/day/.test(l)));
});
test('stale window: live request younger than 6 h waits, older than 6 h with no run is retried', () => {
  assert.equal(SHADOW_STALE_H, 6);
  const w = collect({ gh: sg(), events: [liveAt(1, '2026-12-26T08:00:01Z')], clock, now: NOW }); assert.equal(reqs(w).length, 0); assert.ok(w.log.some((l) => /waiting/.test(l)));
  assert.equal(reqs(collect({ gh: sg(), events: [liveAt(1, '2026-12-26T07:59:59Z')], clock, now: NOW })).length, 1);
});
test('per-PR attempt cap: live + failed attempts exhaust at 3', () => {
  assert.equal(MAX_SHADOW_ATTEMPTS, 3);
  for (const evs of [[failedAt(1, '01'), failedAt(1, '02'), failedAt(1, '03')], [failedAt(1, '01'), failedAt(1, '02'), liveAt(1, '2026-12-26T03:00:00Z')]]) {
    const r = collect({ gh: sg(), events: evs, clock, now: NOW }); assert.equal(reqs(r).length, 0); assert.ok(r.log.some((l) => /exhausted \(3\/3\)/.test(l)));
  }
  assert.equal(reqs(collect({ gh: sg(), events: [failedAt(1, '01'), failedAt(1, '02')], clock, now: NOW })).length, 1, 'third attempt allowed');
});
test('bounded dispatch: with every dispatch failing, each run requests at most maxShadow, each PR at most 3 attempts in total', () => {
  const prs = Array.from({ length: 10 }, (_, i) => pr(i + 1)); let events = []; let total = 0;
  for (let run = 0; run < 20; run++) {
    const r = collect({ gh: sg({}, prs), events, clock, now: `2026-12-26T${String(12 + (run % 12)).padStart(2, '0')}:00:00Z`.replace(/^2026-12-26T(\d\d)/, '2026-12-26T$1'), cfg: { maxShadowPerDay: 4 } });
    const q = reqs(r); assert.ok(q.length <= 4, `run ${run}: ${q.length} <= 4`); total += q.length;
    events = [...events, ...r.out.filter((e) => e.type !== 'shadow_requested'), ...q.map((e) => ({ ...e, type: 'shadow_dispatch_failed', error: 'e' }))];
  }
  assert.equal(total, 30, '10 PRs x 3 attempts then nothing');
});
