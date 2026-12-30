// Offline tests for the AH-C2 criterion 14 negative control (queue row Q-451): the step script scripts/ah-c2/c14-negative-control.mjs and
// its dispatch-only workflow .github/workflows/c14-negative-control.yml. No network, no secret, no database; the real .github/ci/aggregate.sh
// is spawned (bash + jq), the Clinic bypass scanner is replaced by a stand-in that reports `continue-on-error` jobs the same way.
// Run: node --test scripts/ah-c2/c14-negative-control.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SCRIPT = join(HERE, 'c14-negative-control.mjs');
const WORKFLOW = join(ROOT, '.github', 'workflows', 'c14-negative-control.yml');
const CI = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const HEAD = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
const SEEDED_ID = 'ci.yml#c14-seeded-bypass:continue-on-error';
const load = () => import('./c14-negative-control.mjs');

/** Stand-in for the Clinic scanWorkflowExclusions: one `<file>#<job>:continue-on-error` id per job that sets it to anything but false. */
function fakeScan(file, text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (at < 0) throw new Error(`${file}: no jobs:`);
  const out = []; let job = null;
  for (const l of lines.slice(at + 1)) {
    const j = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (j) { job = j[1]; continue; }
    const c = /^\s+continue-on-error:\s*(\S+)/.exec(l);
    if (job && c && c[1] !== 'false') out.push({ id: `${file}#${job}:continue-on-error`, kind: 'continue-on-error' });
  }
  return out;
}

async function control(overrides = {}) {
  const { runControl, CLINIC_SCANNER } = await load();
  return runControl({ root: ROOT, env: { PATH: process.env.PATH, GITHUB_SHA: HEAD }, scan: fakeScan, scannerHead: CLINIC_SCANNER.ref, ...overrides });
}

