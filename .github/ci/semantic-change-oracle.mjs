#!/usr/bin/env node
// V22.3 WS-D (W882 condition C1): INDEPENDENT ORACLE for the leaf-spec expectations of the fixture corpus.
//
// Why this file exists
//   The prototype's corpus expectation for PR 594 (and PR 609 / PR 592's added spec) was "inert because the prototype said so":
//   a circular expectation. W882 requires the PR 594 corpus expectation to come from an independent oracle. This module is
//   that oracle for the spec fixtures: it does NOT import the analyzer, has its own lexer-free (raw text + line diff) rules
//   and derives the expected verdict of a spec change directly from the before/after content.
//
// Independence (deliberately different mechanism from scripts/ci/semantic-change-analyzer.mjs)
//   analyzer : JS/TS token stream -> token scans -> import extraction from tokens
//   oracle   : raw text regexes -> line-based import regexes -> line diff between before and after (for the basis text)
//   The oracle is only a second opinion for the small, explicitly listed spec-content rule set. It is not a replacement
//   for the analyzer and it is not fail-safe for arbitrary JavaScript (regexes read raw text; commented-out mentions count).
//   It is used on the reviewed corpus and on the negative probes in the tests; disagreement fails the test suite.

import path from 'node:path';

export const ORACLE_SCHEMA = 'kiorly.semantic-change-oracle/v1';

// The three Jest projects (same paths as apps/api/jest.config.js; re-declared here on purpose so the oracle shares no code).
const SPEC_PROJECTS = [
  { project: 'unit', re: /^apps\/api\/src\/.+\.unit\.spec\.ts$/ },
  { project: 'integration', re: /^apps\/api\/test\/.+\.int\.spec\.ts$/ },
  { project: 'two-service', re: /^apps\/api\/test-two-service\/.+\.int\.spec\.ts$/ },
];

