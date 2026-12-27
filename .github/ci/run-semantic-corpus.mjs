#!/usr/bin/env node
// Runs the V22.3 D+7 semantic-change analyzer over the fixture corpus and writes a deterministic evidence file.
// Marketplace copy (V22.3 WS-D Phase 2): analyzer, oracle, fixtures and the PR 465 file list are byte-identical copies of
// Clinic PR 780, relocated to .github/ci/ (semantic-corpus/) so the Marketplace `changes` job needs no Clinic checkout.
// Only path bindings in this runner, the trusted loader and the path-sensitive tests changed; policy/verdict logic is unchanged.
// Docs: Clinic _docs/ci-speed/V223_WS_D_CONDITIONS_CLOSURE_2026-12-28.md, _docs/ci-speed/V223_WS_D_PHASE_2_SHADOW_WIRING_2026-12-27.md and _docs/ci-speed/v223-semantic/README.md.
// Usage: node .github/ci/run-semantic-corpus.mjs [--corpus .github/ci/semantic-corpus/fixtures.json] [--out .github/ci/semantic-corpus/corpus-run.evidence.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeChangeSet, SCHEMA, policyDigest, SPEC_CONTENT_PROOF_VERSION, POLICY } from './semantic-change-analyzer.mjs';
import { oracleSpecDecision, ORACLE_SCHEMA } from './semantic-change-oracle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const CORPUS_DIR = join(HERE, 'semantic-corpus');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// Every shipped code/corpus artifact is digested in corpus-run.evidence.json, so CI can check that the measured bytes are
// the reviewed bytes (W882 M3). Keys are the short names used by the evidence file.
export const ARTIFACTS = [
  ['semantic-change-analyzer.mjs', '.github/ci/semantic-change-analyzer.mjs'],
  ['semantic-change-oracle.mjs', '.github/ci/semantic-change-oracle.mjs'],
  ['semantic-change-trusted.mjs', '.github/ci/semantic-change-trusted.mjs'],
  ['run-semantic-corpus.mjs', '.github/ci/run-semantic-corpus.mjs'],
  ['semantic-change-analyzer.test.mjs', '.github/ci/semantic-change-analyzer.test.mjs'],
  ['semantic-change-oracle.test.mjs', '.github/ci/semantic-change-oracle.test.mjs'],
  ['semantic-change-trusted.test.mjs', '.github/ci/semantic-change-trusted.test.mjs'],
  ['fixtures.json', '.github/ci/semantic-corpus/fixtures.json'],
  ['pr465-run-51198380967.files.json', '.github/ci/semantic-corpus/pr465-run-51198380967.files.json'],
];

export function loadCorpus(dir = CORPUS_DIR, corpusFile = 'fixtures.json') {
  const corpusPath = join(dir, corpusFile);
  const raw = readFileSync(corpusPath, 'utf8');
  const corpus = JSON.parse(raw);
  const cache = new Map();
  const fixtures = corpus.fixtures.map((f) => {
    let files = f.files;
    if (f.filesRef) {
      if (!cache.has(f.filesRef)) cache.set(f.filesRef, JSON.parse(readFileSync(join(dir, f.filesRef), 'utf8')));
      const ref = cache.get(f.filesRef);
      files = ref.files;
    }
    return { ...f, resolvedFiles: files };
  });
  return { corpus, fixtures, corpusPath, corpusDigest: sha256(raw) };
}

export function checkExpectation(expect, result) {
  const problems = [];
  if (expect.verdict !== result.verdict) problems.push(`verdict expected ${expect.verdict}, got ${result.verdict}`);
  if ('fallback' in expect && expect.fallback !== result.fallback) problems.push(`fallback expected ${expect.fallback}, got ${result.fallback}`);
  for (const code of expect.fallbacksInclude ?? []) {
    if (!(result.fallbacks ?? []).includes(code)) problems.push(`fallbacks missing ${code} (got ${(result.fallbacks ?? []).join(',') || 'none'})`);
  }
  for (const [path, kind] of Object.entries(expect.kinds ?? {})) {
    const r = result.results.find((x) => x.path === path);
    if (!r) problems.push(`no result for ${path}`);
    else if (r.kind !== kind) problems.push(`${path}: kind expected ${kind}, got ${r.kind}`);
  }
  for (const [path, proof] of Object.entries(expect.proofs ?? {})) {
    const r = result.results.find((x) => x.path === path);
    if (!r || r.proof !== proof) problems.push(`${path}: proof expected ${proof}, got ${r?.proof}`);
  }
  return { ok: problems.length === 0, problems };
}

