import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, parseDeployedSha, isProperAncestor, runGate } from './deploy-gate.mjs';

const H = (ch) => ch.repeat(40);
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Decision table from _docs/platform/DEPLOY_DEDUPE_DESIGN_2026-12-28.md section 2.2 (7+ cases).
test('decide: manual workflow_dispatch always proceeds, even when sha equals or is ancestor of deployed', () => {
  const equal = decide({ event: 'workflow_dispatch', ref: H('a'), deployed: H('a'), refIsAncestorOfDeployed: false });
  assert.equal(equal.proceed, true);
  assert.match(equal.reason, /manual dispatch/);
  const stale = decide({ event: 'workflow_dispatch', ref: H('a'), deployed: H('b'), refIsAncestorOfDeployed: true });
  assert.equal(stale.proceed, true);
});

test('decide: no deployed sha known (null/undefined/unparsable) fails safe and proceeds', () => {
  for (const deployed of [null, undefined, '', 'not-a-sha']) {
    const d = decide({ event: 'workflow_run', ref: H('a'), deployed, refIsAncestorOfDeployed: false });
    assert.equal(d.proceed, true);
  }
});

test('decide: ref sha missing or unparsable fails safe and proceeds (every doubt proceeds)', () => {
  for (const ref of [null, undefined, '', 'main', 'abc123']) {
    const d = decide({ event: 'workflow_run', ref, deployed: H('b'), refIsAncestorOfDeployed: false });
    assert.equal(d.proceed, true, `ref=${ref} must proceed`);
  }
});

test('decide: ref equal to deployed is skipped (already deployed, case-insensitive hex)', () => {
  const d = decide({ event: 'workflow_run', ref: H('a').toUpperCase(), deployed: H('a'), refIsAncestorOfDeployed: false });
  assert.equal(d.proceed, false);
  assert.match(d.reason, /already deployed/);
});

test('decide: ref is a proper ancestor of deployed -> skipped (stale re-run of older CI)', () => {
  const d = decide({ event: 'workflow_run', ref: H('a'), deployed: H('b'), refIsAncestorOfDeployed: true });
  assert.equal(d.proceed, false);
  assert.match(d.reason, /newer commit already deployed/);
});

test('decide: descendant ref (ref ahead of deployed, refIsAncestorOfDeployed=false) -> proceeds as new commit', () => {
  const d = decide({ event: 'workflow_run', ref: H('c'), deployed: H('b'), refIsAncestorOfDeployed: false });
  assert.equal(d.proceed, true);
});

test('decide: unrelated/divergent ref (neither ancestor nor equal) -> proceeds', () => {
  const d = decide({ event: 'workflow_run', ref: H('d'), deployed: H('b'), refIsAncestorOfDeployed: false });
  assert.equal(d.proceed, true);
});

test('parseDeployedSha: extracts 40-hex sha from workflow run title; returns null for branch-name dispatch title', () => {
  assert.equal(parseDeployedSha(`Deploy to kx-test @ ${H('b')} (ci push)`), H('b'));
  assert.equal(parseDeployedSha('Deploy to kx-test @ main (workflow_dispatch)'), null);
  assert.equal(parseDeployedSha(''), null);
  assert.equal(parseDeployedSha(undefined), null);
});

function tempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'q456-git-'));
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('checkout', '-q', '-b', 'main');
  writeFileSync(join(dir, 'f.txt'), '1');
  git('add', '.');
  git('commit', '-q', '-m', 'c1');
  const c1 = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'f.txt'), '2');
  git('add', '.');
  git('commit', '-q', '-m', 'c2');
  const c2 = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'f.txt'), '3');
  git('add', '.');
  git('commit', '-q', '-m', 'c3');
  const c3 = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'side', c1);
  writeFileSync(join(dir, 'side.txt'), 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'cAlt');
  const cAlt = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  return { dir, c1, c2, c3, cAlt };
}

