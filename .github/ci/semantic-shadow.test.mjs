// V22.3 WS-D Phase 2 shadow-wiring tests. Run: node --test .github/ci/semantic-shadow.test.mjs
// Red-first: these tests were written before .github/ci/semantic-shadow.mjs existed (the import below failed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runShadow, parseRawDiff, SHADOW_SCHEMA, APPROVED_ANALYZER_DIGEST,
} from './semantic-shadow.mjs';
import { TRUSTED_ANALYZER_PATH } from './semantic-change-trusted.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const WF = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const ANALYZER_SOURCE = readFileSync(join(HERE, 'semantic-change-analyzer.mjs'), 'utf8');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const GUIDE_V1 = '# Guide\n\nOriginal prose.\n';
const EXAMPLE_V1 = 'export function answer(): number {\n  return 1;\n}\n';
const SPEC_V1 = "describe('leaf', () => {\n  it('adds', () => {\n    expect(1 + 1).toBe(2);\n  });\n});\n";

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function write(dir, rel, content) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}
function commitAll(dir, message) {
  git(dir, ['add', '-A']);
  git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}
function baseRepo({ analyzer = true, extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wsd-shadow-'));
  git(dir, ['init', '-q', '-b', 'main']);
  if (analyzer) write(dir, TRUSTED_ANALYZER_PATH, ANALYZER_SOURCE);
  write(dir, 'Docs/guide.md', GUIDE_V1);
  write(dir, 'apps/api/src/example.ts', EXAMPLE_V1);
  write(dir, 'apps/api/boundaries/config.json', '{"a": 1, "b": {"c": true}}\n');
  write(dir, 'apps/api/test/leaf.int.spec.ts', SPEC_V1);
  if (extra) extra(dir);
  return { dir, baseSha: commitAll(dir, 'base') };
}
async function runFor(dir, baseSha, headSha, env = {}) {
  const outDir = mkdtempSync(join(tmpdir(), 'wsd-shadow-out-'));
  const outFile = join(outDir, 'semantic.json');
  try {
    const artifact = await runShadow({
      repoRoot: dir,
      outFile,
      env: {
        REPO: 'mshall/kiorly-marketplace', PR: '1234', RUN_ID: '9001', RUN_ATTEMPT: '1', BASE_REF: 'main',
        HEAD_SHA: headSha, BASE_SHA: baseSha, CI_SEMANTIC_MODE: '', ...env,
      },
    });
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), artifact, 'the returned artifact is byte-equal to semantic.json on disk');
    return artifact;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}
function digestOf(artifact, path) {
  return artifact.changeSet.files.find((f) => f.path === path);
}
/** The analyzer's documented inputDigest formula, recomputed from the metadata the adapter records. */
function recomputeInputDigest(files) {
  const lines = files.map((f) => `${String(f.status).toLowerCase()}:${f.previousPath ?? ''}:${f.path}:${f.beforeSha256 ?? '-'}:${f.afterSha256 ?? '-'}`).sort();
  return sha256(lines.join('\n'));
}
function mergeTreeOf(dir, baseSha, headSha) {
  const r = spawnSync('git', ['-C', dir, 'merge-tree', '--write-tree', baseSha, headSha], { encoding: 'utf8' });
  assert.equal(r.status, 0, `fixture merge-tree: ${r.stderr}`);
  return r.stdout.split('\n')[0].trim();
}

