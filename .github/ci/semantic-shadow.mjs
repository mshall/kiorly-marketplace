#!/usr/bin/env node
// V22.3 WS-D Phase 2 — SHADOW wiring for the semantic change certifier. REPORT-ONLY: nothing reads this verdict for selection.
//
// What it does (one run = one artifact, `semantic.json`, uploaded by the `changes` job as artifact `semantic-shadow`):
//   1. resolves the event base SHA and PR head SHA (full 40-hex; from github.event.pull_request.{base,head}.sha in CI);
//   2. reads the certifier from the APPROVED BASE COMMIT's git object through loadTrustedAnalyzer (`.github/ci/semantic-change-analyzer.mjs`
//      at baseSha), pinned to the digest of the reviewed Clinic PR 780 analyzer. It never imports the analyzer from the PR checkout;
//   3. builds the PR change set from git objects: diff of merge-base(baseSha, headSha) -> headSha (the GitHub PR-files change set),
//      reading before blobs from the merge base and after blobs from the head. Statuses R###/C### are mapped explicitly, with previousPath;
//   4. calls analyzeChangeSet({ repo, files }) on the loaded (base) analyzer and records verdict + inputDigest + per-file results;
//   5. records the A+3 binding: headSha, baseSha, mergeTreeHash (= first line of `git merge-tree --write-tree baseSha headSha`);
//   6. records trustRecord(loaded): baseCommit, analyzerPath, analyzerDigest, policyDigest, policyVersion and policy sources;
//   7. fails closed: every error or adapter guard yields verdict `forces-full` with a machine fallback code, never throws on bad input.
//
// Adapter guards (conservative additions on top of the frozen analyzer; they can only turn a verdict into forces-full):
//   * non-regular blobs (symlink 120000 / gitlink 160000) and git typechanges T: the analyzer input has no mode field, so the
//     adapter never lets a symlinked `Docs/x.md` be certified by the path-only doc rule;
//   * any regular file-mode change (100644 <-> 100755): the token-equality proof cannot see the executable bit;
//   * unsupported git diff statuses, unreadable/oversized blobs (> MAX_BLOB_BYTES), and an unavailable merge tree.
//
// Rollback: repository variable CI_SEMANTIC_MODE=off. The workflow skips the new steps when it is off; invoked directly with
// CI_SEMANTIC_MODE=off this module writes a `status: "disabled"` artifact without touching git, the analyzer or the trust loader.
//
// Usage: node .github/ci/semantic-shadow.mjs --repo-root . --out "$RUNNER_TEMP/semantic.json"
// Env: BASE_SHA, HEAD_SHA, PR, RUN_ID, RUN_ATTEMPT, BASE_REF, REPO, CI_SEMANTIC_MODE (all supplied by the workflow step).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTrustedAnalyzer, trustRecord } from './semantic-change-trusted.mjs';

export const SHADOW_SCHEMA = 'kiorly.semantic-shadow/v1';
// SHA-256 of the analyzer source landed by Clinic PR 780 (merged 8c80bb85). The trusted load is pinned to it: the base commit's
// `.github/ci/semantic-change-analyzer.mjs` must hash to exactly this reviewed digest or the adapter fails closed.
// Updating the analyzer requires updating this pin in the same PR (the parity test asserts pin == sha256(local analyzer file)).
export const APPROVED_ANALYZER_DIGEST = '8e88e2223e6bbfbfe5a3d717cb0f5a472b8f02f1a6b2c03bd8b6432da94b984e';
export const MAX_BLOB_BYTES = 8 * 1024 * 1024;
const FULL_SHA = /^[0-9a-f]{40}$/;
const ZERO_OID = /^0+$/;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function shadowError(code, message) {
  const e = new Error(message);
  e.shadowCode = code;
  return e;
}
function failCode(e, fallback = 'SHADOW_INTERNAL_ERROR') {
  const c = e?.shadowCode ?? e?.code;
  return typeof c === 'string' && c.startsWith('SHADOW_') ? c : fallback;
}
function errorText(e) {
  return String(e?.message ?? e).split('\n')[0].slice(0, 1000);
}
const shadowMode = (value) => (String(value ?? '').trim().toLowerCase() === 'off' ? 'off' : 'shadow');
const cleanSha = (value) => (typeof value === 'string' && FULL_SHA.test(value.trim()) ? value.trim() : null);
const isRegularMode = (mode) => mode === '100644' || mode === '100755';