/** Independent-oracle cross-check for the fixtures whose expectation is marked source:'independent-oracle'. */
export function checkOracleExpectation(fixture, result) {
  const problems = [];
  if (fixture.expect?.source !== 'independent-oracle') return { checked: false, matched: true, problems };
  let n = 0;
  for (const file of fixture.resolvedFiles) {
    const o = oracleSpecDecision(file);
    if (!o) continue;
    n++;
    const r = result.results.find((x) => x.path === file.path);
    if (!r) { problems.push(`oracle: no analyzer result for ${file.path}`); continue; }
    if (r.verdict !== undefined) { /* per-file results carry runtimeImpact, not verdict */ }
    const actualVerdict = r.runtimeImpact === 'none' ? 'inert' : 'forces-full';
    if (actualVerdict !== o.verdict) problems.push(`oracle: ${file.path}: oracle ${o.verdict}, analyzer ${actualVerdict}`);
    if (r.kind !== o.kind) problems.push(`oracle: ${file.path}: oracle kind ${o.kind}, analyzer ${r.kind}`);
    if (o.verdict === 'inert' && r.proof !== o.proof) problems.push(`oracle: ${file.path}: oracle proof ${o.proof}, analyzer ${r.proof}`);
    if (o.verdict === 'forces-full' && r.fallback !== o.fallback) problems.push(`oracle: ${file.path}: oracle fallback ${o.fallback}, analyzer ${r.fallback}`);
    const ek = fixture.expect.kinds?.[file.path];
    if (ek !== undefined && ek !== o.kind) problems.push(`oracle: ${file.path}: fixture expect kind ${ek}, oracle ${o.kind}`);
    const ep = fixture.expect.proofs?.[file.path];
    if (ep !== undefined && ep !== o.proof) problems.push(`oracle: ${file.path}: fixture expect proof ${ep}, oracle ${o.proof}`);
  }
  if (n === 0) problems.push('oracle: fixture is marked source:independent-oracle but contains no spec path');
  if (fixture.expect.fallback !== undefined && fixture.expect.fallback !== result.fallback) problems.push(`oracle: fixture fallback ${fixture.expect.fallback}, analyzer ${result.fallback}`);
  return { checked: true, matched: problems.length === 0, problems };
}