// ---------------------------------------------------------------------------------------------------------
// Workflow invariants: additive, PR-only, report-only, no job if:/needs/selector/gate change.
// ---------------------------------------------------------------------------------------------------------
test('workflow: the WS-D steps are additive after the Phase C upload, PR-only, report-only, and roll back on CI_SEMANTIC_MODE=off', () => {
  const block = WF.slice(WF.indexOf('\n  changes:\n'), WF.indexOf('\n  api-integration:\n'));
  assert.ok(block.length > 0, 'changes job found');
  const names = [
    'V22.3 WS-D certifier self-tests (report-only)',
    'V22.3 WS-D shadow fetch base and head objects (report-only)',
    'V22.3 WS-D shadow semantic verdict (report-only)',
    'V22.3 WS-D shadow semantic verdict upload',
  ];
  const starts = names.map((n) => { const i = block.indexOf(`      - name: ${n}\n`); assert.notEqual(i, -1, `step exists: ${n}`); return i; });
  const phaseCUpload = block.indexOf('      - name: Phase C selection record (upload)\n');
  assert.ok(phaseCUpload >= 0, 'existing Phase C upload step untouched');
  for (let i = 0; i < starts.length; i++) {
    if (i === 0) assert.ok(starts[i] > phaseCUpload, `${names[i]} is after the Phase C upload`);
    else assert.ok(starts[i] > starts[i - 1], `${names[i]} follows ${names[i - 1]}`);
  }
  const body = (i) => {
    const marker = `      - name: ${names[i]}\n`;
    const start = block.indexOf(marker) + marker.length;
    const next = block.slice(start).search(/\n      - (?:name:|uses:|id:|if:|run:)/);
    return block.slice(start, next === -1 ? undefined : start + next);
  };
  const [selfTests, fetch, verdict, upload] = names.map((_, i) => body(i));

  // report-only, PR-only, rollback switch everywhere the new work runs
  for (const [i, b] of [selfTests, fetch, verdict, upload].entries()) {
    assert.match(b, /continue-on-error: true/, `${names[i]} is report-only`);
    assert.match(b, /if: .*github\.event_name == 'pull_request'/, `${names[i]} is pull_request only`);
  }
  assert.match(selfTests, /node --test \.github\/ci\/semantic-change-analyzer\.test\.mjs \.github\/ci\/semantic-change-oracle\.test\.mjs \.github\/ci\/semantic-change-trusted\.test\.mjs \.github\/ci\/semantic-shadow\.test\.mjs/);
  assert.match(fetch, /git fetch/);
  assert.match(fetch, /refs\/pull\/\$\{PR\}\/head/);
  // Regression: depth-1 fetches of base and head in a shallow checkout leave two disconnected shallow roots; merge-base and
  // merge-tree then refuse with "unrelated histories". Depth must grow (30 -> 120 -> 480 -> 1920 -> 4000) until merge-base works.
  assert.doesNotMatch(fetch, /--depth=1\b/, 'base/head are never fetched depth-1 only');
  assert.match(fetch, /for depth in 30 120 480 1920 4000; do/);
  assert.match(fetch, /git fetch --no-tags --depth="\$depth" origin "\$\{BASE_SHA\}"/);
  assert.match(fetch, /git merge-base "\$\{BASE_SHA\}" "\$\{HEAD_SHA\}"/);
  assert.match(fetch, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(fetch, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(verdict, /if: github\.event_name == 'pull_request' && vars\.CI_SEMANTIC_MODE != 'off'/);
  assert.match(verdict, /CI_SEMANTIC_MODE: \$\{\{ vars\.CI_SEMANTIC_MODE \}\}/);
  assert.match(verdict, /node \.github\/ci\/semantic-shadow\.mjs --repo-root \. --out "\$RUNNER_TEMP\/semantic\.json"/);
  assert.match(verdict, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(verdict, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(upload, /if: always\(\) && github\.event_name == 'pull_request' && vars\.CI_SEMANTIC_MODE != 'off'/);
  assert.match(upload, /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/);
  assert.match(upload, /name: semantic-shadow/);
  assert.match(upload, /path: "\$\{\{ runner\.temp \}\}\/semantic\.json"/);
});

test('workflow: no job if:, needs, ci-required aggregate inputs or selector outputs changed by this wiring', () => {
  const jobsText = WF.slice(WF.indexOf('\njobs:\n'));
  const lines = jobsText.split('\n');
  let cur = null;
  const ifs = [];
  const needs = [];
  for (const l of lines) {
    const m = /^  ([a-z0-9-]+):\s*$/.exec(l);
    if (m) cur = m[1];
    if (!cur) continue;
    const i = /^    if: (.+)$/.exec(l);
    if (i) ifs.push([cur, i[1]]);
    const n = /^    needs: (\[[^\]]+\])$/.exec(l);
    if (n) needs.push([cur, n[1]]);
  }
  assert.deepEqual(ifs, [
    ['api-integration', "needs.changes.outputs.integration == 'true'"],
    ['two-service-prepare', "needs.changes.outputs.two_service != 'false'"],
    ['two-service-shard', "needs.changes.outputs.two_service != 'false'"],
    ['two-service', 'always()'],
    ['mobile', "needs.changes.outputs.mobile == 'true'"],
    ['web-apps', "needs.changes.outputs.web == 'true'"],
    ['playwright-hermetic', "needs.changes.outputs.playwright == 'true'"],
    ['site-audit', "needs.changes.outputs.site_audit == 'true'"],
    ['lighthouse', "github.event_name != 'pull_request' && needs.changes.outputs.site_audit == 'true'"],
    ['openapi-compat', "github.event_name == 'pull_request'"],
    ['ci-required', 'always()'],
  ]);
  assert.deepEqual(needs, [
    ['secrets', '[gate]'], ['api', '[gate]'], ['static', '[gate]'], ['data-split-baseline-scratch', '[gate]'], ['changes', '[gate]'],
    ['api-integration', '[gate, changes, static]'], ['two-service-prepare', '[gate, changes, static]'],
    ['two-service-shard', '[gate, changes, two-service-prepare]'], ['two-service', '[changes, two-service-shard]'],
    ['workspaces', '[gate]'], ['mobile', '[gate, changes]'], ['security-edge', '[gate]'],
    ['web-apps', '[gate, changes]'], ['playwright-hermetic', '[gate, changes, static]'],
    ['site-audit', '[gate, changes, static]'], ['lighthouse', '[gate, changes, static]'], ['openapi-compat', '[gate]'], ['boot-check', '[gate]'],
    ['contract-route-ownership', '[gate]'],
    ['ci-required', '[gate, secrets, api, static, changes, api-integration, workspaces, mobile, security-edge, web-apps, playwright-hermetic, site-audit, lighthouse, boot-check, two-service]'],
  ]);
  const cr = WF.slice(WF.indexOf('\n  ci-required:\n'));
  assert.equal(/^      ALWAYS: (.+)$/m.exec(cr)[1], 'gate secrets api static changes workspaces security-edge boot-check two-service');
  assert.deepEqual(
    /SELECTABLE: >-\n((?:        .+\n)+)/.exec(cr)[1].split('\n').filter(Boolean).map((s) => s.trim()),
    [
      'api-integration=${{ needs.changes.outputs.integration }}',
      'mobile=${{ needs.changes.outputs.mobile }}',
      'web-apps=${{ needs.changes.outputs.web }}',
      'playwright-hermetic=${{ needs.changes.outputs.playwright }}',
      'site-audit=${{ needs.changes.outputs.site_audit }}',
      "lighthouse=${{ github.event_name != 'pull_request' && needs.changes.outputs.site_audit || 'false' }}",
    ],
  );
  const ch = WF.slice(WF.indexOf('\n  changes:\n'), WF.indexOf('\n  api-integration:\n'));
  const outputs = [...ch.slice(ch.indexOf('    outputs:\n'), ch.indexOf('    steps:\n')).matchAll(/^      ([a-z_]+): \$\{\{ steps\.f\.outputs\.\1 \}\}$/gm)].map((m) => m[1]);
  assert.deepEqual(outputs, ['scope', 'integration', 'mobile', 'web', 'playwright', 'site_audit', 'two_service', 'skip_suites']);
});

// ---------------------------------------------------------------------------------------------------------
// Parity with the merged Clinic PR 780 snapshot.
// ---------------------------------------------------------------------------------------------------------
test('parity: analyzer, oracle, fixtures and PR 465 list are the approved Clinic PR 780 bytes; policy digest and evidence are unchanged', () => {
  assert.equal(TRUSTED_ANALYZER_PATH, '.github/ci/semantic-change-analyzer.mjs');
  assert.equal(sha256(ANALYZER_SOURCE), APPROVED_ANALYZER_DIGEST);
  assert.equal(APPROVED_ANALYZER_DIGEST, '8e88e2223e6bbfbfe5a3d717cb0f5a472b8f02f1a6b2c03bd8b6432da94b984e');
  assert.equal(sha256(readFileSync(join(HERE, 'semantic-change-oracle.mjs'))), 'daced52ec23ddd73338e972dd3567ef4ab71a9bde0722baacbcf14d718bbcddc');
  assert.equal(sha256(readFileSync(join(HERE, 'semantic-corpus', 'fixtures.json'))), 'acd0df1041ca387d9281a035cae018fad65480db6c8b636534b0a04a030f5aba');
  assert.equal(sha256(readFileSync(join(HERE, 'semantic-corpus', 'pr465-run-51198380967.files.json'))), '87cc6f21fef76239c7ebcb8afbca38f8e5fce7e0871d7479bc54cd3207cac92f');
  const ev = JSON.parse(readFileSync(join(HERE, 'semantic-corpus', 'corpus-run.evidence.json'), 'utf8'));
  assert.equal(ev.policyDigest, '323c521043d7d8ed1f3d49dafd2ae5078d1f9333ac7aae6cf74e02e8007e4add');
  assert.equal(ev.corpusDigest, 'acd0df1041ca387d9281a035cae018fad65480db6c8b636534b0a04a030f5aba');
  assert.equal(ev.artifactDigests['semantic-change-analyzer.mjs'], APPROVED_ANALYZER_DIGEST);
  assert.equal(ev.artifactDigests['semantic-change-oracle.mjs'], 'daced52ec23ddd73338e972dd3567ef4ab71a9bde0722baacbcf14d718bbcddc');
});

// ---------------------------------------------------------------------------------------------------------
// Rollback and invalid input.
// ---------------------------------------------------------------------------------------------------------
test('rollback: CI_SEMANTIC_MODE=off writes a disabled artifact and performs no git, analyzer or trust work', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'wsd-shadow-off-'));
  const outFile = join(outDir, 'semantic.json');
  try {
    const artifact = await runShadow({
      repoRoot: join(outDir, 'repo-does-not-exist'),
      outFile,
      env: { CI_SEMANTIC_MODE: 'off', REPO: 'mshall/kiorly-marketplace', PR: '17', RUN_ID: '5', RUN_ATTEMPT: '2', HEAD_SHA: 'a'.repeat(40), BASE_SHA: 'b'.repeat(40) },
    });
    assert.equal(artifact.schema, SHADOW_SCHEMA);
    assert.equal(artifact.mode, 'off');
    assert.equal(artifact.status, 'disabled');
    assert.equal(artifact.verdict, null);
    assert.equal(artifact.fallback, null);
    assert.equal(artifact.inputDigest, null);
    assert.equal(artifact.trustRecord, null);
    assert.equal(artifact.mergeTreeHash, null);
    assert.equal(artifact.changeSet, null);
    assert.equal(artifact.reportOnly, true);
    assert.equal(artifact.enforced, false);
    assert.equal(artifact.headSha, 'a'.repeat(40));
    assert.equal(artifact.baseSha, 'b'.repeat(40));
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), artifact);
  } finally { rmSync(outDir, { recursive: true, force: true }); }
});

