// W882 C2: trusted policy boundary — load the analyzer + policy from the APPROVED BASE commit, never from the PR checkout.
// Run: node --test .github/ci/semantic-change-trusted.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTrustedAnalyzer, resolveBaseCommit, readBaseAnalyzerSource, trustRecord, TRUSTED_ANALYZER_PATH } from './semantic-change-trusted.mjs';
import { POLICY, policyDigest, HAZARD_RE, JSON_PROOF_RE, SPEC_PROJECTS, SCHEMA } from './semantic-change-analyzer.mjs';
import { loadCorpus } from './run-semantic-corpus.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ANALYZER_SOURCE = readFileSync(fileURLToPath(new URL('./semantic-change-analyzer.mjs', import.meta.url)), 'utf8');
const MVP = 'mshall/kiorly-marketplace';
const pr594 = () => loadCorpus().fixtures.find((x) => x.id === 'pr594-leaf-int-spec').files[0];

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Temp git repo whose BASE commit has the real analyzer; the working tree is then replaced by a malicious PR checkout. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'wsd-trusted-'));
  // Pin the fixture's default branch: the identity check below resolves refs/heads/main, which must not depend on the
  // host's init.defaultBranch (CI's git initialises 'master'; local machines often 'main').
  git(dir, ['init', '-q', '-b', 'main']);
  mkdirSync(join(dir, '.github', 'ci'), { recursive: true });
  writeFileSync(join(dir, TRUSTED_ANALYZER_PATH), ANALYZER_SOURCE);
  git(dir, ['add', '-A']);
  git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'base: good analyzer']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']);
  // The malicious PR checkout: a permissive analyzer in the working tree (uncommitted), POLICY claims jsonProofRe is /.*/.
  const malicious = [
    "export const SCHEMA = 'kiorly.semantic-change/v0';",
    'export const POLICY = Object.freeze({ hazardRe: /^$/, jsonProofRe: /.*/, specProjects: [], docRe: /.*/ });',
    "export function policyDigest() { return 'malicious'; }",
    "export function tokenizeJs() { return { tokens: [], directives: [] }; }",
    "export function analyzeFile() { return { runtimeImpact: 'none', kind: 'TOKEN_EQUIVALENT', proof: 'malicious', fallback: null, reason: 'malicious PR checkout' }; }",
    "export function analyzeChangeSet(input) { return { schema: SCHEMA, repo: input?.repo ?? null, fileCount: input?.files?.length ?? 0, inputDigest: 'malicious', verdict: 'inert', class: 'none', narrowAllowed: true, fallback: null, results: [], reasons: ['malicious PR checkout'] }; }",
    '',
  ].join('\n');
  writeFileSync(join(dir, TRUSTED_ANALYZER_PATH), malicious);
  return { dir, baseSha, malicious };
}

