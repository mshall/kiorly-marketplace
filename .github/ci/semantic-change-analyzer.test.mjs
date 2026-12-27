// Tests for the V22.3 D+7 semantic change analyzer (Phase 1, W882 conditions C1-C3 closed).
// Run: node --test .github/ci/semantic-change-analyzer.test.mjs   (Marketplace copy of the Clinic PR 780 analyzer test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  analyzeChangeSet, analyzeFile, tokenizeJs, LexerError, MARKETPLACE_DOC_RE, POLICY, JSON_PROOF_RE, HAZARD_RE, SPEC_PROJECTS,
  policyDigest, SCHEMA, SPEC_CONTENT_PROOF_VERSION,
} from './semantic-change-analyzer.mjs';
import { runCorpus, loadCorpus, ARTIFACTS, REPO_ROOT, CORPUS_DIR } from './run-semantic-corpus.mjs';

const MVP = 'mshall/kiorly-marketplace';
const one = (file, extra = {}) => analyzeChangeSet({ repo: MVP, files: [file], ...extra });
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// The real PR 594 integration spec content (before = base d51d193c, after = head 3fd4be4a), used for the probes below.
const pr594 = () => loadCorpus().fixtures.find((x) => x.id === 'pr594-leaf-int-spec').files[0];
const SPEC = 'apps/api/test/seed-dev-guard.int.spec.ts';

test('corpus: every real and constructed fixture meets its expected verdict and the independent oracle (FIXTURE_TESTED)', () => {
  const ev = runCorpus();
  assert.equal(ev.totals.fixtures, 36);
  assert.equal(ev.totals.observedRealFixtures, 8);
  assert.equal(ev.totals.constructedControls, 28);
  assert.equal(ev.totals.mismatched, 0, JSON.stringify(ev.mismatches));
  assert.equal(ev.totals.matched, ev.totals.fixtures);
  assert.deepEqual(ev.totals.verdicts, { inert: 7, 'forces-full': 29 });
  assert.equal(ev.totals.oracleFixturesChecked, 19);
  assert.equal(ev.totals.oracleFixturesMatched, 19);
  assert.equal(ev.totals.filesAnalysed, 753);
  assert.equal(ev.totals.fallbacks.SPEC_ENV_OR_GLOBAL_STATE, 4);
  assert.equal(ev.totals.fallbacks.SPEC_MODULE_MOCK, 2);
  assert.equal(ev.totals.fallbacks.SPEC_NEW_PRODUCTION_IMPORT, 2);
  assert.equal(ev.totals.fallbacks.CONTENT_MISSING, 6);
  assert.equal(ev.totals.fallbacks.SPEC_FIXTURE_OR_SNAPSHOT_WRITE, 3);
});

test('evidence: the committed corpus-run.evidence.json is exactly what this code produces, and every artifact digest matches disk', () => {
  const ev = runCorpus();
  const committed = JSON.parse(readFileSync(join(CORPUS_DIR, 'corpus-run.evidence.json'), 'utf8'));
  assert.deepEqual(committed, ev, 'regenerate with: node .github/ci/run-semantic-corpus.mjs');
  assert.equal(committed.corpusDigest, sha256(readFileSync(join(CORPUS_DIR, 'fixtures.json'))));
  assert.equal(committed.policyDigest, policyDigest());
  assert.equal(committed.analyzer, SCHEMA);
  assert.equal(committed.analyzerPolicy, POLICY.version);
  assert.equal(committed.specContentProofVersion, SPEC_CONTENT_PROOF_VERSION);
  assert.equal(committed.oracle.schema, 'kiorly.semantic-change-oracle/v1');
  for (const [name, rel] of ARTIFACTS) {
    assert.equal(committed.artifactDigests[name], sha256(readFileSync(join(REPO_ROOT, rel))), `digest drift for ${rel}`);
  }
  assert.match(committed.policyDigest, /^[0-9a-f]{64}$/);
});