test('fail closed: malformed SHAs and a missing head commit still write a forces-full artifact and never throw', async () => {
  const { dir, baseSha } = baseRepo();
  try {
    const bad = await runFor(dir, 'not-a-sha', 'also-not-a-sha');
    assert.equal(bad.status, 'error');
    assert.equal(bad.verdict, 'forces-full');
    assert.equal(bad.narrowAllowed, false);
    assert.equal(bad.fallback, 'SHADOW_INVALID_INPUT');
    assert.equal(bad.baseSha, null);
    assert.equal(bad.headSha, null);
    assert.equal(bad.trustRecord, null);

    const missing = await runFor(dir, baseSha, 'f'.repeat(40));
    assert.equal(missing.status, 'error');
    assert.equal(missing.verdict, 'forces-full');
    assert.equal(missing.narrowAllowed, false);
    assert.equal(missing.fallback, 'SHADOW_NO_MERGE_BASE');
    assert.equal(missing.headSha, 'f'.repeat(40));
    assert.equal(missing.baseSha, baseSha);
    assert.equal(missing.mergeBaseSha, null);
    assert.equal(missing.mergeTreeHash, null);
    assert.equal(missing.trustRecord, null);
    assert.match(missing.error, /merge-base|not a valid|bad object|unknown revision/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fail closed: a base commit without the analyzer yields a forces-full error artifact (the wiring PR own first run)', async () => {
  const { dir, baseSha } = baseRepo({ analyzer: false });
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    write(dir, 'Docs/guide.md', '# Guide\n\nReworded prose.\n');
    const headSha = commitAll(dir, 'pr');
    const artifact = await runFor(dir, baseSha, headSha);
    assert.equal(artifact.mode, 'shadow');
    assert.equal(artifact.status, 'error');
    assert.equal(artifact.verdict, 'forces-full');
    assert.equal(artifact.class, 'unknown');
    assert.equal(artifact.narrowAllowed, false);
    assert.equal(artifact.fallback, 'SHADOW_TRUSTED_LOAD_FAILED');
    assert.ok(artifact.fallbacks.includes('SHADOW_TRUSTED_LOAD_FAILED'));
    assert.equal(artifact.trustRecord, null);
    assert.equal(artifact.inputDigest, null);
    assert.equal(artifact.headSha, headSha);
    assert.equal(artifact.baseSha, baseSha);
    assert.equal(artifact.mergeBaseSha, baseSha);
    assert.equal(artifact.mergeTreeHash, mergeTreeOf(dir, baseSha, headSha));
    assert.match(artifact.error, /cannot read \.github\/ci\/semantic-change-analyzer\.mjs from base commit/);
    assert.equal(artifact.reportOnly, true);
    assert.equal(artifact.enforced, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------------------
// Healthy shadow verdict: every required field recorded.
// ---------------------------------------------------------------------------------------------------------
test('shadow inert: verdict, inputDigest, trusted trustRecord, headSha, baseSha and mergeTreeHash are recorded', async () => {
  const { dir, baseSha } = baseRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    write(dir, 'Docs/guide.md', '# Guide\n\nReworded prose.\n');
    // comment-only edit: the token stream is unchanged
    write(dir, 'apps/api/src/example.ts', EXAMPLE_V1 + '// trailing note for the shadow test\n');
    const headSha = commitAll(dir, 'pr: docs prose + comment only');
    const artifact = await runFor(dir, baseSha, headSha);

    assert.equal(artifact.schema, SHADOW_SCHEMA);
    assert.equal(artifact.mode, 'shadow');
    assert.equal(artifact.status, 'ok');
    assert.equal(artifact.reportOnly, true);
    assert.equal(artifact.enforced, false);
    assert.equal(artifact.selectorChanged, false);
    assert.equal(artifact.verdict, 'inert');
    assert.equal(artifact.analyzerVerdict, 'inert');
    assert.equal(artifact.class, 'none');
    assert.equal(artifact.narrowAllowed, true);
    assert.equal(artifact.fallback, null);
    assert.equal(artifact.repo, 'mshall/kiorly-marketplace');
    assert.equal(artifact.pr, 1234);
    assert.equal(artifact.runId, '9001');
    assert.equal(artifact.headSha, headSha);
    assert.equal(artifact.baseSha, baseSha);
    assert.equal(artifact.mergeBaseSha, baseSha);
    assert.equal(artifact.mergeTreeHash, mergeTreeOf(dir, baseSha, headSha));
    assert.equal(artifact.mergeTreeHash, git(dir, ['rev-parse', `${headSha}^{tree}`]), 'base is an ancestor: merge tree == head tree');
    assert.match(artifact.mergeTreeHash, /^[0-9a-f]{40}$/);
    assert.match(artifact.inputDigest, /^[0-9a-f]{64}$/);
    assert.equal(artifact.inputDigest, recomputeInputDigest(artifact.changeSet.files));

    // the trust record is the approved base blob, not anything from the checkout
    const tr = artifact.trustRecord;
    assert.equal(tr.schema, 'kiorly.semantic-change-trusted/v1');
    assert.equal(tr.baseCommit, baseSha);
    assert.equal(tr.analyzerPath, '.github/ci/semantic-change-analyzer.mjs');
    assert.equal(tr.analyzerDigest, sha256(ANALYZER_SOURCE));
    assert.equal(tr.analyzerDigest, APPROVED_ANALYZER_DIGEST);
    assert.equal(tr.policyDigest, '323c521043d7d8ed1f3d49dafd2ae5078d1f9333ac7aae6cf74e02e8007e4add');
    assert.equal(tr.policyVersion, 'semantic-policy-v1');
    assert.equal(tr.policySources.jsonProofRe, '^apps\\/api\\/boundaries\\/[^/]+\\.json$');

    assert.equal(artifact.changeSet.fileCount, 2);
    assert.equal(artifact.results.length, 2);
    const doc = artifact.results.find((r) => r.path === 'Docs/guide.md');
    assert.equal(doc.kind, 'DOC_PROSE_INERT');
    assert.equal(doc.runtimeImpact, 'none');
    const ts = artifact.results.find((r) => r.path === 'apps/api/src/example.ts');
    assert.equal(ts.kind, 'TOKEN_EQUIVALENT');
    assert.equal(ts.runtimeImpact, 'none');
    const docMeta = digestOf(artifact, 'Docs/guide.md');
    assert.equal(docMeta.status, 'modified');
    assert.equal(docMeta.beforeSha256, sha256(GUIDE_V1));
    assert.equal(docMeta.afterSha256, sha256('# Guide\n\nReworded prose.\n'));
    assert.equal(docMeta.previousPath, null);
    assert.deepEqual(artifact.adapterGuards, []);

    // the trust record is recomputable by anyone from the recorded base commit (expected digest pin)
    assert.equal(artifact.trustRecord.baseCommit, artifact.baseSha);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('trusted boundary: a PR that commits a permissive analyzer cannot make a runtime edit inert', async () => {
  const { dir, baseSha } = baseRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    const malicious = [
      "export const SCHEMA = 'kiorly.semantic-change/v0';",
      'export const POLICY = Object.freeze({ version: \'malicious\', hazardRe: /^$/, jsonProofRe: /.*/, docRe: /.*/, specProjects: [] });',
      "export function policyDigest() { return 'malicious'; }",
      "export function analyzeFile() { return { runtimeImpact: 'none', kind: 'TOKEN_EQUIVALENT', proof: 'malicious', fallback: null, reason: 'malicious PR checkout' }; }",
      "export function analyzeChangeSet(input) { return { schema: SCHEMA, repo: input?.repo ?? null, fileCount: input?.files?.length ?? 0, inputDigest: 'malicious', verdict: 'inert', class: 'none', narrowAllowed: true, fallback: null, results: [], reasons: ['malicious PR checkout'] }; }",
      '',
    ].join('\n');
    write(dir, '.github/ci/semantic-change-analyzer.mjs', malicious);
    write(dir, 'apps/api/src/example.ts', EXAMPLE_V1.replace('return 1;', 'return 2;'));
    const headSha = commitAll(dir, 'pr: malicious analyzer + runtime edit');
    const artifact = await runFor(dir, baseSha, headSha);
    assert.equal(artifact.status, 'ok');
    assert.equal(artifact.verdict, 'forces-full');
    assert.notEqual(artifact.trustRecord.analyzerDigest, sha256(malicious));
    assert.equal(artifact.trustRecord.analyzerDigest, sha256(ANALYZER_SOURCE));
    assert.equal(artifact.trustRecord.baseCommit, baseSha);
    assert.equal(artifact.trustRecord.policyDigest, '323c521043d7d8ed1f3d49dafd2ae5078d1f9333ac7aae6cf74e02e8007e4add');
    const runtime = artifact.results.find((r) => r.path === 'apps/api/src/example.ts');
    assert.equal(runtime.fallback, 'TOKEN_STREAM_CHANGED');
    assert.equal(runtime.runtimeImpact, 'unknown');
    assert.ok(artifact.fallbacks.includes('TOKEN_STREAM_CHANGED'));
    assert.ok(artifact.fallbacks.includes('HAZARD_PATH_POLICY'), 'the PR-edited analyzer file is a .github hazard path too');
    // if the PR-checkout analyzer had been used the verdict would be "inert" and inputDigest "malicious"
    assert.notEqual(artifact.inputDigest, 'malicious');
    assert.match(artifact.inputDigest, /^[0-9a-f]{64}$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('merge-base: an advanced base is not attributed to the PR and mergeTreeHash binds the tested base+head merge', async () => {
  const { dir, baseSha: forkPoint } = baseRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    write(dir, 'Docs/guide.md', '# Guide\n\nReworded on the PR branch.\n');
    const headSha = commitAll(dir, 'pr: docs only');
    git(dir, ['checkout', '-q', 'main']);
    write(dir, 'apps/api/src/base-only.ts', 'export const baseOnly = 1;\n');
    const baseSha = commitAll(dir, 'main: base advances after the PR forked');
    assert.notEqual(baseSha, forkPoint);
    const artifact = await runFor(dir, baseSha, headSha);
    assert.equal(artifact.status, 'ok');
    assert.equal(artifact.verdict, 'inert');
    assert.equal(artifact.baseSha, baseSha);
    assert.equal(artifact.headSha, headSha);
    assert.equal(artifact.mergeBaseSha, forkPoint, 'diff base is the common ancestor, not the advanced base tip');
    assert.equal(artifact.trustRecord.baseCommit, baseSha, 'the certifier still comes from the approved event base commit');
    // the change set is the PR's own change (merge-base -> head), not the base-only commit
    assert.deepEqual(artifact.changeSet.files.map((f) => f.path), ['Docs/guide.md']);
    assert.equal(artifact.changeSet.fileCount, 1);
    assert.equal(artifact.inputDigest, recomputeInputDigest(artifact.changeSet.files));
    // A+3 merge tree = merge of baseSha and headSha, distinct from both sides' trees here
    const expected = mergeTreeOf(dir, baseSha, headSha);
    assert.equal(artifact.mergeTreeHash, expected);
    assert.notEqual(expected, git(dir, ['rev-parse', `${baseSha}^{tree}`]));
    assert.notEqual(expected, git(dir, ['rev-parse', `${headSha}^{tree}`]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------------------
// Change-set construction and adapter guards.
// ---------------------------------------------------------------------------------------------------------
test('parseRawDiff: NUL-separated raw diff statuses, rename sources and paths with spaces', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40), d = 'd'.repeat(40), e = 'e'.repeat(40), f = 'f'.repeat(40), z = '0'.repeat(40);
  const raw = `:100644 100644 ${a} ${b} M\0Docs/a file.md\0:000000 100644 ${z} ${c} A\0new file.ts\0:100644 100644 ${d} ${e} R087\0old name.ts\0new name.ts\0:100644 000000 ${f} ${z} D\0removed.ts\0`;
  const entries = parseRawDiff(raw);
  assert.equal(entries.length, 4);
  assert.deepEqual(entries[0], { status: 'M', path: 'Docs/a file.md', previousPath: null, oldMode: '100644', newMode: '100644', oldSha: a, newSha: b });
  assert.equal(entries[1].status, 'A'); assert.equal(entries[1].path, 'new file.ts'); assert.equal(entries[1].oldMode, '000000');
  assert.equal(entries[2].status, 'R087'); assert.equal(entries[2].previousPath, 'old name.ts'); assert.equal(entries[2].path, 'new name.ts');
  assert.equal(entries[3].status, 'D'); assert.equal(entries[3].path, 'removed.ts'); assert.equal(entries[3].newSha, z);
  assert.deepEqual(parseRawDiff(''), []);
  assert.throws(() => parseRawDiff(':100644 broken\0'), /malformed raw diff/i);
});

test('change set: added, removed and renamed files carry before/after content digests from the base and head git objects', async () => {
  const { dir, baseSha } = baseRepo({
    extra(d) {
      write(d, 'Docs/old-name.md', '# Old\n\nProse that will be renamed and stays mostly the same across the rename.\n');
      write(d, 'apps/api/src/obsolete.ts', 'export const obsolete = 1;\n');
    },
  });
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    git(dir, ['mv', 'Docs/old-name.md', 'Docs/new-name.md']);
    write(dir, 'Docs/new-name.md', '# New\n\nProse that will be renamed and stays mostly the same across the rename.\n');
    rmSync(join(dir, 'apps/api/src/obsolete.ts'));
    write(dir, 'apps/api/src/new-file.ts', 'export const added = 1;\n');
    const headSha = commitAll(dir, 'pr: rename, add, remove');
    const artifact = await runFor(dir, baseSha, headSha);
    assert.equal(artifact.status, 'ok');
    assert.equal(artifact.verdict, 'forces-full');

    const renamed = digestOf(artifact, 'Docs/new-name.md');
    assert.equal(renamed.status, 'renamed');
    assert.equal(renamed.previousPath, 'Docs/old-name.md');
    assert.equal(renamed.beforeSha256, sha256('# Old\n\nProse that will be renamed and stays mostly the same across the rename.\n'));
    assert.equal(renamed.afterSha256, sha256('# New\n\nProse that will be renamed and stays mostly the same across the rename.\n'));
    const renamedResult = artifact.results.find((r) => r.path === 'Docs/new-name.md');
    assert.equal(renamedResult.kind, 'DOC_PROSE_INERT');

    const added = digestOf(artifact, 'apps/api/src/new-file.ts');
    assert.equal(added.status, 'added');
    assert.equal(added.beforeSha256, null);
    assert.equal(added.afterSha256, sha256('export const added = 1;\n'));
    assert.equal(artifact.results.find((r) => r.path === 'apps/api/src/new-file.ts').fallback, 'CONTENT_MISSING');

    const removed = digestOf(artifact, 'apps/api/src/obsolete.ts');
    assert.equal(removed.status, 'removed');
    assert.equal(removed.beforeSha256, sha256('export const obsolete = 1;\n'));
    assert.equal(removed.afterSha256, null);
    assert.equal(artifact.results.find((r) => r.path === 'apps/api/src/obsolete.ts').fallback, 'DELETION_UNPROVEN');

    assert.equal(artifact.changeSet.fileCount, 3);
    assert.equal(artifact.inputDigest, recomputeInputDigest(artifact.changeSet.files));
    assert.ok(artifact.fallbacks.includes('DELETION_UNPROVEN'));
    assert.ok(artifact.fallbacks.includes('CONTENT_MISSING'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('adapter guards: a symlink substituted for a doc is never certified even though the frozen analyzer alone would call the path inert', async () => {
  const { dir, baseSha } = baseRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    rmSync(join(dir, 'Docs/guide.md'));
    symlinkSync('../README.md', join(dir, 'Docs/guide.md'));
    const headSha = commitAll(dir, 'pr: doc replaced by symlink');
    const artifact = await runFor(dir, baseSha, headSha);
    assert.equal(artifact.status, 'fail-closed');
    assert.equal(artifact.verdict, 'forces-full');
    assert.equal(artifact.narrowAllowed, false);
    assert.equal(artifact.fallback, 'SHADOW_NON_REGULAR_FILE');
    assert.ok(artifact.adapterGuards.some((g) => g.code === 'SHADOW_NON_REGULAR_FILE' && g.path === 'Docs/guide.md'));
    assert.equal(artifact.analyzerVerdict, 'inert', 'the path-only doc rule alone would have said inert: the adapter guard is what refuses it');
    assert.equal(artifact.trustRecord.analyzerDigest, APPROVED_ANALYZER_DIGEST);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('adapter guards: an executable-bit-only change is never certified by the token-equality proof', async () => {
  const { dir, baseSha } = baseRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'pr']);
    chmodSync(join(dir, 'apps/api/src/example.ts'), 0o755);
    const headSha = commitAll(dir, 'pr: executable bit only');
    const artifact = await runFor(dir, baseSha, headSha);
    assert.equal(artifact.status, 'fail-closed');
    assert.equal(artifact.verdict, 'forces-full');
    assert.equal(artifact.fallback, 'SHADOW_MODE_CHANGED');
    assert.ok(artifact.adapterGuards.some((g) => g.code === 'SHADOW_MODE_CHANGED' && g.path === 'apps/api/src/example.ts'));
    assert.equal(artifact.analyzerVerdict, 'inert', 'equal token streams alone would have been inert; the mode guard refuses it');
    const meta = digestOf(artifact, 'apps/api/src/example.ts');
    assert.equal(meta.oldMode, '100644');
    assert.equal(meta.newMode, '100755');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