test('isProperAncestor on real temp git repo (3 commits + divergent branch): strict ancestry and unknown sha handling', () => {
  const r = tempRepo();
  try {
    assert.equal(isProperAncestor(r.c1, r.c3, { cwd: r.dir }), true);
    assert.equal(isProperAncestor(r.c2, r.c3, { cwd: r.dir }), true);
    assert.equal(isProperAncestor(r.c3, r.c3, { cwd: r.dir }), false, 'equal sha is not a proper ancestor');
    assert.equal(isProperAncestor(r.c3, r.c2, { cwd: r.dir }), false, 'descendant is not ancestor');
    assert.equal(isProperAncestor(r.cAlt, r.c3, { cwd: r.dir }), false, 'divergent branch commit is not ancestor');
    assert.equal(isProperAncestor(H('f'), r.c3, { cwd: r.dir }), false, 'unknown sha object fails safe to false (proceed)');
    assert.equal(isProperAncestor('$(touch /tmp/pwn)', r.c3, { cwd: r.dir }), false, 'non-hex input rejected without shell');
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

function makeExecGh({ runs, jobsByRunId, onJobsCall } = {}) {
  return (endpoint) => {
    const url = String(endpoint);
    if (url.includes('/runs?status=completed')) {
      return JSON.stringify({ workflow_runs: runs });
    }
    if (url.includes('/runs?status=success')) {
      return JSON.stringify({ workflow_runs: runs.filter((r) => r.conclusion === 'success') });
    }
    const m = /actions\/runs\/(\d+)\/jobs/.exec(url);
    if (m) {
      const id = Number(m[1]);
      if (onJobsCall) onJobsCall(id);
      if (!jobsByRunId || !(id in jobsByRunId)) throw new Error(`unexpected jobs fetch for ${id}`);
      return JSON.stringify({ jobs: jobsByRunId[id] });
    }
    throw new Error(`unexpected endpoint ${url}`);
  };
}

// Helper: build a run entry whose build-push job has given status/conclusion/times.
function runWithBuildPush(id, shaOrTitle, { runConclusion = 'success', jobConclusion = 'success', jobStatus = 'completed', startedAt, completedAt, title } = {}) {
  return {
    run: { id, display_title: title ?? `Deploy to kx-test @ ${shaOrTitle} (ci push)`, conclusion: runConclusion, status: 'completed' },
    jobs: [{ name: 'build-push', status: jobStatus, conclusion: jobConclusion, started_at: startedAt, completed_at: completedAt }],
  };
}

test('B1 fixture (IR/deepseek CR): gate-skipped successful run never becomes deployed state — older rerun cannot overwrite newer TEST build', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-b1-'));
  try {
    // Linear chain c1 -> c2 -> c3 (c3 on TEST from real deploy run 888). Gate-skipped rerun of c1 is run 900 (success run, skipped build-push, later time).
    const r888 = runWithBuildPush(888, r.c3, { startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:05:00Z' });
    const r900 = runWithBuildPush(900, r.c1, { runConclusion: 'success', jobConclusion: 'skipped', startedAt: '2027-01-02T10:00:00Z', completedAt: '2027-01-02T10:00:03Z' });
    // API list is created-desc: 900 then 888
    const runs = [r900.run, r888.run];
    const jobsByRunId = { 900: r900.jobs, 888: r888.jobs };
    const out = join(tmpOut, 'o');
    const res = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c2, GITHUB_OUTPUT: out }, cwd: r.dir, execGh: makeExecGh({ runs, jobsByRunId }) });
    assert.equal(res.proceed, false, `rerun of c2 must SKIP against still-deployed c3, got ${JSON.stringify(res)}`);
    assert.match(readFileSync(out, 'utf8'), /proceed=false/);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('B2 fixture (IR/deepseek CR): unparsable newest deploy title (manual rollback by tag v1) NEVER falls back to older title or wrongly skips', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-b2-'));
  try {
    const r888 = runWithBuildPush(888, r.c3, { startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:05:00Z' });
    const r901 = runWithBuildPush(901, 'v1', { title: 'Deploy to kx-test @ v1 (workflow_dispatch)', startedAt: '2027-01-02T09:00:00Z', completedAt: '2027-01-02T09:05:00Z' });
    const runs = [r901.run, r888.run];
    const jobsByRunId = { 901: r901.jobs, 888: r888.jobs };
    const out = join(tmpOut, 'o');
    const res = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c3, GITHUB_OUTPUT: out }, cwd: r.dir, execGh: makeExecGh({ runs, jobsByRunId }) });
    assert.equal(res.proceed, true, `after tag rollback to v1, c3 rerun must proceed (not skip on older c3 title), got ${JSON.stringify(res)}`);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('B3 fixture: latest deploy ordered by build-push job time not run creation order (re-run of older deploy run counts by its new job time)', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-b3-'));
  try {
    // Run 900 created later and lists first by created_at with title c3, but its build-push completed earlier (10:05).
    // Run 888 (older run id) was re-run later: its build-push completed at 12:00 deploying c1. TEST now holds c1.
    const r900NewerTitle = runWithBuildPush(900, r.c3, { startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:05:00Z' });
    const r888Rerun = runWithBuildPush(888, r.c1, { startedAt: '2027-01-03T11:55:00Z', completedAt: '2027-01-03T12:00:00Z' });
    const runs = [r900NewerTitle.run, r888Rerun.run];
    const jobsByRunId = { 900: r900NewerTitle.jobs, 888: r888Rerun.jobs };
    // ref=c2 is DESCENDANT of deployed c1 -> must proceed (would wrongly skip if c3 wrongly assumed deployed)
    const out1 = join(tmpOut, 'o1');
    const res1 = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c2, GITHUB_OUTPUT: out1 }, cwd: r.dir, execGh: makeExecGh({ runs, jobsByRunId }) });
    assert.equal(res1.proceed, true, `deployed is c1 by job time; c2 is newer than c1 so must proceed, got ${JSON.stringify(res1)}`);
    // ref=c0 (c1 ancestor) — make a root commit before c1? c1 is initial commit here, so use ref equal to c1 -> already deployed skip.
    const out2 = join(tmpOut, 'o2');
    const res2 = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c1, GITHUB_OUTPUT: out2 }, cwd: r.dir, execGh: makeExecGh({ runs, jobsByRunId }) });
    assert.equal(res2.proceed, false, `c1 equals re-run deployed sha -> already deployed skip`);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('B4 fixture: build-push ran (pushed/synced) but run failed later (e.g. release) is NOT ignored — latest failed deploy attempt proceeds, never skips older sha', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-b4-'));
  try {
    const r888OldGreen = runWithBuildPush(888, r.c1, { startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:05:00Z' });
    const r902Partial = runWithBuildPush(902, r.c3, { runConclusion: 'failure', jobConclusion: 'success', startedAt: '2027-01-04T10:00:00Z', completedAt: '2027-01-04T10:05:00Z' });
    const runs = [r902Partial.run, r888OldGreen.run];
    const jobsByRunId = { 902: r902Partial.jobs, 888: r888OldGreen.jobs };
    const out = join(tmpOut, 'o');
    // ref == c1 (previous green sha) must NOT be skipped as already-deployed because newer attempt may have changed TEST
    const res = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c1, GITHUB_OUTPUT: out }, cwd: r.dir, execGh: makeExecGh({ runs, jobsByRunId }) });
    assert.equal(res.proceed, true, `partial/failed newer deploy attempt must force proceed for older sha, got ${JSON.stringify(res)}`);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('runGate end-to-end with real git ancestry: normal equal/ancestor skip, descendant/divergent proceed, self-run excluded, jobs failure fails safe', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-e2e-'));
  try {
    const rSelf = runWithBuildPush(999, r.cAlt, { startedAt: '2027-01-03T00:00:00Z', completedAt: '2027-01-03T00:01:00Z' });
    const rMain = runWithBuildPush(888, r.c3, { startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:05:00Z' });
    const runs = [rSelf.run, rMain.run];
    const jobsByRunId = { 999: rSelf.jobs, 888: rMain.jobs };
    const gh = makeExecGh({ runs, jobsByRunId });
    const baseEnv = { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', GITHUB_RUN_ID: '999' };

    // self 999 excluded -> deployed c3 from 888: ref c1 ancestor -> skip
    const g1 = await runGate({ env: { ...baseEnv, REF_SHA: r.c1, GITHUB_OUTPUT: join(tmpOut, 'o1') }, cwd: r.dir, execGh: gh });
    assert.equal(g1.proceed, false);
    assert.match(readFileSync(join(tmpOut, 'o1'), 'utf8'), /proceed=false/);

    // equal c3 -> skip
    const g2 = await runGate({ env: { ...baseEnv, REF_SHA: r.c3, GITHUB_OUTPUT: join(tmpOut, 'o2') }, cwd: r.dir, execGh: gh });
    assert.equal(g2.proceed, false);

    // new commit c4 descendant -> proceed
    execFileSync('git', ['-C', r.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-q', '-m', 'c4']);
    const c4 = execFileSync('git', ['-C', r.dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const g3 = await runGate({ env: { ...baseEnv, REF_SHA: c4, GITHUB_OUTPUT: join(tmpOut, 'o3') }, cwd: r.dir, execGh: gh });
    assert.equal(g3.proceed, true);

    // jobs API throw -> fail safe proceed
    const ghFail = (endpoint) => { if (String(endpoint).includes('/jobs')) throw new Error('jobs api 500'); return JSON.stringify({ workflow_runs: runs.filter((r) => String(endpoint).includes('status=completed') || r.conclusion === 'success') }); };
    const g4 = await runGate({ env: { ...baseEnv, REF_SHA: r.c1, GITHUB_OUTPUT: join(tmpOut, 'o4') }, cwd: r.dir, execGh: ghFail });
    assert.equal(g4.proceed, true);
    assert.match(readFileSync(join(tmpOut, 'o4'), 'utf8'), /proceed=true/);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('runGate fail-safe: gh runs API throw, non-array json, all candidates gate-skipped (window exhausted) -> proceed=true; manual dispatch never calls gh', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-failsafe2-'));
  try {
    const skippedEntry = runWithBuildPush(10, r.c1, { jobConclusion: 'skipped', startedAt: '2027-01-01T00:00:00Z', completedAt: '2027-01-01T00:00:01Z' });
    const cases = [
      { name: 'runs api throws', execGh: () => { throw new Error('HTTP 403 rate limit'); } },
      { name: 'non-array json', execGh: () => JSON.stringify({ nope: 1 }) },
      { name: 'all skipped candidates', execGh: makeExecGh({ runs: [skippedEntry.run], jobsByRunId: { 10: skippedEntry.jobs } }) },
    ];
    let i = 0;
    for (const c of cases) {
      const out = join(tmpOut, `o${i++}`);
      const res = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c1, GITHUB_OUTPUT: out }, cwd: r.dir, execGh: c.execGh });
      assert.equal(res.proceed, true, `${c.name} must proceed`);
      assert.match(readFileSync(out, 'utf8'), /proceed=true/);
    }
    const outD = join(tmpOut, 'od');
    const gD = await runGate({ env: { EVENT_NAME: 'workflow_dispatch', REF_SHA: r.c1, GITHUB_OUTPUT: outD }, cwd: r.dir, execGh: () => { throw new Error('should not be called'); } });
    assert.equal(gD.proceed, true);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('workflow structure: gate job present, build-push gated on gate.proceed with event condition preserved, release skips on skipped build-push, launch guard and concurrency untouched', () => {
  const yml = readFileSync(join(REPO_ROOT, '.github/workflows/deploy-kx-test.yml'), 'utf8');
  const jobsIdx = yml.indexOf('\njobs:\n');
  assert.ok(jobsIdx > 0, 'jobs block present');
  const jobs = yml.slice(jobsIdx);
  const blockOf = (name) => {
    const m = new RegExp(`^  ${name}:\\n`, 'm').exec(jobs);
    assert.ok(m, `job ${name} present`);
    const rest = jobs.slice(m.index + m[0].length);
    const next = rest.search(/^  [a-zA-Z0-9_-]+:\n/m);
    return next === -1 ? rest : rest.slice(0, next);
  };
  const gate = blockOf('gate');
  assert.match(gate, /needs|runs-on:/);
  assert.match(gate, /permissions:\s*\{[^}]*contents:\s*read[^}]*actions:\s*read/);
  assert.match(gate, /proceed:\s*\$\{\{\s*steps\.g\.outputs\.proceed\s*\}\}/);
  assert.match(gate, /fetch-depth:\s*0/);
  assert.match(gate, /node scripts\/ci\/deploy-gate\.mjs/);
  assert.equal(/aws-actions|configure-aws-credentials/.test(gate), false, 'gate job has no AWS credentials');

  const build = blockOf('build-push');
  assert.match(build, /^    needs:\s*gate\s*$/m, 'build-push needs gate');
  assert.match(build, /needs\.gate\.outputs\.proceed\s*!=\s*'false'/, 'build-push if fails open on gate output (proceed != false)');
  assert.equal(/needs\.gate\.outputs\.proceed\s*==\s*'true'/.test(build), false, 'build-push must not fail closed on empty gate output (proceed == true forbidden)');
  assert.match(build, /!cancelled\(\)\s*&&\s*\(/, 'build-push if must start with status function !cancelled() before event clauses so a failed gate does not implicitly skip build-push');
  const gateStepParts = gate.split(/\n {6}- /).slice(1);
  assert.ok(gateStepParts.length >= 2, 'gate has checkout and decision steps');
  for (const st of gateStepParts.slice(0, 2)) {
    assert.match(st, /if:\s*github\.event_name\s*!=\s*'workflow_dispatch'/, 'gate steps skip work on manual dispatch');
  }
  assert.match(build, /github\.event_name == 'workflow_dispatch'/);
  assert.match(build, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(build, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(build, /github\.event\.workflow_run\.event == 'push' \|\| github\.event\.workflow_run\.event == 'workflow_dispatch'/);
  // Launch guard step byte-present and unchanged in build-push
  assert.ok(build.includes('- name: Launch block (fail closed, V20 G19/G20)'));
  assert.ok(build.includes('node scripts/launch-block/launch-guard.mjs --target kx-test:platform --repo kiorly-marketplace --sha "$(git rev-parse HEAD 2>/dev/null || echo unknown)" --resources "$KX_ECR_REGISTRY $WEB_BUCKET $APEX_BUCKET $KL_ADMIN_BUCKET"'));

  const rel = blockOf('release');
  assert.match(rel, /^    needs:\s*build-push\s*$/m);
  assert.match(rel, /if:\s*\$\{\{\s*!cancelled\(\)\s*&&\s*needs\.build-push\.result\s*==\s*'success'\s*\}\}/, 'release must run only when build-push succeeded even if gate job failed earlier');
  assert.ok(yml.includes('group: deploy-kx-test-platform'));
  assert.ok(yml.includes('cancel-in-progress: false'));
});