function fakeAggregate(body) {
  const dir = mkdtempSync(join(tmpdir(), 'c14-agg-'));
  const file = join(dir, 'aggregate.sh');
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  return { file, clean: () => rmSync(dir, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------- the control step

test('RED at the test head: the real ci-required aggregate and the bypass scanner both reject their seeded violations (exit 1)', async () => {
  const r = await control();
  assert.equal(r.red, true, r.lines.join('\n'));
  assert.equal(r.code, 1);
  assert.ok(r.lines.some((l) => /^ci-required aggregate: RED on seeded gate=failure \(exit [1-9]/.test(l)), r.lines.join('\n'));
  assert.ok(r.lines.includes(`bypass scanner: RED on seeded ${SEEDED_ID}`), r.lines.join('\n'));
  assert.match(r.lines.at(-1), /^NEGATIVE CONTROL RED: /);
});

test('the positive control runs first in the same step: both baselines are green before any seeded input', async () => {
  const r = await control();
  const firstSeeded = r.lines.findIndex((l) => /RED on seeded/.test(l));
  const positives = r.lines.map((l, i) => [l, i]).filter(([l]) => /^positive control: /.test(l));
  assert.equal(positives.length, 3, r.lines.join('\n'));
  assert.ok(positives.every(([, i]) => i < firstSeeded), r.lines.join('\n'));
  assert.ok(positives.some(([l]) => /ci-required aggregate green on the clean baseline/.test(l)));
  assert.ok(positives.some(([l]) => /bypass scanner reads ci\.yml/.test(l)));
});

test('NOT RED (exit 0) when GITHUB_SHA is missing or not 40 hex', async () => {
  for (const sha of [undefined, '', 'abc', HEAD.slice(0, 39)]) {
    const r = await control({ env: { PATH: process.env.PATH, ...(sha === undefined ? {} : { GITHUB_SHA: sha }) } });
    assert.equal(r.red, false); assert.equal(r.code, 0);
    assert.match(r.lines.at(-1), /^NEGATIVE CONTROL NOT RED: GITHUB_SHA/);
  }
});

test('NOT RED when the checked-out tree is not the run head', async () => {
  const other = HEAD.replace(/^./, (c) => (c === '0' ? '1' : '0'));
  const r = await control({ env: { PATH: process.env.PATH, GITHUB_SHA: other } });
  assert.equal(r.red, false); assert.equal(r.code, 0);
  assert.match(r.lines.at(-1), /is not the run head/);
});

test('NOT RED when the bypass scanner is missing or is not the pinned Clinic scanner', async () => {
  const missing = await control({ scan: undefined });
  assert.equal(missing.red, false); assert.match(missing.lines.at(-1), /bypass scanner/);
  const moved = await control({ scannerHead: 'f'.repeat(40) });
  assert.equal(moved.red, false); assert.match(moved.lines.at(-1), /not the pinned/);
});

test('NOT RED when the aggregate stays green on the seeded failure (a gate that cannot go red)', async () => {
  const agg = fakeAggregate('exit 0');
  try {
    const r = await control({ aggregatePath: agg.file });
    assert.equal(r.red, false); assert.equal(r.code, 0);
    assert.match(r.lines.at(-1), /stayed green with gate=failure seeded/);
  } finally { agg.clean(); }
});

test('NOT RED when the aggregate is already red on the clean baseline (an always-red gate proves nothing)', async () => {
  const agg = fakeAggregate('exit 1');
  try {
    const r = await control({ aggregatePath: agg.file });
    assert.equal(r.red, false); assert.equal(r.code, 0);
    assert.match(r.lines.at(-1), /not green on the clean baseline/);
  } finally { agg.clean(); }
});

test('NOT RED when the bypass scanner misses the seeded continue-on-error job', async () => {
  const r = await control({ scan: () => [] });
  assert.equal(r.red, false); assert.equal(r.code, 0);
  assert.match(r.lines.at(-1), /bypass scanner missed the seeded ci\.yml#c14-seeded-bypass:continue-on-error/);
});

test('NOT RED when the scanner baseline already reports the seeded id, or the scanner throws', async () => {
  const pre = await control({ scan: (f, t) => [...fakeScan(f, t), { id: SEEDED_ID, kind: 'continue-on-error' }] });
  assert.equal(pre.red, false); assert.match(pre.lines.at(-1), /baseline already reports/);
  const boom = await control({ scan: () => { throw new Error('workflow ci.yml not parseable: tab indentation'); } });
  assert.equal(boom.red, false); assert.equal(boom.code, 0);
  assert.match(boom.lines.at(-1), /control could not run: workflow ci\.yml not parseable/);
});

// ---------------------------------------------------------------- pure helpers

test('ciRequiredSpec reads needs, ALWAYS and SELECTABLE of the ci-required job in ci.yml, and every needed job is judged', async () => {
  const { ciRequiredSpec } = await load();
  const s = ciRequiredSpec(CI);
  assert.ok(s.needs.length >= 10, JSON.stringify(s));
  assert.equal(s.always[0], 'gate');
  assert.ok(s.selectable.includes('api-integration') && s.selectable.includes('lighthouse'), JSON.stringify(s));
  assert.deepEqual([...new Set([...s.always, ...s.selectable])].sort(), [...s.needs].sort());
});

test('ciRequiredSpec refuses a workflow without a ci-required job or without its lists', async () => {
  const { ciRequiredSpec } = await load();
  assert.throws(() => ciRequiredSpec('name: x\non:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest\n'), /no ci-required job/);
  assert.throws(() => ciRequiredSpec('jobs:\n  ci-required:\n    runs-on: ubuntu-latest\n'), /needs/);
  assert.throws(() => ciRequiredSpec('jobs:\n  ci-required:\n    needs: [a, b]\n    env:\n      SELECTABLE: >-\n        b=true\n'), /ALWAYS/);
});

test('seedBypass adds exactly one continue-on-error job and leaves the input untouched', async () => {
  const { seedBypass, SEEDED_JOB } = await load();
  assert.equal(SEEDED_JOB, 'c14-seeded-bypass');
  const seeded = seedBypass(CI);
  assert.notEqual(seeded, CI);
  assert.equal(seeded.split('\n').length, CI.split('\n').length + 5);
  const added = fakeScan('ci.yml', seeded).map((e) => e.id).filter((id) => !fakeScan('ci.yml', CI).map((e) => e.id).includes(id));
  assert.deepEqual(added, [SEEDED_ID]);
  assert.throws(() => seedBypass('name: x\n'), /jobs:/);
});

// ---------------------------------------------------------------- CLI polarity

test('CLI: no GITHUB_SHA exits 0 (NOT RED) and prints the ::error:: alarm line', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NEGATIVE CONTROL NOT RED/);
  assert.match(r.stdout, /::error::c14 negative control did not go red/);
});

test('CLI: at the run head but without the pinned Clinic scanner checkout exits 0 (fail closed, never red by accident)', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_SHA: HEAD } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NEGATIVE CONTROL NOT RED: .*bypass scanner/);
  assert.match(r.stdout, /::error::c14 negative control did not go red/);
});