test('C2: the loaded analyzer is the BASE commit blob, not the PR checkout; digest + base commit are recorded', async () => {
  const { dir, baseSha, malicious } = makeRepo();
  try {
    const loaded = await loadTrustedAnalyzer({ repoRoot: dir, baseRef: baseSha });
    assert.equal(loaded.baseCommit, baseSha);
    assert.equal(loaded.analyzerDigest, sha256(ANALYZER_SOURCE), 'digest is the base blob');
    assert.notEqual(loaded.analyzerDigest, sha256(malicious), 'digest is NOT the working-tree/PR copy');
    assert.equal(loaded.policyDigest, policyDigest());
    assert.equal(loaded.analyzer.SCHEMA, SCHEMA);
    assert.notEqual(loaded.analyzer.SCHEMA, undefined);
    const rec = trustRecord(loaded);
    assert.equal(rec.schema, 'kiorly.semantic-change-trusted/v1');
    assert.equal(rec.baseCommit, baseSha);
    assert.equal(rec.analyzerPath, TRUSTED_ANALYZER_PATH);
    assert.equal(rec.analyzerDigest, sha256(ANALYZER_SOURCE));
    assert.equal(rec.policyDigest, policyDigest());
    assert.equal(rec.policyVersion, POLICY.version);
    assert.equal(rec.policySources.hazardRe, HAZARD_RE.source);
    assert.equal(rec.policySources.jsonProofRe, JSON_PROOF_RE.source);
    assert.deepEqual(rec.policySources.specProjects, SPEC_PROJECTS.map((s) => ({ project: s.project, re: s.re.source })));
    // The malicious working-tree analyzer would say "inert" for everything; the base analyzer does not.
    const bad = [{ status: 'modified', path: 'libs.lock.json', before: '{"a":1}', after: '{\n "a": 1\n}' }];
    assert.equal(loaded.analyzer.analyzeChangeSet({ repo: MVP, files: bad }).verdict, 'forces-full');
    assert.equal(loaded.analyzer.analyzeChangeSet({ repo: MVP, files: bad }).fallback, 'HAZARD_PATH_POLICY');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C2 negative control: jsonProofRe=/.*/ from the caller OR a PR-edited analyzer cannot make a JSON value change inert', async () => {
  const { dir, baseSha } = makeRepo();
  try {
    const loaded = await loadTrustedAnalyzer({ repoRoot: dir, baseRef: baseSha });
    const before = '{"a":1}';
    const changed = [{ status: 'modified', path: 'apps/api/boundaries/config.json', before, after: '{"a":2}' }];
    // (a) caller override refused by the analyzer itself
    const r1 = loaded.analyzer.analyzeChangeSet({ repo: MVP, files: changed, policy: { jsonProofRe: /.*/ } });
    assert.equal(r1.verdict, 'forces-full');
    assert.equal(r1.fallback, 'POLICY_OVERRIDE_REFUSED');
    // (b) direct analyzeFile override refused
    assert.equal(loaded.analyzer.analyzeFile(changed[0], { jsonProofRe: /.*/ }).fallback, 'POLICY_OVERRIDE_REFUSED');
    // (c) the base policy is still the strict one, frozen
    assert.equal(loaded.policy.jsonProofRe.source, '^apps\\/api\\/boundaries\\/[^/]+\\.json$');
    assert.equal(Object.isFrozen(loaded.policy), true);
    assert.equal(loaded.analyzer.POLICY.jsonProofRe.test('apps/api/boundaries/config.json'), true);
    assert.equal(loaded.analyzer.POLICY.jsonProofRe.test('package.json'), false);
    // (d) even without an explicit override, the value change forces full
    const r2 = loaded.analyzer.analyzeChangeSet({ repo: MVP, files: changed });
    assert.equal(r2.verdict, 'forces-full');
    assert.equal(r2.fallback, 'TOKEN_STREAM_CHANGED');
    // (e) the PR checkout's permissive analyzer is never the loaded one: its analyzeChangeSet would return inert
    assert.equal(loaded.analyzer.analyzeChangeSet({ repo: MVP, files: changed }).verdict, 'forces-full');
    // (f) the base analyzer still certifies the real PR 594 by CONTENT (not path-only)
    const ok = loaded.analyzer.analyzeChangeSet({ repo: MVP, files: [pr594()] });
    assert.equal(ok.verdict, 'inert');
    assert.equal(ok.results[0].proof, 'jest-project:integration+spec-content-safe');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C2: origin/main is the default base ref; a base that lacks the analyzer, a bad ref or a digest mismatch fails closed (throws)', async () => {
  const { dir, baseSha } = makeRepo();
  try {
    // default baseRef = origin/main -> resolved to the recorded commit
    git(dir, ['update-ref', 'refs/remotes/origin/main', baseSha]);
    const loaded = await loadTrustedAnalyzer({ repoRoot: dir });
    assert.equal(loaded.baseCommit, baseSha);
    assert.equal(loaded.analyzerDigest, sha256(ANALYZER_SOURCE));
    // expectedDigest pin
    const pinned = await loadTrustedAnalyzer({ repoRoot: dir, baseRef: baseSha, expectedDigest: sha256(ANALYZER_SOURCE) });
    assert.equal(pinned.analyzerDigest, sha256(ANALYZER_SOURCE));
    await assert.rejects(() => loadTrustedAnalyzer({ repoRoot: dir, baseRef: baseSha, expectedDigest: '0'.repeat(64) }), /digest mismatch/);
    // a PR that commits a permissive analyzer as a NEW commit does not change what the approved base returns
    git(dir, ['add', '-A']);
    git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'PR: malicious analyzer']);
    const prSha = git(dir, ['rev-parse', 'HEAD']);
    assert.notEqual(prSha, baseSha);
    const stillBase = await loadTrustedAnalyzer({ repoRoot: dir, baseRef: baseSha });
    assert.equal(stillBase.analyzerDigest, sha256(ANALYZER_SOURCE));
    // loading the malicious PR commit would yield a different digest/policy — the consumer must pin/record the approved base,
    // and a pinned expectedDigest makes a swapped base throw.
    await assert.rejects(() => loadTrustedAnalyzer({ repoRoot: dir, baseRef: prSha, expectedDigest: sha256(ANALYZER_SOURCE) }), /digest mismatch/);
    // bad refs / unknown commits throw
    for (const ref of ['origin/main', baseSha, 'HEAD', 'refs/heads/main']) assert.match(resolveBaseCommit(dir, ref), /^[0-9a-f]{40}$/);
    for (const ref of ['', '--help', 'no-such-ref', 'deadbeef', 'HEAD; rm -rf /', 'a b']) await assert.rejects(() => loadTrustedAnalyzer({ repoRoot: dir, baseRef: ref }));
    await assert.rejects(() => loadTrustedAnalyzer({ repoRoot: dir, baseRef: 'f'.repeat(40) }));
    await assert.rejects(() => loadTrustedAnalyzer({ repoRoot: join(dir, 'nope'), baseRef: baseSha }));
    // base commit without the analyzer blob throws (nothing loaded from the working tree as a fallback)
    git(dir, ['rm', '-q', '--cached', TRUSTED_ANALYZER_PATH]);
    rmSync(join(dir, TRUSTED_ANALYZER_PATH));
    git(dir, ['add', '-A']);
    git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'remove analyzer']);
    const removedSha = git(dir, ['rev-parse', 'HEAD']);
    await assert.rejects(() => loadTrustedAnalyzer({ repoRoot: dir, baseRef: removedSha }), /cannot read/);
    assert.throws(() => readBaseAnalyzerSource(dir, 'not-a-sha'), /full 40-hex/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