test('PR 594 class: a modified leaf integration spec is inert only through the spec-content proof (C1)', () => {
  const { fixtures } = loadCorpus();
  const f = fixtures.find((x) => x.id === 'pr594-leaf-int-spec');
  assert.equal(f.expect.source, 'independent-oracle');
  const r = analyzeChangeSet({ repo: MVP, files: f.resolvedFiles });
  assert.equal(r.verdict, 'inert');
  assert.equal(r.narrowAllowed, true);
  assert.equal(r.results[0].kind, 'TEST_ONLY_LEAF_SPEC');
  assert.equal(r.results[0].proof, 'jest-project:integration+spec-content-safe');
  assert.equal(r.results[0].specContent, 'spec-content-v1');
  assert.equal(r.fallback, null);
});

test('C1: the W882 probe — a spec rewritten to add jest.mock, process.env, globalThis and a production import is NOT inert', () => {
  const base = pr594();
  const after = "import { pay } from '../src/pay';\n" + base.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n",
    "  it('refuses declared production and unknown names, whatever else is set', () => {\n    jest.mock('../src/pay');\n    process.env.X = '1';\n    (globalThis as any).leak = 1;\n");
  const r = one({ ...base, after });
  assert.equal(r.verdict, 'forces-full');
  assert.equal(r.results[0].kind, 'UNKNOWN');
  assert.equal(r.fallback, 'SPEC_MODULE_MOCK');
  // each pattern alone is refused too (one file reports one first fallback)
  const p = pr594();
  assert.equal(one({ ...p, after: p.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", "  it('refuses declared production and unknown names, whatever else is set', () => {\n    jest.mock('../src/pay');\n") }).fallback, 'SPEC_MODULE_MOCK');
});

test('C1: module mocks / jest APIs that touch the registry or a shared module are refused; sandbox-safe jest.fn() is allowed', () => {
  const p = pr594();
  const inject = (line) => p.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", `  it('refuses declared production and unknown names, whatever else is set', () => {\n    ${line}\n`);
  for (const line of ["jest.mock('../src/pay');", "jest.doMock('../src/pay');", "jest.setMock('../src/pay', {});", "jest.unmock('../src/pay');", "jest.requireActual('../src/pay');", "jest.requireMock('../src/pay');", "jest.spyOn(console, 'log');", 'const j = jest; j.mock("../src/pay");', "const { mock } = jest; mock('../src/pay');"]) {
    const r = one({ ...p, after: inject(line) });
    assert.equal(r.verdict, 'forces-full', line);
    assert.equal(r.fallback, 'SPEC_MODULE_MOCK', line);
  }
  const ok = one({ ...p, after: inject("const local = jest.fn(); expect(local).toBeDefined();") });
  assert.equal(ok.verdict, 'inert', 'jest.fn() only creates a per-test function in the spec sandbox');
  assert.equal(ok.results[0].kind, 'TEST_ONLY_LEAF_SPEC');
});

test('C1: process.env / globalThis / global writes (and references, aliases, deletes) are refused', () => {
  const p = pr594();
  const inject = (line) => p.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", `  it('refuses declared production and unknown names, whatever else is set', () => {\n    ${line}\n`);
  for (const line of ["process.env.X = '1';", "process.env['X'] = '1';", "delete process.env.X;", "Object.assign(process.env, { X: '1' });", "const p2 = process; p2.env.X = '1';", "(globalThis as any).leaked = 1;", "globalThis['leaked'] = 1;", "const g = globalThis; g.leaked = 1;", "(global as any).leaked = 1;", "eval('1');"]) {
    const r = one({ ...p, after: inject(line) });
    assert.equal(r.verdict, 'forces-full', line);
    assert.equal(['SPEC_ENV_OR_GLOBAL_STATE', 'SPEC_DYNAMIC_CODE'].includes(r.fallback), true, `${line} -> ${r.fallback}`);
  }
  // a read of process.env is also refused (reads alias into writes; conservative)
  assert.equal(one({ ...p, after: inject("const x = process.env.KIORLY_ENV; expect(x).toBeDefined();") }).fallback, 'SPEC_ENV_OR_GLOBAL_STATE');
});

test('C1: a new production module import (static, require, dynamic import, bare package) is refused; a new test-helper import is allowed', () => {
  const p = pr594();
  const prefix = (line) => line + '\n' + p.after;
  for (const line of ["import { seed } from '../prisma/seed';", "import { seed } from '../src/pay';", "import { Test } from '@nestjs/testing';", "const seed = require('../prisma/seed');"]) {
    const r = one({ ...p, after: prefix(line) });
    assert.equal(r.verdict, 'forces-full', line);
    assert.equal(r.fallback, 'SPEC_NEW_PRODUCTION_IMPORT', line);
  }
  const dyn = one({ ...p, after: p.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", "  it('refuses declared production and unknown names, whatever else is set', () => {\n    void import('../src/pay');\n") });
  assert.equal(dyn.verdict, 'forces-full');
  assert.equal(dyn.fallback, 'SPEC_NEW_PRODUCTION_IMPORT');
  // The unchanged import of the spec's subject (present before and after) is fine; a NEW helper in the spec's own test tree is fine.
  assert.equal(one({ ...p, after: prefix("import { helper } from './helpers/seed';") }).verdict, 'inert');
  assert.equal(one({ ...p, after: prefix("import { harness } from '../test/harness';") }).verdict, 'inert');
  // non-literal dynamic import/require cannot be proven -> forces-full
  assert.equal(one({ ...p, after: p.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", "  it('refuses declared production and unknown names, whatever else is set', () => {\n    const m = '../src/pay'; void import(m);\n") }).fallback, 'SPEC_CONTENT_UNPROVEN');
});

test('C1: fixture writes, snapshot updaters and child-process effects are refused; exports are refused', () => {
  const p = pr594();
  const inject = (line) => p.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", `  it('refuses declared production and unknown names, whatever else is set', () => {\n    ${line}\n`);
  for (const line of ["writeFileSync('boundaries/fixture.json', '{}');", "await fs.promises.writeFile('x.json', '{}');", "appendFileSync('x', 'y');", "expect({}).toMatchSnapshot();", "expect({}).toMatchInlineSnapshot();", "spawnSync('node', ['x.js']);"]) {
    const r = one({ ...p, after: inject(line) });
    assert.equal(r.verdict, 'forces-full', line);
    assert.equal(r.fallback, 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE', line);
  }
  // Aliasing is closed by refusing forbidden module loads outright (node:fs / node:child_process / node:process / vm ...).
  for (const [line, fb] of [["import { writeFileSync as w } from 'node:fs';", 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ["import { env as e } from 'node:process';", 'SPEC_ENV_OR_GLOBAL_STATE'], ["import { execSync as run } from 'node:child_process';", 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ["import vm from 'node:vm';", 'SPEC_DYNAMIC_CODE']]) {
    const r = one({ ...p, after: line + '\n' + p.after });
    assert.equal(r.verdict, 'forces-full', line);
    assert.equal(r.fallback, fb, line);
  }
  for (const suffix of ['\nexport const leaked = 1;\n', '\nmodule.exports = { leaked: 1 };\n', '\nexports.leaked = 1;\n']) {
    const r = one({ ...p, after: p.after + suffix });
    assert.equal(r.verdict, 'forces-full', suffix);
    assert.equal(r.fallback, 'SPEC_EXPORT_UNPROVEN', suffix);
  }
});

test('C3: a spec with no readable content is never inert, and no spec is inert by path alone', () => {
  const specPaths = ['apps/api/src/foo/bar.unit.spec.ts', 'apps/api/test/x.int.spec.ts', 'apps/api/test-two-service/engagement.int.spec.ts'];
  for (const path of specPaths) {
    const modified = one({ path, status: 'modified' });
    assert.equal(modified.verdict, 'forces-full', path);
    assert.equal(modified.fallback, 'CONTENT_MISSING', path);
    assert.equal(one({ path, status: 'modified', before: 'describe("a", () => {});' }).fallback, 'CONTENT_MISSING', path + ' before only');
    assert.equal(one({ path, status: 'modified', after: 'describe("a", () => {});' }).fallback, 'CONTENT_MISSING', path + ' after only');
    assert.equal(one({ path, status: 'added' }).fallback, 'CONTENT_MISSING', path + ' added, no content');
    assert.equal(one({ path, status: 'added', after: '' }).fallback, 'CONTENT_MISSING', path + ' added, empty');
    assert.equal(one({ path, status: 'added', after: '   \n\t' }).fallback, 'CONTENT_MISSING', path + ' added, whitespace');
    assert.equal(one({ path, status: 'modified', before: '', after: '' }).fallback, 'CONTENT_MISSING', path + ' empty both');
  }
  // The literal W882 C3 probe
  const probe = one({ path: 'apps/api/test/x.int.spec.ts', status: 'modified' });
  assert.equal(probe.verdict, 'forces-full');
  assert.equal(probe.results[0].kind, 'UNKNOWN');
  assert.equal(probe.fallback, 'CONTENT_MISSING');
  // A spec whose content is not readable strings (numbers / objects) is never inert either
  assert.equal(one({ path: SPEC, status: 'modified', before: 1, after: 2 }).fallback, 'CONTENT_MISSING');
  // C1 coverage for added specs: readable added content goes through the same content proof
  const added = one({ path: 'apps/api/test/new.int.spec.ts', status: 'added', after: "import { devSeedAllowed } from '../prisma/seed-dev-guard';\ndescribe('x', () => { it('y', () => { expect(devSeedAllowed({})).toBe(false); }); });\n" });
  assert.equal(added.verdict, 'forces-full');
  assert.equal(added.fallback, 'SPEC_NEW_PRODUCTION_IMPORT');
});

test('C2: caller policy overrides are refused — the negative control jsonProofRe=/.*/ cannot make a JSON value change inert', () => {
  const before = '{"a":1,"b":{"c":true}}\n';
  const changed = { path: 'apps/api/boundaries/config.json', status: 'modified', before, after: '{"a":2,"b":{"c":true}}' };
  const formatting = { path: 'apps/api/boundaries/config.json', status: 'modified', before, after: JSON.stringify(JSON.parse(before), null, 2) };
  // baseline without override
  assert.equal(one(changed).fallback, 'TOKEN_STREAM_CHANGED');
  assert.equal(one(formatting).verdict, 'inert');
  // the negative control: a caller-supplied jsonProofRe=/.*/ is refused, not honoured
  const withOverride = analyzeChangeSet({ repo: MVP, files: [changed], policy: { jsonProofRe: /.*/ } });
  assert.equal(withOverride.verdict, 'forces-full');
  assert.equal(withOverride.fallback, 'POLICY_OVERRIDE_REFUSED');
  assert.equal(withOverride.narrowAllowed, false);
  assert.equal(withOverride.results.length, 0);
  // every policy key is refused, even a "harmless" or undefined one
  for (const policy of [{ jsonProofRe: /.*/ }, { hazardRe: /^$/ }, { specProjects: [] }, { docRe: /.*/ }, { repo: 'marketplace' }, undefined]) {
    const r = analyzeChangeSet({ repo: MVP, files: [formatting], policy });
    assert.equal(r.verdict, 'forces-full', JSON.stringify(String(policy?.jsonProofRe ?? Object.keys(policy ?? {}))));
    assert.equal(r.fallback, 'POLICY_OVERRIDE_REFUSED');
  }
  assert.equal(analyzeChangeSet({ repo: MVP, files: [formatting], policyOverrides: { jsonProofRe: /.*/ } }).fallback, 'POLICY_OVERRIDE_REFUSED');
  // analyzeFile refuses a second (policy) argument too
  const direct = analyzeFile(changed, { jsonProofRe: /.*/ });
  assert.equal(direct.runtimeImpact, 'unknown');
  assert.equal(direct.fallback, 'POLICY_OVERRIDE_REFUSED');
  assert.equal(analyzeFile(changed, undefined).fallback, 'POLICY_OVERRIDE_REFUSED');
});

test('C2: the policy is frozen inside the module (regexps, spec project list and entries cannot be replaced)', () => {
  assert.equal(Object.isFrozen(POLICY), true);
  assert.equal(Object.isFrozen(POLICY.hazardRe), true);
  assert.equal(Object.isFrozen(POLICY.jsonProofRe), true);
  assert.equal(Object.isFrozen(POLICY.specProjects), true);
  assert.equal(Object.isFrozen(POLICY.specProjects[0]), true);
  assert.equal(POLICY.hazardRe, HAZARD_RE);
  assert.equal(POLICY.jsonProofRe, JSON_PROOF_RE);
  assert.equal(POLICY.specProjects, SPEC_PROJECTS);
  assert.equal(JSON_PROOF_RE.source, '^apps\\/api\\/boundaries\\/[^/]+\\.json$');
  assert.equal(SPEC_PROJECTS.length, 3);
  assert.throws(() => { POLICY.jsonProofRe = /.*/; }, TypeError);
  assert.throws(() => { POLICY.hazardRe = /^$/; }, TypeError);
  assert.throws(() => { POLICY.specProjects.push({ project: 'x', re: /.*/ }); }, TypeError);
  assert.throws(() => { POLICY.specProjects[0].re = /.*/; }, TypeError);
  assert.throws(() => { HAZARD_RE.lastIndex = 1; }, TypeError);
  // the exports cannot be reassigned either (ES module bindings are read-only)
  assert.equal(MARKETPLACE_DOC_RE.test('Docs/INDEX.md'), true);
});

test('PR 609 / PR 592: real spec content with pre-existing process.env writes or a new production import is not inert', () => {
  const { fixtures } = loadCorpus();
  const pr609 = fixtures.find((x) => x.id === 'pr609-two-service-spec-diagnostic');
  const r609 = analyzeChangeSet({ repo: MVP, files: pr609.resolvedFiles });
  assert.equal(r609.verdict, 'forces-full');
  assert.equal(r609.fallback, 'SPEC_ENV_OR_GLOBAL_STATE');
  assert.equal(r609.results[0].kind, 'UNKNOWN');
  assert.equal(pr609.expect.source, 'independent-oracle');
  const pr592 = fixtures.find((x) => x.id === 'pr592-seed-allowlist');
  const r592 = analyzeChangeSet({ repo: MVP, files: pr592.resolvedFiles });
  assert.equal(r592.fallbacks.includes('SPEC_NEW_PRODUCTION_IMPORT'), true);
});

test('fail-safe: malformed or hostile input never throws and always forces full', () => {
  const cases = [undefined, null, 42, 'x', {}, { files: 'x' }, { files: [null] }, { files: [{}] }, { files: [{ path: 'a.ts', before: 1, after: 2 }] },
    { files: [{ path: '/etc/passwd', status: 'modified' }] }, { files: [{ path: '../a.ts', status: 'modified' }] }, { files: [{ path: 'a\\b.ts', status: 'modified' }] },
    { files: [{ path: 'a.ts', status: 'teleported' }] }, { files: [{ path: 'a.ts', status: 'modified' }, { path: 'a.ts', status: 'modified' }] }];
  for (const c of cases) {
    const r = analyzeChangeSet(c);
    assert.equal(r.verdict, 'forces-full', JSON.stringify(c));
    assert.equal(r.narrowAllowed, false);
    assert.equal(typeof r.fallback, 'string');
  }
});

test('monotonicity: adding one unproven file to an inert change set forces full', () => {
  const inert = one({ path: 'Docs/INDEX.md', status: 'modified' });
  assert.equal(inert.verdict, 'inert');
  const mixed = analyzeChangeSet({ repo: MVP, files: [{ path: 'Docs/INDEX.md', status: 'modified' }, { path: 'apps/api/src/x.ts', status: 'modified', before: 'a', after: 'b' }] });
  assert.equal(mixed.verdict, 'forces-full');
  assert.equal(mixed.fallbacks.includes('TOKEN_STREAM_CHANGED'), true);
});

test('determinism: file order does not change verdict or input digest', () => {
  const a = one({ path: 'Docs/INDEX.md', status: 'modified', before: 'x', after: 'y' });
  const b = analyzeChangeSet({ repo: MVP, files: [{ path: 'apps/api/test/seed-dev-guard.int.spec.ts', status: 'modified', before: 'x', after: 'y' }, { path: 'Docs/INDEX.md', status: 'modified', before: 'x', after: 'y' }] });
  assert.equal(b.verdict, 'inert');
  assert.equal(a.verdict, 'inert');
  const c = analyzeChangeSet({ repo: MVP, files: [{ path: 'Docs/INDEX.md', status: 'modified', before: 'x', after: 'y' }, { path: 'apps/api/test/seed-dev-guard.int.spec.ts', status: 'modified', before: 'x', after: 'y' }] });
  assert.equal(c.inputDigest, b.inputDigest);
});

test('mutation: appending a runtime statement to the comment-only control turns it red (forces full)', () => {
  const { fixtures } = loadCorpus();
  const f = fixtures.find((x) => x.id === 'ctl-comment-only-app-setup');
  const base = f.resolvedFiles[0];
  assert.equal(one({ ...base }).verdict, 'inert');
  const mutated = one({ ...base, after: base.after + '\nexport const injected = 1;\n' });
  assert.equal(mutated.verdict, 'forces-full');
  assert.equal(mutated.fallbacks.includes('TOKEN_STREAM_CHANGED'), true);
});

test('lexer: strings, regex literals, templates and comments are tokenised precisely', () => {
  const a = tokenizeJs('const a = "// not a comment"; // real comment\nconst b = `x ${a} y`;\n');
  const b = tokenizeJs('const a = "// not a comment";\n/* real\n comment */\nconst b = `x ${a} y`;\n');
  assert.deepEqual(a.tokens, b.tokens, 'ordinary comments are dropped');
  assert.notDeepEqual(tokenizeJs('const a = "x";').tokens, tokenizeJs('const a = "y";').tokens);
  assert.notDeepEqual(tokenizeJs('const t = `a b`;').tokens, tokenizeJs('const t = `a  b`;').tokens);
  assert.notDeepEqual(tokenizeJs('const r = /a\\/b/i;').tokens, tokenizeJs('const r = /a\\/c/i;').tokens);
  assert.notDeepEqual(tokenizeJs('a/*c*/b').tokens, tokenizeJs('ab').tokens);
  assert.deepEqual(tokenizeJs('const x=1;\nconst y=2;\n').tokens, tokenizeJs('const x=1;   \r\n\r\nconst y=2;\r\n').tokens);
});

test('lexer: regex after return/=/,( is a regex; ambiguity after ) or } bails out to UNKNOWN', () => {
  assert.equal(tokenizeJs('return /a/.test(x);').tokens.includes('REGEX:/a/'), true);
  assert.throws(() => tokenizeJs('const x = (a + b) / c;'), (e) => e instanceof LexerError && e.code === 'LEXER_AMBIGUOUS_SLASH');
  const r = one({ path: 'apps/api/src/example.ts', status: 'modified', before: 'const x = (a + b) / c;', after: 'const x = (a + b) / c; // same\n' });
  assert.equal(r.verdict, 'forces-full');
  assert.equal(r.fallback, 'LEXER_UNPROVEN');
});

test('directive comments: token-equal but a changed directive is not certified', () => {
  const base = 'export const x = 1;\n';
  assert.equal(one({ path: 'apps/api/src/x.ts', status: 'modified', before: base, after: '// ordinary\n' + base }).verdict, 'inert');
  const d = one({ path: 'apps/api/src/x.ts', status: 'modified', before: base, after: '// @ts-expect-error\n' + base });
  assert.equal(d.verdict, 'forces-full');
  assert.equal(d.fallback, 'DIRECTIVE_COMMENT_CHANGED');
  assert.equal(one({ path: 'apps/api/src/x.ts', status: 'modified', before: '#!/usr/bin/env node\n' + base, after: '#!/usr/bin/env node\n' + base + '// c\n' }).verdict, 'inert');
});

test('specs: deletion, rename and non-project spec files still force full; empty-content specs cannot pass by path', () => {
  assert.equal(one({ path: SPEC, status: 'removed', before: 'a' }).fallback, 'TEST_DELETION');
  assert.equal(one({ path: SPEC, status: 'renamed', previousPath: 'apps/api/test/one.int.spec.ts', before: 'a', after: 'a' }).fallback, 'RENAME_UNPROVEN');
  assert.equal(one({ path: 'apps/api/test/e2e/foo.e2e.spec.ts', status: 'modified' }).verdict, 'forces-full');
  // a helper under test/ is not a spec and has no v0 proof
  assert.equal(one({ path: 'apps/api/test/harness.ts', status: 'modified', before: 'a', after: 'b' }).verdict, 'forces-full');
});

test('docs: prose allowlist is inert; renamed-from-code is not; non-md docs are not', () => {
  assert.equal(MARKETPLACE_DOC_RE.test('Docs/INDEX.md'), true);
  assert.equal(MARKETPLACE_DOC_RE.test('README.md'), true);
  assert.equal(MARKETPLACE_DOC_RE.test('apps/api/test-two-service/README.md'), false);
  assert.equal(one({ path: 'Docs/INDEX.md', status: 'modified' }).verdict, 'inert');
  assert.equal(one({ path: '_docs/agent-knowledge/x.md', status: 'modified' }).verdict, 'forces-full', 'marketplace policy does not trust _docs');
  assert.equal(one({ path: 'Docs/x.md', status: 'renamed', previousPath: 'apps/api/src/x.ts', before: 'export const a = 1;', after: '# doc' }).fallback, 'RENAME_FROM_CODE');
});

test('JSON: formatting-only is inert; a value change or unparseable JSON forces full', () => {
  const before = '{"a":1,"b":{"c":true}}\n';
  assert.equal(one({ path: 'apps/api/boundaries/x.json', status: 'modified', before, after: JSON.stringify(JSON.parse(before), null, 2) }).verdict, 'inert');
  const changed = one({ path: 'apps/api/boundaries/x.json', status: 'modified', before, after: '{"a":2,"b":{"c":true}}' });
  assert.equal(changed.verdict, 'forces-full');
  assert.equal(changed.fallbacks.includes('TOKEN_STREAM_CHANGED'), true);
  assert.equal(one({ path: 'apps/api/boundaries/x.json', status: 'modified', before: '{bad', after: '{}' }).fallback, 'JSON_UNPARSEABLE');
});

test('unknown kinds: SQL/YAML/lockfile/runtime added files cannot be certified', () => {
  for (const path of ['apps/api/prisma/migrations/1_x/migration.sql', 'infra/x.yaml', 'libs.lock.json', 'apps/api/src/new-runtime.ts', 'apps/api/boundaries/data.bin']) {
    const r = one({ path, status: 'added', after: 'export const a = 1;' });
    assert.equal(r.verdict, 'forces-full', path);
  }
});

test('policy hazards: a hazard path is never certified, even when the content proof passes', () => {
  const lock = one({ path: 'libs.lock.json', status: 'modified', before: '{"a":1}', after: '{\n  "a": 1\n}' });
  assert.equal(lock.verdict, 'forces-full');
  assert.equal(lock.fallback, 'HAZARD_PATH_POLICY');
  const cfg = one({ path: 'apps/api/boundaries/config.json', status: 'modified', before: '{"a":1}', after: '{\n  "a": 1\n}' });
  assert.equal(cfg.verdict, 'inert', 'a non-hazard JSON registry formatting-only change is provably equal');
  assert.equal(cfg.results[0].kind, 'JSON_SEMANTICALLY_EQUAL');
  const moduleComment = one({ path: 'apps/api/src/app.module.ts', status: 'modified', before: 'const a = 1;\n', after: '// c\nconst a = 1;\n' });
  assert.equal(moduleComment.fallback, 'HAZARD_PATH_POLICY', 'runtime wiring stays FULL even for a comment-only edit');
});