// ---------------------------------------------------------------- the workflow

const wf = () => readFileSync(WORKFLOW, 'utf8');
const body = (text) => text.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
const block = (text, key) => { const ls = text.split('\n'); const at = ls.findIndex((l) => l === `${key}:`); assert.ok(at >= 0, `top-level ${key}:`); const out = []; for (const l of ls.slice(at + 1)) { if (/^\S/.test(l)) break; if (l.trim() !== '' && !l.trim().startsWith('#')) out.push(l); } return out; };

test('workflow: workflow_dispatch is the only trigger (no push, pull_request, schedule; no inputs)', () => {
  const text = wf();
  assert.deepEqual(block(text, 'on'), ['  workflow_dispatch:']);
  assert.doesNotMatch(body(text).join('\n'), /\b(pull_request|pull_request_target|push|schedule|workflow_call|workflow_run|merge_group):/);
});

test('workflow: top-level permissions contents: read only, no job-level permissions, no secrets or tokens', () => {
  const text = wf();
  assert.deepEqual(block(text, 'permissions'), ['  contents: read']);
  assert.equal(body(text).filter((l) => /^\s*permissions:/.test(l)).length, 1);
  assert.doesNotMatch(body(text).join('\n'), /secrets\.|\bsecrets:|github\.token|GITHUB_TOKEN|\btoken:/);
});

test('workflow: one job named c14-negative-control, no bypass shape, actions pinned by sha, credentials never persisted', () => {
  const text = wf();
  assert.match(text, /^name: c14-negative-control$/m);
  assert.deepEqual(block(text, 'jobs').filter((l) => /^ {2}\S/.test(l)), ['  c14-negative-control:']);
  assert.doesNotMatch(body(text).join('\n'), /continue-on-error|^\s+if:|\|\||exit 0|set \+e/m);
  const uses = [...text.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 2 && uses.every((u) => /@[0-9a-f]{40}$/.test(u)), uses.join(', '));
  const checkouts = uses.filter((u) => u.startsWith('actions/checkout@')).length;
  assert.equal([...text.matchAll(/persist-credentials: false/g)].length, checkouts);
  assert.match(text, /run: node scripts\/ah-c2\/c14-negative-control\.mjs\s*$/m);
});

test('workflow: the Clinic scanner checkout is the public repo at the exact pin the script verifies, sparse to the scanner files', async () => {
  const { CLINIC_SCANNER } = await load();
  const text = wf();
  assert.match(CLINIC_SCANNER.ref, /^[0-9a-f]{40}$/);
  assert.match(text, new RegExp(`repository: ${CLINIC_SCANNER.repo}\\n\\s+ref: ${CLINIC_SCANNER.ref}\\n\\s+path: ${CLINIC_SCANNER.dir}\\n`));
  for (const f of CLINIC_SCANNER.files) assert.match(text, new RegExp(`^\\s+${f.replace(/[.]/g, '\\.')}$`, 'm'));
});

test('workflow: never a required check (ci.yml does not reference it, ci-required needs are untouched)', async () => {
  assert.doesNotMatch(CI, /c14-negative-control/);
  const { ciRequiredSpec } = await load();
  assert.ok(!ciRequiredSpec(CI).needs.includes('c14-negative-control'));
});