/**
 * Parse `git diff --raw -z -M --full-index` output. One entry per changed file:
 *   { status: 'M' | 'A' | 'D' | 'R###' | 'C###' | 'T' | ..., path, previousPath (for R/C, else null), oldMode, newMode, oldSha, newSha }
 * Paths are taken verbatim from the NUL-separated stream (no quoting, spaces preserved). Throws on malformed records.
 */
export function parseRawDiff(raw) {
  if (typeof raw !== 'string') throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'git diff output is not text');
  if (raw.length === 0) return [];
  const tokens = raw.split('\0');
  if (tokens[tokens.length - 1] === '') tokens.pop();
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const header = tokens[i++];
    if (!header.startsWith(':')) throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'malformed raw diff record: header does not start with ":"');
    const parts = header.slice(1).split(' ');
    if (parts.length !== 5 || parts.some((p) => p.length === 0)) throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'malformed raw diff record: expected "oldMode newMode oldSha newSha status"');
    const [oldMode, newMode, oldSha, newSha, status] = parts;
    if (!/^[0-7]{6}$/.test(oldMode) || !/^[0-7]{6}$/.test(newMode)) throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'malformed raw diff record: invalid file mode');
    let path;
    let previousPath = null;
    if (status.startsWith('R') || status.startsWith('C')) {
      if (i + 1 >= tokens.length) throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'malformed raw diff record: rename/copy without both paths');
      previousPath = tokens[i++];
      path = tokens[i++];
    } else {
      if (i >= tokens.length) throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'malformed raw diff record: missing path');
      path = tokens[i++];
    }
    if (path.length === 0 || (previousPath !== null && previousPath.length === 0)) throw shadowError('SHADOW_DIFF_PARSE_FAILED', 'malformed raw diff record: empty path');
    entries.push({ status, path, previousPath, oldMode, newMode, oldSha, newSha });
  }
  return entries;
}

