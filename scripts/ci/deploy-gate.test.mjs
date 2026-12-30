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

test('runGate end-to-end with real git ancestry: older CI rerun skipped, equal skipped, newest/divergent proceeds; self-run excluded', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-out-'));
  try {
    const listResponse = {
      workflow_runs: [
        { id: 999, display_title: `Deploy to kx-test @ ${r.cAlt} (workflow_dispatch)` },
        { id: 888, display_title: `Deploy to kx-test @ ${r.c3} (ci push)` },
      ],
    };
    const execGh = (endpoint) => {
      assert.ok(String(endpoint).includes('workflows/deploy-kx-test.yml/runs?status=success'), `endpoint: ${endpoint}`);
      return JSON.stringify(listResponse);
    };
    const baseEnv = { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', GITHUB_RUN_ID: '999', GITHUB_OUTPUT: join(tmpOut, 'o1') };
    // self run 999 excluded -> deployed comes from run 888 (c3): ref c1 is ancestor of c3 -> skip
    const g1 = await runGate({ env: { ...baseEnv, REF_SHA: r.c1 }, cwd: r.dir, execGh });
    assert.equal(g1.proceed, false, `expected stale skip, got ${JSON.stringify(g1)}`);
    assert.match(readFileSync(baseEnv.GITHUB_OUTPUT, 'utf8'), /proceed=false/);

    // equal to c3 -> skip
    const out2 = join(tmpOut, 'o2');
    const g2 = await runGate({ env: { ...baseEnv, GITHUB_OUTPUT: out2, REF_SHA: r.c3 }, cwd: r.dir, execGh });
    assert.equal(g2.proceed, false);

    // descendant: make a new commit ahead of c3
    execFileSync('git', ['-C', r.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-q', '-m', 'c4']);
    const c4 = execFileSync('git', ['-C', r.dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const out3 = join(tmpOut, 'o3');
    const g3 = await runGate({ env: { ...baseEnv, GITHUB_OUTPUT: out3, REF_SHA: c4 }, cwd: r.dir, execGh });
    assert.equal(g3.proceed, true, `newer commit must proceed: ${JSON.stringify(g3)}`);
    assert.match(readFileSync(out3, 'utf8'), /proceed=true/);

    // divergent branch tip -> proceed (not ancestor)
    const out4 = join(tmpOut, 'o4');
    const g4 = await runGate({ env: { ...baseEnv, GITHUB_OUTPUT: out4, REF_SHA: r.cAlt }, cwd: r.dir, execGh });
    assert.equal(g4.proceed, true);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('runGate fail-safe: gh API throw, empty runs list, or unparsable title -> proceed=true and exit clean output', async () => {
  const r = tempRepo();
  const tmpOut = mkdtempSync(join(tmpdir(), 'q456-failsafe-'));
  try {
    const cases = [
      { name: 'api throws', execGh: () => { throw new Error('HTTP 403 rate limit'); } },
      { name: 'empty runs', execGh: () => JSON.stringify({ workflow_runs: [] }) },
      { name: 'non-array json', execGh: () => JSON.stringify({ nope: 1 }) },
      { name: 'branch title unparsable', execGh: () => JSON.stringify({ workflow_runs: [{ id: 1, display_title: 'Deploy to kx-test @ feature-x (workflow_dispatch)' }] }) },
    ];
    let i = 0;
    for (const c of cases) {
      const out = join(tmpOut, `o${i++}`);
      const res = await runGate({ env: { EVENT_NAME: 'workflow_run', REPO: 'mshall/kiorly-marketplace', REF_SHA: r.c1, GITHUB_OUTPUT: out }, cwd: r.dir, execGh: c.execGh });
      assert.equal(res.proceed, true, `${c.name} must proceed`);
      assert.match(readFileSync(out, 'utf8'), /proceed=true/);
    }
    // manual dispatch never even calls gh
    const outD = join(tmpOut, 'od');
    const gD = await runGate({ env: { EVENT_NAME: 'workflow_dispatch', REF_SHA: r.c1, GITHUB_OUTPUT: outD }, cwd: r.dir, execGh: () => { throw new Error('should not be called'); } });
    assert.equal(gD.proceed, true);
    assert.match(readFileSync(outD, 'utf8'), /proceed=true/);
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
  assert.match(build, /needs\.gate\.outputs\.proceed\s*==\s*'true'/, 'build-push if requires proceed == true');
  assert.match(build, /github\.event_name == 'workflow_dispatch'/);
  assert.match(build, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(build, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(build, /github\.event\.workflow_run\.event == 'push' \|\| github\.event\.workflow_run\.event == 'workflow_dispatch'/);
  // Launch guard step byte-present and unchanged in build-push
  assert.ok(build.includes('- name: Launch block (fail closed, V20 G19/G20)'));
  assert.ok(build.includes('node scripts/launch-block/launch-guard.mjs --target kx-test:platform --repo kiorly-marketplace --sha "$(git rev-parse HEAD 2>/dev/null || echo unknown)" --resources "$KX_ECR_REGISTRY $WEB_BUCKET $APEX_BUCKET $KL_ADMIN_BUCKET"'));

  const rel = blockOf('release');
  assert.match(rel, /^    needs:\s*build-push\s*$/m);
  assert.equal(/^    if:/m.test(rel), false, 'release has no if override so skipped build-push skips release');
  assert.ok(yml.includes('group: deploy-kx-test-platform'));
  assert.ok(yml.includes('cancel-in-progress: false'));
});