// jest members that only create/inspect per-test mock functions or timers in the spec's own sandbox.
const JEST_SAFE = new Set(['fn', 'isMockFunction', 'mocked', 'clearAllMocks', 'resetAllMocks', 'restoreAllMocks', 'clearAllTimers', 'resetAllTimers', 'useFakeTimers', 'useRealTimers', 'advanceTimersByTime', 'advanceTimersByTimeAsync', 'runAllTimers', 'runAllTimersAsync', 'runOnlyPendingTimers', 'runOnlyPendingTimersAsync', 'setTimeout', 'retryTimes', 'getRealSystemTime', 'setSystemTime']);
const GLOBAL_STATE_RE = /(?:^|[^\w$])(process|globalThis|global)(?![\w$])/;
const DYNAMIC_CODE_RE = /(?:^|[^\w$])(eval|Function)(?![\w$])/;
const EXPORT_RE = /(?:^|[^\w$])(export|exports)(?![\w$])/;
const SIDE_EFFECT_RE = /(?:^|[^\w$])(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|writeSync|openSync|open|copyFile|copyFileSync|cp|cpSync|rename|renameSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|truncate|truncateSync|mkdir|mkdirSync|mkdtemp|mkdtempSync|chmod|chmodSync|symlink|symlinkSync|link|linkSync|toMatchSnapshot|toMatchInlineSnapshot|toThrowErrorMatchingSnapshot|toThrowErrorMatchingInlineSnapshot|toMatchFileSnapshot|spawn|spawnSync|execSync|execFile|execFileSync|fork)(?![\w$])/;
const EXEC_CALL_RE = /(^|[^\w$.])exec\s*\(/;

const TEST_HELPER_RE = /^(?:apps\/api\/test|apps\/api\/test-two-service)\/|(?:^|\/)(?:__tests__|__mocks__|__fixtures__)\/|(?:^|\/)test-(?:utils|helpers|support)\/|(?:\.|-)(?:helper|helpers|test-utils|fixture|fixtures|mock|mocks|stub|stubs|factory|builder)\.(?:[cm]?[jt]sx?)$/;

// Modules a leaf spec may not load at all (aliasing guard: `import { writeFileSync as w } from 'node:fs'`).
const FORBIDDEN_MODULES = new Map([
  ['node:process', 'SPEC_ENV_OR_GLOBAL_STATE'], ['process', 'SPEC_ENV_OR_GLOBAL_STATE'],
  ['node:fs', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ['fs', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
  ['node:fs/promises', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ['fs/promises', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
  ['node:child_process', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ['child_process', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
  ['node:vm', 'SPEC_DYNAMIC_CODE'], ['vm', 'SPEC_DYNAMIC_CODE'],
  ['node:worker_threads', 'SPEC_CONTENT_UNPROVEN'], ['worker_threads', 'SPEC_CONTENT_UNPROVEN'],
  ['node:module', 'SPEC_CONTENT_UNPROVEN'], ['module', 'SPEC_CONTENT_UNPROVEN'],
]);

export function oracleSpecProject(specPath) {
  return SPEC_PROJECTS.find((p) => p.re.test(specPath)) ?? null;
}

/** Raw-text scan for a disallowed jest usage. Returns e.g. 'jest.mock' or 'jest (aliased)' or null. */
function jestProblem(after) {
  const callRe = /\bjest\s*\.\s*([A-Za-z_$][\w$]*)\s*(\(|<(?![=]))?/g;
  const matched = new Set();
  let m;
  while ((m = callRe.exec(after)) !== null) {
    matched.add(m.index);
    const member = m[1];
    const called = Boolean(m[2]);
    if (!JEST_SAFE.has(member)) return `jest.${member}`;
    if (!called) return `jest.${member} (not a direct call)`;
  }
  // Any remaining `jest` token (alias, destructuring, bare reference, `jest['mock']`) is not an allowlisted call.
  const anyJest = /\bjest\b/g;
  while ((m = anyJest.exec(after)) !== null) {
    const inside = [...matched].some((start) => m.index >= start && m.index < start + 5);
    if (!inside) return 'jest (aliased or not a direct allowlisted call)';
  }
  return null;
}

/** Line-based import extraction (deliberately not the analyzer's token parser). */
function lineImports(text) {
  const specs = [];
  const re1 = /(?:^|\n)[ \t]*import[ \t]+(?:type[ \t]+)?[^\n]*?\bfrom[ \t]*['"]([^'"]+)['"]/g;
  const re2 = /(?:^|\n)[ \t]*import[ \t]*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re1.exec(text)) !== null) specs.push(m[1]);
  while ((m = re2.exec(text)) !== null) specs.push(m[1]);
  const re3 = /(?:^|[^\w$.])require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = re3.exec(text)) !== null) specs.push(m[1]);
  const re4 = /(?:^|[^\w$.])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = re4.exec(text)) !== null) specs.push(m[1]);
  // Non-literal dynamic import / dynamic require is not provable by the oracle.
  const dynamicNonLiteral = /(?:^|[^\w$.])(?:import|require)\s*\(\s*(?!['"])/.test(text) || /(?:^|[^\w$.])require\s*\(\s*\)/.test(text);
  return { specs: [...new Set(specs)], dynamicNonLiteral };
}

function newImportProblem(specPath, beforeImports, afterImports) {
  const base = new Set(beforeImports.specs);
  for (const spec of afterImports.specs) {
    if (base.has(spec)) continue;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const dir = specPath.includes('/') ? specPath.slice(0, specPath.lastIndexOf('/')) : '';
      const resolved = path.posix.normalize(path.posix.join(dir, spec));
      if (!resolved.startsWith('../') && TEST_HELPER_RE.test(resolved)) continue;
    }
    return spec;
  }
  return null;
}

/** Tiny line diff (LCS) used only to describe what the change adds; no analyzer code involved. */
export function addedLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length; const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const added = []; let removed = 0;
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { removed++; i++; } else { added.push(b[j]); j++; }
  }
  removed += n - i;
  while (j < m) added.push(b[j++]);
  return { added, removed };
}

/**
 * Independent expectation for ONE spec file entry: { verdict, kind, proof?, fallback?, basis } or null for a non-spec path.
 *   status 'removed'                         -> forces-full TEST_DELETION UNKNOWN
 *   modified without readable before/after   -> forces-full CONTENT_MISSING UNKNOWN   (C3)
 *   added without readable after             -> forces-full CONTENT_MISSING UNKNOWN   (C3)
 *   disallowed jest / process|global state / dynamic code / export / side effect -> forces-full UNKNOWN (C1)
 *   new import that is not a proven helper   -> forces-full SPEC_NEW_PRODUCTION_IMPORT UNKNOWN (C1)
 *   otherwise                                -> inert TEST_ONLY_LEAF_SPEC (C1 content-proof)
 */
export function oracleSpecDecision(file) {
  if (!file || typeof file !== 'object' || typeof file.path !== 'string') return null;
  const project = oracleSpecProject(file.path);
  if (!project) return null;
  const status = String(file.status ?? '').toLowerCase();
  const pathName = file.path;
  if (status === 'removed' || status === 'deleted') return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'TEST_DELETION', basis: 'deleting a test is a coverage change' };
  if (status !== 'modified' && status !== 'added') return null;
  const readable = (v) => typeof v === 'string' && v.trim().length > 0;
  if (status === 'modified' && (!readable(file.before) || !readable(file.after))) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'CONTENT_MISSING', basis: 'C3: modified spec without readable before and after content' };
  if (status === 'added' && !readable(file.after)) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'CONTENT_MISSING', basis: 'C3: added spec without readable after content' };
  const after = file.after;
  const jp = jestProblem(after);
  if (jp) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_MODULE_MOCK', basis: `after content uses ${jp}` };
  const gs = GLOBAL_STATE_RE.exec(after);
  if (gs) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_ENV_OR_GLOBAL_STATE', basis: `after content references ${gs[1]}` };
  const dy = DYNAMIC_CODE_RE.exec(after);
  if (dy) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_DYNAMIC_CODE', basis: `after content references ${dy[1]}` };
  const ex = EXPORT_RE.exec(after);
  if (ex) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_EXPORT_UNPROVEN', basis: `after content contains ${ex[1]}` };
  const se = SIDE_EFFECT_RE.exec(after) ?? EXEC_CALL_RE.exec(after);
  if (se) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE', basis: `after content contains a fixture/snapshot/child-process effect (${se[1] ?? 'exec'})` };
  const afterImports = lineImports(after);
  if (afterImports.dynamicNonLiteral) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_CONTENT_UNPROVEN', basis: 'non-literal dynamic import/require' };
  for (const spec of afterImports.specs) {
    const fb = FORBIDDEN_MODULES.get(spec);
    if (fb) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: fb, basis: `after content loads forbidden module ${spec}` };
  }
  const beforeImports = status === 'modified' ? lineImports(file.before) : { specs: [] };
  if (beforeImports.dynamicNonLiteral) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_CONTENT_UNPROVEN', basis: 'before content has non-literal dynamic import/require' };
  const nip = newImportProblem(pathName, beforeImports, afterImports);
  if (nip) return { verdict: 'forces-full', kind: 'UNKNOWN', fallback: 'SPEC_NEW_PRODUCTION_IMPORT', basis: `new import ${nip} is not a proven test helper` };
  const basis = status === 'added'
    ? `added ${project.project} spec: readable content, helper-only imports, no mock/env/global/export/side effect`
    : `modified ${project.project} spec: readable content, no new non-helper imports, no mock/env/global/export/side effect`;
  return { verdict: 'inert', kind: 'TEST_ONLY_LEAF_SPEC', proof: `jest-project:${project.project}+spec-content-safe`, basis };
}

export { ORACLE_SCHEMA as SCHEMA };