/** Read one blob from the local git object database (never from the working tree). Throws SHADOW_BLOB_* on failure. */
export function readGitBlob(repoRoot, sha) {
  let buf;
  try {
    buf = execFileSync('git', ['-C', repoRoot, 'cat-file', 'blob', sha], { maxBuffer: MAX_BLOB_BYTES * 2, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const code = e?.code === 'ENOBUFS' ? 'SHADOW_BLOB_TOO_LARGE' : 'SHADOW_BLOB_UNREADABLE';
    throw shadowError(code, `cannot read git blob ${sha}: ${errorText(e)}`);
  }
  if (buf.length > MAX_BLOB_BYTES) throw shadowError('SHADOW_BLOB_TOO_LARGE', `git blob ${sha} is ${buf.length} bytes (limit ${MAX_BLOB_BYTES})`);
  return buf.toString('utf8');
}

function analyzerStatusFor(rawStatus) {
  switch (rawStatus[0]) {
    case 'A': return 'added';
    case 'M': return 'modified';
    case 'D': return 'removed';
    case 'R': return 'renamed';
    case 'C': return 'copied';
    case 'T': return 'modified'; // guarded: a typechange is never certified
    default: return rawStatus; // unknown to normalizeStatus -> UNKNOWN_STATUS, and guarded below
  }
}

/**
 * Build the analyzer change set from git objects: diff mergeBase -> head. Never reads the working tree.
 * Returns { files, records, guards }. `files` are analyzer inputs (path, optional previousPath, status, optional before/after);
 * `records` are the artifact metadata (same status strings plus blob SHA-256 digests, never file contents);
 * `guards` are fail-closed adapter findings.
 */
export function collectChangeSet({ repoRoot, diffBaseSha, headSha }) {
  let raw;
  try {
    raw = execFileSync('git', [
      '-C', repoRoot, 'diff', '--raw', '-z', '-M', '--full-index', '--no-ext-diff', '--no-textconv', diffBaseSha, headSha,
    ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    throw shadowError('SHADOW_DIFF_FAILED', `git diff ${diffBaseSha} ${headSha} failed: ${errorText(e)}`);
  }
  const entries = parseRawDiff(raw);
  const guards = [];
  const files = [];
  const records = [];
  const addGuard = (code, path, detail) => {
    if (!guards.some((g) => g.code === code && g.path === path)) guards.push({ code, path, detail });
  };
  for (const e of entries) {
    const kind = e.status[0];
    const supported = ['A', 'M', 'D', 'R', 'C', 'T'].includes(kind);
    const status = analyzerStatusFor(e.status);
    if (!supported) addGuard('SHADOW_UNSUPPORTED_DIFF_STATUS', e.path, `git diff status ${e.status}`);
    const added = kind === 'A';
    const removed = kind === 'D';
    if (kind === 'T') addGuard('SHADOW_NON_REGULAR_FILE', e.path, `git typechange ${e.oldMode} -> ${e.newMode}`);
    if (!added && !isRegularMode(e.oldMode)) addGuard('SHADOW_NON_REGULAR_FILE', e.path, `base mode ${e.oldMode} is not a regular file`);
    if (!removed && !isRegularMode(e.newMode)) addGuard('SHADOW_NON_REGULAR_FILE', e.path, `head mode ${e.newMode} is not a regular file`);
    if (!added && !removed && kind !== 'T' && isRegularMode(e.oldMode) && isRegularMode(e.newMode) && e.oldMode !== e.newMode) {
      addGuard('SHADOW_MODE_CHANGED', e.path, `file mode ${e.oldMode} -> ${e.newMode}`);
    }
    let before;
    let after;
    const readSide = (sha, label) => {
      if (!sha || ZERO_OID.test(sha)) { addGuard('SHADOW_BLOB_UNREADABLE', e.path, `${label} blob id is missing`); return undefined; }
      try { return readGitBlob(repoRoot, sha); }
      catch (err) { addGuard(failCode(err, 'SHADOW_BLOB_UNREADABLE'), e.path, `${label} ${errorText(err)}`); return undefined; }
    };
    if (supported) {
      if (added) {
        if (isRegularMode(e.newMode)) after = readSide(e.newSha, 'head');
      } else if (removed) {
        if (isRegularMode(e.oldMode)) before = readSide(e.oldSha, 'base');
      } else if (kind !== 'T') {
        if (isRegularMode(e.oldMode)) before = readSide(e.oldSha, 'base');
        if (isRegularMode(e.newMode)) after = readSide(e.newSha, 'head');
      }
    }
    files.push({
      path: e.path,
      ...(e.previousPath ? { previousPath: e.previousPath } : {}),
      status,
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
    });
    records.push({
      path: e.path,
      previousPath: e.previousPath ?? null,
      status,
      rawStatus: e.status,
      oldMode: e.oldMode,
      newMode: e.newMode,
      beforeSha256: typeof before === 'string' ? sha256(before) : null,
      afterSha256: typeof after === 'string' ? sha256(after) : null,
    });
  }
  return { files, records, guards };
}

function computeMergeBase(repoRoot, baseSha, headSha) {
  const r = spawnSync('git', ['-C', repoRoot, 'merge-base', baseSha, headSha], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const out = String(r.stdout ?? '').trim().split('\n')[0] ?? '';
  const why = String(r.stderr ?? '').trim().split('\n')[0] ?? '';
  if (r.error || r.status !== 0 || !FULL_SHA.test(out)) {
    throw shadowError('SHADOW_NO_MERGE_BASE', `git merge-base ${baseSha} ${headSha} failed (exit ${r.status ?? 'n/a'}${why ? `: ${why}` : ''})`);
  }
  return out;
}

/** WS-A+3 merge tree: first line of `git merge-tree --write-tree <baseSha> <headSha>` (git >= 2.38). */
function computeMergeTree(repoRoot, baseSha, headSha) {
  const r = spawnSync('git', ['-C', repoRoot, 'merge-tree', '--write-tree', baseSha, headSha], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) return { ok: false, detail: errorText(r.error) };
  const first = String(r.stdout ?? '').split('\n')[0].trim();
  if (r.status === 0 && FULL_SHA.test(first)) return { ok: true, tree: first };
  const why = String(r.stderr ?? '').trim().split('\n')[0] ?? '';
  return { ok: false, detail: `git merge-tree --write-tree exited ${r.status}${why ? `: ${why}` : ''}` };
}

function baseArtifact(env) {
  const pr = /^\d+$/.test(String(env.PR ?? '').trim()) ? Number(env.PR) : null;
  return {
    schema: SHADOW_SCHEMA,
    mode: shadowMode(env.CI_SEMANTIC_MODE),
    reportOnly: true,
    enforced: false,
    selectorChanged: false,
    status: 'error',
    verdict: null,
    analyzerVerdict: null,
    analyzerFallback: null,
    class: null,
    narrowAllowed: false,
    fallback: null,
    fallbacks: [],
    inputDigest: null,
    repo: typeof env.REPO === 'string' && env.REPO.length > 0 ? env.REPO : 'mshall/kiorly-marketplace',
    pr,
    runId: env.RUN_ID ? String(env.RUN_ID) : null,
    runAttempt: env.RUN_ATTEMPT ? String(env.RUN_ATTEMPT) : null,
    baseRef: env.BASE_REF ? String(env.BASE_REF) : null,
    headSha: cleanSha(env.HEAD_SHA),
    baseSha: cleanSha(env.BASE_SHA),
    mergeBaseSha: null,
    mergeTreeHash: null,
    trustRecord: null,
    changeSet: null,
    results: [],
    reasons: [],
    adapterGuards: [],
    error: null,
  };
}

/**
 * Run one shadow evaluation and write the semantic artifact. Never throws for bad input / missing objects / a failed trusted
 * load: it returns (and writes) an artifact with status 'error' or 'fail-closed' and verdict 'forces-full'.
 */
export async function runShadow({ repoRoot, env = process.env, outFile } = {}) {
  const artifact = baseArtifact(env);
  if (artifact.mode === 'off') {
    artifact.status = 'disabled';
    artifact.reasons = ['CI_SEMANTIC_MODE=off: semantic shadow disabled by repository variable (rollback); no analyzer loaded, no verdict produced'];
    writeArtifact(outFile, artifact);
    return artifact;
  }
  let phase = 'input';
  try {
    if (typeof repoRoot !== 'string' || repoRoot.length === 0) throw shadowError('SHADOW_INVALID_INPUT', 'repoRoot is required');
    const root = resolve(repoRoot);
    const baseSha = cleanSha(env.BASE_SHA);
    const headSha = cleanSha(env.HEAD_SHA);
    if (!baseSha || !headSha) {
      throw shadowError('SHADOW_INVALID_INPUT', `BASE_SHA and HEAD_SHA must be full lowercase 40-hex commit SHAs (got base=${JSON.stringify(env.BASE_SHA ?? null)}, head=${JSON.stringify(env.HEAD_SHA ?? null)})`);
    }
    artifact.baseSha = baseSha;
    artifact.headSha = headSha;

    phase = 'merge-base';
    const mergeBase = computeMergeBase(root, baseSha, headSha);
    artifact.mergeBaseSha = mergeBase;

    phase = 'merge-tree';
    const mt = computeMergeTree(root, baseSha, headSha);
    if (mt.ok) artifact.mergeTreeHash = mt.tree;
    else artifact.adapterGuards.push({ code: 'SHADOW_MERGE_TREE_UNAVAILABLE', path: null, detail: mt.detail });

    phase = 'trusted-load';
    let loaded;
    try {
      loaded = await loadTrustedAnalyzer({ repoRoot: root, baseRef: baseSha, expectedDigest: APPROVED_ANALYZER_DIGEST });
    } catch (e) {
      throw shadowError('SHADOW_TRUSTED_LOAD_FAILED', errorText(e));
    }
    artifact.trustRecord = trustRecord(loaded);

    phase = 'diff';
    const cs = collectChangeSet({ repoRoot: root, diffBaseSha: mergeBase, headSha });
    artifact.changeSet = { fileCount: cs.files.length, files: cs.records };
    artifact.adapterGuards.push(...cs.guards);

    phase = 'analyze';
    let result;
    try {
      result = loaded.analyzer.analyzeChangeSet({ repo: artifact.repo, files: cs.files });
    } catch (e) {
      throw shadowError('SHADOW_ANALYZE_FAILED', errorText(e));
    }
    if (!result || typeof result !== 'object' || typeof result.verdict !== 'string') throw shadowError('SHADOW_ANALYZE_FAILED', 'analyzer returned no verdict');
    artifact.analyzerVerdict = result.verdict;
    artifact.analyzerFallback = result.fallback ?? null;
    artifact.inputDigest = typeof result.inputDigest === 'string' ? result.inputDigest : null;
    artifact.results = Array.isArray(result.results) ? result.results : [];
    artifact.reasons = Array.isArray(result.reasons) ? [...result.reasons] : [];

    const guardCodes = [...new Set(artifact.adapterGuards.map((g) => g.code))];
    if (guardCodes.length > 0) {
      artifact.status = 'fail-closed';
      artifact.verdict = 'forces-full';
      artifact.class = 'unknown';
      artifact.narrowAllowed = false;
      artifact.fallback = guardCodes[0];
      artifact.fallbacks = [...new Set([...guardCodes, ...(Array.isArray(result.fallbacks) ? result.fallbacks : []), ...(result.fallback ? [result.fallback] : [])])];
      for (const g of artifact.adapterGuards) artifact.reasons.push(`ADAPTER GUARD [${g.code}] ${g.path ?? ''}${g.detail ? `: ${g.detail}` : ''}`);
    } else {
      artifact.status = 'ok';
      artifact.verdict = result.verdict;
      artifact.class = result.class ?? null;
      artifact.narrowAllowed = result.narrowAllowed === true;
      artifact.fallback = result.fallback ?? null;
      artifact.fallbacks = Array.isArray(result.fallbacks) ? [...result.fallbacks] : (result.fallback ? [result.fallback] : []);
      if (typeof result.rule === 'string') artifact.rule = result.rule;
    }
  } catch (e) {
    const code = failCode(e, 'SHADOW_INTERNAL_ERROR');
    artifact.status = 'error';
    artifact.verdict = 'forces-full';
    artifact.class = 'unknown';
    artifact.narrowAllowed = false;
    artifact.fallback = code;
    artifact.fallbacks = [...new Set([code, ...artifact.adapterGuards.map((g) => g.code)])];
    artifact.error = errorText(e);
    artifact.reasons = [...artifact.reasons, `shadow adapter failed closed at ${phase}: ${code}: ${artifact.error}`];
  }
  writeArtifact(outFile, artifact);
  return artifact;
}

function writeArtifact(outFile, artifact) {
  if (!outFile) return;
  const abs = resolve(outFile);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(artifact, null, 2) + '\n');
}

function parseArgs(argv) {
  const o = { repoRoot: process.cwd(), outFile: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo-root') o.repoRoot = argv[++i];
    else if (a === '--out') o.outFile = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

async function main(argv) {
  let args;
  try { args = parseArgs(argv); } catch (e) { console.error(`semantic-shadow: ${e.message}`); return 2; }
  try {
    const a = await runShadow({ repoRoot: args.repoRoot, env: process.env, outFile: args.outFile });
    console.error(`semantic-shadow [${a.mode}] status=${a.status} verdict=${a.verdict} fallback=${a.fallback ?? '-'} pr=${a.pr ?? '-'} head=${a.headSha ?? '-'} base=${a.baseSha ?? '-'} mergeTree=${a.mergeTreeHash ?? '-'} inputDigest=${a.inputDigest ?? '-'} reportOnly=true enforced=false`);
    if (a.status === 'error') console.error(`semantic-shadow failed closed: ${a.error}`);
    if (a.adapterGuards.length > 0) for (const g of a.adapterGuards) console.error(`semantic-shadow adapter guard [${g.code}] ${g.path ?? ''}${g.detail ? `: ${g.detail}` : ''}`);
    return 0;
  } catch (e) {
    console.error(`semantic-shadow: internal error: ${errorText(e)}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