export function runCorpus(dir = CORPUS_DIR, corpusFile = 'fixtures.json', repoRoot = REPO_ROOT) {
  const { corpus, fixtures, corpusDigest } = loadCorpus(dir, corpusFile);
  const rows = [];
  const mismatches = [];
  const fallbackCounts = {};
  const verdictCounts = { inert: 0, 'forces-full': 0 };
  let oracleFixturesChecked = 0;
  let oracleFixturesMatched = 0;
  for (const f of fixtures) {
    const result = analyzeChangeSet({ repo: f.provenance?.repo ?? 'mshall/kiorly-marketplace', files: f.resolvedFiles });
    const expected = f.expect ?? {};
    const check = checkExpectation(expected, result);
    const oracle = checkOracleExpectation(f, result);
    if (oracle.checked) { oracleFixturesChecked++; if (oracle.matched) oracleFixturesMatched++; }
    const problems = [...check.problems, ...oracle.problems];
    verdictCounts[result.verdict] = (verdictCounts[result.verdict] ?? 0) + 1;
    if (result.fallback) fallbackCounts[result.fallback] = (fallbackCounts[result.fallback] ?? 0) + 1;
    const kinds = {};
    for (const r of result.results) kinds[r.path] = r.kind;
    rows.push({
      id: f.id,
      provenanceKind: f.provenance?.kind ?? null,
      fileCount: result.fileCount,
      verdict: result.verdict,
      class: result.class,
      narrowAllowed: result.narrowAllowed,
      fallback: result.fallback,
      fallbacks: result.fallbacks ?? [],
      inputDigest: result.inputDigest,
      kinds,
      expectationMatched: check.ok,
      oracle: oracle.checked ? { matched: oracle.matched } : null,
      ...(problems.length ? { problems } : {}),
    });
    if (!check.ok || !oracle.matched) mismatches.push({ id: f.id, problems });
  }
  const artifactDigests = {};
  for (const [name, rel] of ARTIFACTS) {
    try { artifactDigests[name] = sha256(readFileSync(join(repoRoot, rel))); } catch { artifactDigests[name] = null; }
  }
  const evidence = {
    schema: 'kiorly.semantic-change-corpus-run/v0',
    analyzer: SCHEMA,
    analyzerPolicy: POLICY.version,
    specContentProofVersion: SPEC_CONTENT_PROOF_VERSION,
    policyDigest: policyDigest(),
    oracle: { module: '.github/ci/semantic-change-oracle.mjs', schema: ORACLE_SCHEMA },
    corpusSchema: corpus.schema,
    corpusDigest,
    artifactDigests,
    // Runtime version is deliberately NOT part of the evidence: it is compared byte-for-byte with a fresh run in CI,
    // whose Node version differs from developer machines (CI v26 vs local v24). The CLI prints process.version instead.
    label: 'FIXTURE_TESTED (Marketplace copy of the Clinic PR 780 Phase 1 corpus; Phase 2 shadow wiring is report-only, never a selector or gate)',
    totals: {
      fixtures: fixtures.length,
      observedRealFixtures: rows.filter((r) => r.provenanceKind !== 'constructed-control').length,
      constructedControls: rows.filter((r) => r.provenanceKind === 'constructed-control').length,
      matched: rows.filter((r) => r.expectationMatched && (!r.oracle || r.oracle.matched)).length,
      mismatched: mismatches.length,
      verdicts: verdictCounts,
      fallbacks: fallbackCounts,
      filesAnalysed: rows.reduce((s, r) => s + r.fileCount, 0),
      oracleFixturesChecked,
      oracleFixturesMatched,
    },
    mismatches,
    fixtures: rows,
  };
  return evidence;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : dflt; };
  const corpusPath = resolve(arg('--corpus', join(CORPUS_DIR, 'fixtures.json')));
  const dir = dirname(corpusPath);
  const corpusFile = relative(dir, corpusPath);
  const out = resolve(arg('--out', join(CORPUS_DIR, 'corpus-run.evidence.json')));
  const evidence = runCorpus(dir, corpusFile);
  writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n');
  const t = evidence.totals;
  console.log(`corpus (node ${process.version}): ${t.fixtures} fixtures (${t.observedRealFixtures} observed real, ${t.constructedControls} constructed controls), ${t.filesAnalysed} file entries`);
  console.log(`verdicts: inert=${t.verdicts.inert} forces-full=${t.verdicts['forces-full']} | matched=${t.matched}/${t.fixtures} mismatched=${t.mismatched}`);
  console.log(`oracle: ${t.oracleFixturesMatched}/${t.oracleFixturesChecked} spec-expectation fixtures matched the independent oracle`);
  console.log(`fallbacks: ${Object.entries(t.fallbacks).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  for (const r of evidence.fixtures) console.log(`  ${r.expectationMatched && (!r.oracle || r.oracle.matched) ? 'OK  ' : 'FAIL'} ${r.id} -> ${r.verdict}${r.fallback ? ` [${r.fallback}]` : ''} files=${r.fileCount}`);
  if (evidence.mismatches.length) { for (const m of evidence.mismatches) console.error(`MISMATCH ${m.id}: ${m.problems.join('; ')}`); process.exit(1); }
}
