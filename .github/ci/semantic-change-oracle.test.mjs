// W882 C1: the spec-fixture expectations of the corpus come from an INDEPENDENT ORACLE, not from the analyzer's own output.
// Run: node --test .github/ci/semantic-change-oracle.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { oracleSpecDecision, addedLines, ORACLE_SCHEMA } from './semantic-change-oracle.mjs';
import { analyzeChangeSet } from './semantic-change-analyzer.mjs';
import { loadCorpus, CORPUS_DIR } from './run-semantic-corpus.mjs';

const MVP = 'mshall/kiorly-marketplace';
const oracleSource = readFileSync(fileURLToPath(new URL('./semantic-change-oracle.mjs', import.meta.url)), 'utf8');
const { fixtures } = loadCorpus();

test('oracle independence: the oracle module does not import, require or call the analyzer', () => {
  assert.equal(/^\s*import\b[^\n]*semantic-change-analyzer/m.test(oracleSource), false, 'oracle must not import the analyzer');
  assert.equal(/\brequire\s*\(\s*['"][^'"]*semantic-change-analyzer/.test(oracleSource), false, 'oracle must not require the analyzer');
  assert.equal(/from\s+['"]\.\/semantic-change-analyzer/.test(oracleSource), false);
  assert.equal(/analyzeChangeSet|analyzeFile|tokenizeJs/.test(oracleSource.replace(/\/\/.*$/gm, '')), false, 'oracle must not call analyzer functions');
  assert.equal(ORACLE_SCHEMA, 'kiorly.semantic-change-oracle/v1');
});

test('PR 594: the inert expectation is derived from the real diff by the independent oracle (not from analyzer output)', () => {
  const f = fixtures.find((x) => x.id === 'pr594-leaf-int-spec');
  const file = f.files[0];
  assert.equal(f.expect.source, 'independent-oracle');
  assert.ok(f.expect.oracleBasis.includes('adds only two it(...) blocks'), 'the fixture records the oracle basis');
  // Real PR 594 facts re-derived from the embedded content: +12 lines, 0 removed, the import line untouched.
  const diff = addedLines(file.before, file.after);
  assert.equal(diff.added.length, 12, 'PR 594 is +12 lines');
  assert.equal(diff.removed, 0, 'PR 594 deletes no line');
  const importLine = "import { devSeedAllowed } from '../prisma/seed-dev-guard';";
  assert.equal(file.before.split(importLine).length - 1, 1);
  assert.equal(file.after.split(importLine).length - 1, 1);
  for (const line of diff.added) {
    assert.equal(/\bjest\s*\.|\bprocess\b|\bglobalThis\b|\bglobal\b|\bexport\b|\bwriteFile|\btoMatchSnapshot|\bspawn/.test(line), false, `added line is test-only: ${line}`);
  }
  // The oracle decision, made without the analyzer, is inert with the content-proof proof string.
  const o = oracleSpecDecision(file);
  assert.equal(o.verdict, 'inert');
  assert.equal(o.kind, 'TEST_ONLY_LEAF_SPEC');
  assert.equal(o.proof, 'jest-project:integration+spec-content-safe');
  assert.equal(f.expect.verdict, o.verdict);
  assert.equal(f.expect.kinds[file.path], o.kind);
  assert.equal(f.expect.proofs[file.path], o.proof);
  // And the analyzer agrees (this is a comparison, not the source of the expectation).
  const a = analyzeChangeSet({ repo: MVP, files: f.resolvedFiles });
  assert.equal(a.verdict, o.verdict);
});

test('oracle: every spec fixture expectation in the corpus equals the oracle decision (verdict, kind, proof, fallback)', () => {
  let checked = 0;
  for (const f of fixtures) {
    const specFiles = f.resolvedFiles.filter((x) => oracleSpecDecision(x) !== null);
    for (const file of specFiles) {
      const o = oracleSpecDecision(file);
      const ek = f.expect.kinds?.[file.path];
      if (ek !== undefined) {
        assert.equal(o.kind, ek, `${f.id} ${file.path}: oracle kind ${o.kind} vs expect ${ek}`);
      }
      const ep = f.expect.proofs?.[file.path];
      if (ep !== undefined) {
        assert.equal(o.verdict, 'inert', `${f.id} ${file.path}: expected proof means inert`);
        assert.equal(o.proof, ep, `${f.id} ${file.path}`);
      }
      if (f.expect.source === 'independent-oracle' && specFiles.length === f.resolvedFiles.length) {
        // Aggregate verdict can be compared directly when the fixture is spec files only.
        assert.equal(o.verdict, f.expect.verdict, `${f.id} ${file.path}: oracle verdict ${o.verdict} vs expect ${f.expect.verdict}`);
        if (f.expect.verdict === 'forces-full' && f.expect.fallback) assert.equal(o.fallback, f.expect.fallback, `${f.id} ${file.path}`);
      }
      checked++;
    }
    if (f.expect.source === 'independent-oracle') {
      assert.ok(specFiles.length > 0, `${f.id}: marked independent-oracle but has no spec path`);
      if (f.expect.verdict === 'inert') assert.equal(specFiles.length, f.resolvedFiles.length, `${f.id}: inert oracle fixture must contain spec files only`);
    }
  }
  assert.ok(checked >= 30, `oracle checked only ${checked} spec files`);
});

test('oracle agreement on the C1 patterns: mock, process.env, globalThis, new production import, fixture/snapshot write, export, missing content', () => {
  const base = fixtures.find((x) => x.id === 'pr594-leaf-int-spec').files[0];
  const spec = base.path;
  const inject = (line) => base.after.replace("  it('refuses declared production and unknown names, whatever else is set', () => {\n", `  it('refuses declared production and unknown names, whatever else is set', () => {\n    ${line}\n`);
  const cases = [
    [{ ...base, after: inject("jest.mock('../src/pay');") }, 'SPEC_MODULE_MOCK'],
    [{ ...base, after: inject("process.env.X = '1';") }, 'SPEC_ENV_OR_GLOBAL_STATE'],
    [{ ...base, after: inject('(globalThis as any).leak = 1;') }, 'SPEC_ENV_OR_GLOBAL_STATE'],
    [{ ...base, after: "import { pay } from '../src/pay';\n" + base.after }, 'SPEC_NEW_PRODUCTION_IMPORT'],
    [{ ...base, after: inject("writeFileSync('x.json', '{}');") }, 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
    [{ ...base, after: inject('expect({}).toMatchSnapshot();') }, 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
    [{ ...base, after: base.after + '\nexport const leaked = 1;\n' }, 'SPEC_EXPORT_UNPROVEN'],
    [{ status: 'modified', path: spec }, 'CONTENT_MISSING'],
    [{ status: 'added', path: 'apps/api/test/new.int.spec.ts' }, 'CONTENT_MISSING'],
  ];
  for (const [file, fallback] of cases) {
    const o = oracleSpecDecision(file);
    assert.equal(o.verdict, 'forces-full', fallback);
    assert.equal(o.kind, 'UNKNOWN', fallback);
    assert.equal(o.fallback, fallback, JSON.stringify(o));
    // The analyzer must agree (both implementations, different mechanisms).
    const a = analyzeChangeSet({ repo: MVP, files: [file] });
    assert.equal(a.verdict, 'forces-full', fallback);
    assert.equal(a.fallback, fallback, `analyzer fallback ${a.fallback} vs oracle ${fallback}`);
  }
  // Allowlisted content agreed inert by both: jest.fn only, and an added spec with a helper-only import.
  const jf = { ...base, after: inject('const local = jest.fn(); expect(local).toBeDefined();') };
  assert.equal(oracleSpecDecision(jf).verdict, 'inert');
  assert.equal(analyzeChangeSet({ repo: MVP, files: [jf] }).verdict, 'inert');
  const addedHelper = { status: 'added', path: 'apps/api/test/ok.int.spec.ts', after: "import { makeCtx } from './harness';\ndescribe('x', () => { it('y', () => { expect(typeof makeCtx).toBe('function'); }); });\n" };
  assert.equal(oracleSpecDecision(addedHelper).verdict, 'inert');
  assert.equal(analyzeChangeSet({ repo: MVP, files: [addedHelper] }).verdict, 'inert');
});

test('oracle: non-spec paths are out of scope (null), real PR 609/591/592 spec files are not inert', () => {
  assert.equal(oracleSpecDecision({ path: 'apps/api/src/app.setup.ts', status: 'modified', before: 'a', after: 'b' }), null);
  assert.equal(oracleSpecDecision({ path: 'apps/api/test-two-service/private-stack.e2e.spec.ts', status: 'removed' }), null);
  const pr609 = fixtures.find((x) => x.id === 'pr609-two-service-spec-diagnostic');
  assert.equal(oracleSpecDecision(pr609.files[0]).fallback, 'SPEC_ENV_OR_GLOBAL_STATE');
  const pr591 = fixtures.find((x) => x.id === 'pr591-rollback-apply-guard');
  assert.equal(oracleSpecDecision(pr591.files.find((x) => x.path.endsWith('.unit.spec.ts'))).fallback, 'CONTENT_MISSING');
  const pr592 = fixtures.find((x) => x.id === 'pr592-seed-allowlist');
  assert.equal(oracleSpecDecision(pr592.files.find((x) => x.path.endsWith('.int.spec.ts'))).fallback, 'SPEC_NEW_PRODUCTION_IMPORT');
  assert.ok(readFileSync(`${CORPUS_DIR}/fixtures.json`, 'utf8').includes('independent-oracle'));
});
