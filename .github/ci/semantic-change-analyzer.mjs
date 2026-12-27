#!/usr/bin/env node
// V22.3 Workstream D+7: SEMANTIC CHANGE ANALYZER (one-way narrowing certifier), Phase 1 code.
// Design note: _docs/ci-speed/V223_WORKSTREAM_D_SEMANTIC_CHANGE_ANALYZER_2026-12-27.md
// Conditions C1-C3 closure (W882): _docs/ci-speed/V223_WS_D_CONDITIONS_CLOSURE_2026-12-28.md
//
// What this module is
//   A pure, deterministic, zero-dependency function over ONE change set. It answers a single question:
//     "Can we PROVE that every changed file is inert for runtime behaviour, or must we fall back to FULL?"
//   It is a certifier, not a selector. It never removes work and never chooses jobs itself; a follow-up wiring PR would
//   consult its verdict inside the existing classifier (`changed-zones.mjs` / the Phase B impact classifier), not replace it.
//   At this stage it is NOT wired into any workflow, script or gate. No workflow edit exists in this lane.
//
// Trusted policy boundary (C2, High)
//   The policy is PART OF THIS MODULE and frozen: no policy parameter is accepted by analyzeFile/analyzeChangeSet, callers
//   passing `input.policy` (or a second analyzeFile argument) are refused with POLICY_OVERRIDE_REFUSED -> forces-full, and the
//   exported policy objects/regexps are frozen. A consumer must load this module from the approved base commit, never from
//   the PR checkout: `scripts/ci/semantic-change-trusted.mjs` reads the blob with `git show <baseSha>:<path>`, records its
//   SHA-256 and imports only that text. The analyzer digest is recorded in the semantic artifact.
//
// Verdicts (fail-safe polarity)
//   verdict 'inert'      -> every changed file has a machine-checked proof of no runtime effect; narrowing may proceed
//                           under the EXISTING selector's own rules (scanner suites still run; this module selects nothing).
//   verdict 'forces-full' -> at least one file is not proven inert (unknown kind, runtime code edit, changed token stream,
//                           directive comment, rename, deletion of a test, missing content, unproven spec content,
//                           malformed input, lexer limit, attempted policy override).
//                           Callers MUST treat this as FULL integration testing. Unknown is never "probably fine".
//
// Proofs recognised in v0
//   1. DOC_PROSE_INERT        markdown prose in the repo's proven-inert docs allowlist; both sides of a rename must be prose.
//   2. TEST_ONLY_LEAF_SPEC    modified/added Jest spec file listed by apps/api/jest.config.js projects (unit / integration /
//                             two-service) WITH readable content AND a spec-content proof (C1 + C3): the post-change file
//                             must not use module mocks or jest APIs outside a tiny allowlist, must not reference process /
//                             global / globalThis, must not write fixtures/snapshots or spawn processes, must not export,
//                             and may not introduce a new import outside the spec's own test project / proven test helpers.
//                             Deleting, renaming or emptying a test is NOT inert; a spec with no readable content is NOT inert.
//   3. TOKEN_EQUIVALENT       JS/TS source whose token stream (comments removed, horizontal whitespace collapsed, line
//                             terminators kept) is identical before and after, with identical directive comments.
//   4. JSON_SEMANTICALLY_EQUAL  JSON file whose canonical JSON.stringify(JSON.parse(x)) is identical before and after.
//   Everything else is UNKNOWN -> forces-full.

import { createHash } from 'node:crypto';
import path from 'node:path';

export const SCHEMA = 'kiorly.semantic-change/v0';
// Version tag of the spec-content proof rules below; bump when the reject-list or import policy changes.
export const SPEC_CONTENT_PROOF_VERSION = 'spec-content-v1';

// Marketplace docs allowlist from `.github/ci/changed-zones.mjs` `isDoc` (W866 audited readers; scanner suites stay on).
export const MARKETPLACE_DOC_RE = Object.freeze(/^(Docs|requests)\/.+\.md$|^[^/]+\.md$/);
// Clinic W401 allowlist (scripts/ci/docs-only/allowlist.mjs) - kept for a later clinic adapter; not used by marketplace fixtures.
export const CLINIC_DOC_RE = Object.freeze(/^(?:_docs\/LLM_HANDOFF\.md|_docs\/agent-mailbox\/.*|_docs\/(?:agent-knowledge|agent-onboarding|architecture-hardening|runbooks|kuxf|experience|ci-speed)\/.+\.md|_docs\/ci-speed\/[^/]+\.evidence\.json)$/);

// Test projects from `apps/api/jest.config.js` (read at marketplace d1a69009): displayName -> testMatch.
// JSON formatting-only proof is limited to boundary registry files whose readers are known to JSON.parse the file and use
// only its parsed value (CODE-READ: the boundary lint scripts read apps/api/boundaries/*.json through JSON.parse; W866 method).
// Any other JSON (package.json, tsconfig, fixtures, lockfiles, OpenAPI) is not certified by v0.
export const JSON_PROOF_RE = Object.freeze(/^apps\/api\/boundaries\/[^/]+\.json$/);

export const SPEC_PROJECTS = Object.freeze([
  Object.freeze({ project: 'unit', re: Object.freeze(/^apps\/api\/src\/.+\.unit\.spec\.ts$/) }),
  Object.freeze({ project: 'integration', re: Object.freeze(/^apps\/api\/test\/.+\.int\.spec\.ts$/) }),
  Object.freeze({ project: 'two-service', re: Object.freeze(/^apps\/api\/test-two-service\/.+\.int\.spec\.ts$/) }),
]);

const JS_TS_EXT = /\.(?:[cm]?[jt]sx?)$/;

// Policy hazards (Decision 12 section 6 + Phase B design section 1.4 HIGH triggers). A hazard path is never certified, even when its
// content proof passes: FULL integration testing applies regardless of a token-equivalent or formatting-only edit. This is the
// policy layer; the proofs below are the semantic layer. Both must agree before a change can be narrowed.
export const HAZARD_RE = Object.freeze(/^(?:\.github\/|apps\/api\/openapi\/|apps\/api\/boundaries\/service-route-map\.json$|libs\.lock\.json$|package-lock\.json$|apps\/api\/test-two-service\/provider\.ref$|apps\/api\/prisma\/(?:schema\.prisma|migrations\/)|apps\/api\/src\/service-ports\/|apps\/api\/src\/main[^/]*\.ts$|apps\/api\/src\/app\.module\.ts$)/);

// The single trusted policy object of this module. Frozen: caller code cannot replace a rule, a regexp or the list.
// Consumers that need to assert which policy ran compare `policyDigest()` against the artifact / approved base.
export const POLICY = Object.freeze({
  version: 'semantic-policy-v1',
  docRe: MARKETPLACE_DOC_RE,
  clinicDocRe: CLINIC_DOC_RE,
  hazardRe: HAZARD_RE,
  specProjects: SPEC_PROJECTS,
  jsonProofRe: JSON_PROOF_RE,
  specContentProofVersion: SPEC_CONTENT_PROOF_VERSION,
});

/** Deterministic SHA-256 of the trusted policy sources; recorded in the semantic artifact next to the analyzer digest. */
export function policyDigest() {
  const canonical = {
    schema: SCHEMA,
    policyVersion: POLICY.version,
    specContentProofVersion: SPEC_CONTENT_PROOF_VERSION,
    docRe: MARKETPLACE_DOC_RE.source,
    clinicDocRe: CLINIC_DOC_RE.source,
    hazardRe: HAZARD_RE.source,
    specProjects: SPEC_PROJECTS.map((s) => ({ project: s.project, re: s.re.source })),
    jsonProofRe: JSON_PROOF_RE.source,
  };
  return sha256(JSON.stringify(canonical));
}

// Comment directives that can change compilation, lint, test-runner configuration, coverage or the shebang. Their presence on
// one side only is never certified as a comment-only change; the always-on lint/typecheck job still sees them, but we do not
// let a "token-equal" diff certify a semantic change to the compilation contract.
const DIRECTIVE_RE = /^\s*(?:@ts-(?:ignore|expect-error|nocheck|check|reference)|@jsx(?:ImportSource|Runtime|Pragma|Frag)?\b|@__PURE__|#__PURE__|@__NO_SIDE_EFFECTS__|@flow\b|@vite\b|@rollup\b|@webpack\b|@license\b|@preserve\b|(?:webpack|vite|rollup|esbuild)[A-Z]|eslint\b|prettier\b|istanbul\b|c8\s|v8\s|@jest-|@jest-environment|sourceMappingURL|sourceURL|#region|#endregion|#\s*sourceMappingURL)/i;
const TRIPLE_SLASH_REF_RE = /^\s*<reference\b/;

export class LexerError extends Error {
  constructor(code, message) { super(message); this.name = 'LexerError'; this.code = code; }
}

// ---------------------------------------------------------------------------------------------------------
// JS/TS lexer used ONLY for token-stream equality. It is deliberately conservative: any construct it cannot
// tokenise with certainty (unicode outside literals, regex-vs-division ambiguity after `)` or `}`, unterminated
// literals, a lone backslash) raises LexerError, which the analyzer turns into UNKNOWN -> forces-full.
// ---------------------------------------------------------------------------------------------------------

const REGEX_PREV_PUNCT = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '=>', '...', '+', '-', '*', '%', '<', '>', '<=', '>=', '==', '===', '!=', '!==', '&&', '||', '??', '~', '^', '<<', '>>', '>>>', '**', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=', '&&=', '||=', '??=', '**=']);
const REGEX_PREV_KEYWORDS = new Set(['return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', 'new', 'do', 'else', 'yield', 'await']);
const DIVISION_PREV_PUNCT = new Set([']', '++', '--']);
const PUNCTUATORS = [
  '>>>=', '===', '!==', '**=', '<<=', '>>=', '&&=', '||=', '??=', '>>>', '...', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
  '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '%', '&', '|', '^', '!', '~', '?', ':', '=', '.', '@',
];
const SINGLE_PUNCT = new Set('{}()[];,<>+-*%&|^!~?:=.@'.split(''));

const isIdStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$';
const isIdPart = (c) => isIdStart(c) || (c >= '0' && c <= '9');
const isDigit = (c) => c >= '0' && c <= '9';

function collectDirective(raw, directives) {
  const body = raw.trim();
  if (DIRECTIVE_RE.test(body) || TRIPLE_SLASH_REF_RE.test(body)) directives.push(raw.trim());
}

/**
 * Tokenise TS/JS enough to prove that two sources differ only in comments and horizontal whitespace.
 * Returns { tokens: string[], directives: string[] }. Throws LexerError when a proof cannot be produced.
 */
export function tokenizeJs(code) {
  if (typeof code !== 'string') throw new LexerError('LEXER_INPUT', 'source is not a string');
  const tokens = [];
  const directives = [];
  const n = code.length;
  let i = 0;
  let newlineSeen = false;
  let prevSignificant = null; // { k, v }
  let tplStack = []; // brace depths for open template expressions

  const emit = (k, v) => {
    if (newlineSeen && tokens.length > 0) tokens.push('NL');
    newlineSeen = false;
    tokens.push(`${k}:${v}`);
    if (k !== 'P' || v !== '}') prevSignificant = { k, v };
    else prevSignificant = { k, v };
  };

  // Reads a template chunk. `opening` is true right after the opening backtick, false right after `}` closing an expression.
  // The raw chunk (including its delimiter backtick or trailing `${`) is significant text: whitespace inside a template
  // literal is preserved exactly, never collapsed.
  const readTemplateChunk = (opening) => {
    let raw = opening ? '`' : '';
    while (i < n) {
      const c = code[i];
      if (c === '\\') {
        if (i + 1 >= n) throw new LexerError('UNTERMINATED_TEMPLATE', 'escape at end of template literal');
        raw += c + code[i + 1];
        i += 2;
        continue;
      }
      if (c === '`') { raw += c; i++; return { kind: 'tail', raw }; }
      if (c === '$' && code[i + 1] === '{') { raw += '${'; i += 2; return { kind: 'expr', raw }; }
      raw += c;
      i++;
    }
    throw new LexerError('UNTERMINATED_TEMPLATE', 'template literal is not closed');
  };

  // Opening backtick at code[i].
  const startTemplate = () => {
    i++; // consume backtick
    const chunk = readTemplateChunk(true);
    emit('TPL', chunk.raw);
    if (chunk.kind === 'expr') tplStack.push(0);
  };

  if (code.startsWith('#!')) {
    let j = 0; while (j < n && code[j] !== '\n') j++;
    directives.push(code.slice(0, j).trim());
    i = j;
  }

  while (i < n) {
    const c = code[i];
    // whitespace
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { i++; continue; }
    if (c === '\n') { i++; newlineSeen = true; continue; }

    // comments
    if (c === '/' && code[i + 1] === '/') {
      let j = i + 2; while (j < n && code[j] !== '\n') j++;
      collectDirective(code.slice(i + 2, j), directives);
      i = j;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end < 0) throw new LexerError('UNTERMINATED_COMMENT', 'block comment is not closed');
      const body = code.slice(i + 2, end);
      if (body.includes('\n')) newlineSeen = true;
      collectDirective(body, directives);
      i = end + 2;
      continue;
    }

    // template literal start
    if (c === '`') { startTemplate(); continue; }

    // template expression closing brace
    if (c === '}' && tplStack.length > 0 && tplStack[tplStack.length - 1] === 0) {
      tplStack.pop();
      // The `}` belongs to the template syntax: it is reconstructed through the next TPL chunk. Emit nothing extra; scan chunk.
      i++;
      const chunk = readTemplateChunk(false);
      emit('TPL', chunk.raw);
      if (chunk.kind === 'expr') tplStack.push(0);
      continue;
    }

    // strings
    if (c === '\'' || c === '"') {
      const quote = c; let j = i + 1; let raw = quote;
      while (j < n) {
        const d = code[j];
        if (d === '\\') { if (j + 1 >= n) throw new LexerError('UNTERMINATED_STRING', 'escape at end of string'); raw += d + code[j + 1]; j += 2; continue; }
        if (d === '\n') throw new LexerError('UNTERMINATED_STRING', 'newline inside a string literal');
        raw += d; j++;
        if (d === quote) { emit('STR', raw); i = j; raw = null; break; }
      }
      if (raw !== null) throw new LexerError('UNTERMINATED_STRING', 'string literal is not closed');
      continue;
    }

    // identifiers / keywords / private names
    if (isIdStart(c) || (c === '#' && isIdStart(code[i + 1] ?? ''))) {
      let j = i + 1; while (j < n && isIdPart(code[j])) j++;
      emit('ID', code.slice(i, j));
      // keywords are emitted as ID tokens with their text; regex classification reads prevSignificant.v
      i = j;
      continue;
    }

    // numbers
    if (isDigit(c) || (c === '.' && isDigit(code[i + 1] ?? ''))) {
      let j = i; let seenDot = false;
      while (j < n) {
        const d = code[j];
        if (isDigit(d) || (d >= 'a' && d <= 'z') || (d >= 'A' && d <= 'Z') || d === '_' || d === '.') {
          if (d === '.') { if (seenDot) break; seenDot = true; }
          // exponent sign: 1e+5 / 1e-5
          if ((d === 'e' || d === 'E') && (code[j + 1] === '+' || code[j + 1] === '-')) { j += 2; continue; }
          j++; continue;
        }
        break;
      }
      emit('NUM', code.slice(i, j));
      i = j;
      continue;
    }

    // slash: comment handled above; decide regex vs division
    if (c === '/') {
      if (code[i + 1] === '=') {
        // `/=` is always an assignment operator, never a regex
        emit('P', '/=');
        i += 2;
        continue;
      }
      let regexOk;
      if (prevSignificant === null) regexOk = true;
      else if (prevSignificant.k === 'P') {
        if (REGEX_PREV_PUNCT.has(prevSignificant.v)) regexOk = true;
        else if (DIVISION_PREV_PUNCT.has(prevSignificant.v)) regexOk = false;
        else throw new LexerError('LEXER_AMBIGUOUS_SLASH', `cannot decide regex vs division after '${prevSignificant.v}'`);
      } else if (prevSignificant.k === 'ID') regexOk = REGEX_PREV_KEYWORDS.has(prevSignificant.v);
      else regexOk = false; // NUM, STR, TPL, REGEX
      if (!regexOk) { emit('P', '/'); i++; continue; }
      // regex literal
      let j = i + 1; let raw = '/'; let inClass = false;
      let closed = false;
      while (j < n) {
        const d = code[j];
        if (d === '\n') throw new LexerError('UNTERMINATED_REGEX', 'newline inside a regex literal');
        if (d === '\\') { if (j + 1 >= n) throw new LexerError('UNTERMINATED_REGEX', 'escape at end of regex'); raw += d + code[j + 1]; j += 2; continue; }
        raw += d;
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) { j++; closed = true; break; }
        j++;
      }
      if (!closed) throw new LexerError('UNTERMINATED_REGEX', 'regex literal is not closed');
      while (j < n && /[a-z]/i.test(code[j])) { raw += code[j]; j++; }
      emit('REGEX', raw);
      i = j;
      continue;
    }

    // `{` inside a template expression tracks nesting; also normal punctuation
    if (tplStack.length > 0 && c === '{') {
      tplStack[tplStack.length - 1]++;
      emit('P', '{'); i++; continue;
    }
    if (tplStack.length > 0 && c === '}') {
      tplStack[tplStack.length - 1]--;
      emit('P', '}'); i++; continue;
    }

    // punctuators (maximal munch)
    let matched = null;
    for (const p of PUNCTUATORS) {
      if (code.startsWith(p, i)) { matched = p; break; }
    }
    if (matched !== null) {
      // `?.` followed by a digit is a conditional expression `a?.5:`, not optional chaining. Do not guess.
      if (matched === '?.' && isDigit(code[i + 2] ?? '')) throw new LexerError('LEXER_AMBIGUOUS_TOKEN', '?. followed by a digit');
      emit('P', matched);
      i += matched.length;
      continue;
    }

    throw new LexerError('LEXER_UNSUPPORTED_CHAR', `unsupported character at offset ${i}`);
  }

  if (tplStack.length > 0) throw new LexerError('UNTERMINATED_TEMPLATE', 'template expression is not closed');
  return { tokens, directives };
}

// ---------------------------------------------------------------------------------------------------------
// Per-file certification
// ---------------------------------------------------------------------------------------------------------

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function unknown(code, reason) {
  return { runtimeImpact: 'unknown', kind: 'UNKNOWN', proof: null, fallback: code, reason };
}
function inert(kind, proof, reason, extra = {}) {
  return { runtimeImpact: 'none', kind, proof, fallback: null, reason, ...extra };
}

function safePath(p) {
  return typeof p === 'string' && p.length > 0 && p.length <= 1024 && !p.startsWith('/') && !p.includes('\\') && !p.includes('\0') && !/(^|\/)\.\.(\/|$)/.test(p) && !/[\u0000-\u001f\u007f]/.test(p);
}

// ---------------------------------------------------------------------------------------------------------
// Spec-content proof (C1 High: a leaf spec is never inert by path alone; C3 Medium: no readable content, no certificate)
// ---------------------------------------------------------------------------------------------------------

// jest APIs that only create/inspect per-test mock functions or timers inside the spec's own sandbox. Everything else
// (jest.mock/doMock/setMock/unmock/dontMock/requireActual/requireMock/createMockFromModule/genMockFromModule/spyOn/...)
// touches the module registry or a shared module object and is refused. `jest` used other than `jest.<safe>(...)` — for
// example aliasing `const j = jest` — is refused too, so the allowlist cannot be laundered through an alias.
const JEST_SAFE_MEMBERS = new Set([
  'fn', 'isMockFunction', 'mocked', 'clearAllMocks', 'resetAllMocks', 'restoreAllMocks', 'clearAllTimers', 'resetAllTimers',
  'useFakeTimers', 'useRealTimers', 'advanceTimersByTime', 'advanceTimersByTimeAsync', 'runAllTimers', 'runAllTimersAsync',
  'runOnlyPendingTimers', 'runOnlyPendingTimersAsync', 'setTimeout', 'retryTimes', 'getRealSystemTime', 'setSystemTime',
]);

// Identifiers whose mere presence means the spec can touch process/global state (env, argv, exitCode, global properties) or
// create dynamic code. Reads as well as writes are refused: an alias (`const p = process; p.env.X = ...`) would otherwise
// bypass a write-only pattern. Strings and comments never reach this scan (the lexer drops comments and emits strings as
// single STR tokens).
const GLOBAL_STATE_IDS = new Set(['process', 'globalThis', 'global']);
const DYNAMIC_CODE_IDS = new Set(['eval', 'Function']);

// Filesystem / snapshot / child-process effects: fixture and snapshot writes are shared state outside the spec's own project.
const SIDE_EFFECT_IDS = new Set([
  'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'writeSync', 'openSync', 'open',
  'copyFile', 'copyFileSync', 'cp', 'cpSync', 'rename', 'renameSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'unlink',
  'unlinkSync', 'truncate', 'truncateSync', 'mkdir', 'mkdirSync', 'mkdtemp', 'mkdtempSync', 'chmod', 'chmodSync',
  'symlink', 'symlinkSync', 'link', 'linkSync',
  'toMatchSnapshot', 'toMatchInlineSnapshot', 'toThrowErrorMatchingSnapshot', 'toThrowErrorMatchingInlineSnapshot', 'toMatchFileSnapshot',
  'spawn', 'spawnSync', 'execSync', 'execFile', 'execFileSync', 'fork',
]);

// A module path is a proven TEST HELPER only when it lives in one of the two integration test trees, in __tests__/__mocks__/
// __fixtures__, in a test-utils/test-helpers/test-support directory, or has a test-support file name. Production modules
// under apps/api/src or packages never match.
const TEST_HELPER_RE = /^(?:apps\/api\/test|apps\/api\/test-two-service)\/|(?:^|\/)(?:__tests__|__mocks__|__fixtures__)\/|(?:^|\/)test-(?:utils|helpers|support)\/|(?:\.|-)(?:helper|helpers|test-utils|fixture|fixtures|mock|mocks|stub|stubs|factory|builder)\.(?:[cm]?[jt]sx?)$/;

// Modules a leaf spec may not load at all, in before OR after: loading them makes aliasing of the listed forbidden effects
// possible (`import { writeFileSync as w } from 'node:fs'`, `import { env as e } from 'node:process'`). A spec that already
// imported one of these in its before-content is not a provable leaf either, so it is never certified inert.
const FORBIDDEN_MODULE_FALLBACKS = new Map([
  ['node:process', 'SPEC_ENV_OR_GLOBAL_STATE'], ['process', 'SPEC_ENV_OR_GLOBAL_STATE'],
  ['node:fs', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ['fs', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
  ['node:fs/promises', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ['fs/promises', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
  ['node:child_process', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'], ['child_process', 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE'],
  ['node:vm', 'SPEC_DYNAMIC_CODE'], ['vm', 'SPEC_DYNAMIC_CODE'],
  ['node:worker_threads', 'SPEC_CONTENT_UNPROVEN'], ['worker_threads', 'SPEC_CONTENT_UNPROVEN'],
  ['node:module', 'SPEC_CONTENT_UNPROVEN'], ['module', 'SPEC_CONTENT_UNPROVEN'],
]);

function significantTokens(tokenStrings) {
  const out = [];
  for (const t of tokenStrings) {
    if (t === 'NL') continue;
    const i = t.indexOf(':');
    out.push({ k: t.slice(0, i), v: t.slice(i + 1) });
  }
  return out;
}

/** Returns the offending jest expression, or null when every `jest` reference is an allowlisted sandbox-only call. */
function scanJestUsage(sig) {
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i];
    if (t.k !== 'ID' || t.v !== 'jest') continue;
    const prev = sig[i - 1];
    if (prev && prev.k === 'P' && (prev.v === '.' || prev.v === '?.')) continue; // a member property named jest
    const dot = sig[i + 1]; const member = sig[i + 2]; const after = sig[i + 3];
    if (dot && dot.k === 'P' && dot.v === '.' && member && member.k === 'ID' && JEST_SAFE_MEMBERS.has(member.v) && after && after.k === 'P' && (after.v === '(' || after.v === '<')) continue;
    const name = dot && dot.k === 'P' && dot.v === '.' && member && member.k === 'ID' ? `jest.${member.v}` : 'jest (aliased or destructured)';
    return { member: name };
  }
  return null;
}

function scanSideEffects(sig) {
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i];
    if (t.k !== 'ID') continue;
    if (SIDE_EFFECT_IDS.has(t.v)) return t.v;
    if (t.v === 'exec') {
      // bare `exec(...)` is child_process.exec; a RegExp `.exec(...)` call (member access) is not an effect.
      const prev = sig[i - 1]; const next = sig[i + 1];
      const isMember = prev && prev.k === 'P' && (prev.v === '.' || prev.v === '?.');
      if (!isMember && next && next.k === 'P' && next.v === '(') return 'exec';
    }
  }
  return null;
}

function unquoteString(raw) {
  let inner = raw.slice(1, -1);
  if (!inner.includes('\\')) return inner;
  inner = inner.replace(/\\(['"\\])/g, '$1');
  return inner;
}

/**
 * Extract every module a spec loads: static `import ... from 'x'`, bare `import 'x'`, dynamic `import('x')` and direct
 * `require('x')`. Anything it cannot resolve to a literal string is reported as unproven (-> forces-full), never guessed.
 */
function extractModuleLoads(sig) {
  const loads = [];
  const unproven = [];
  for (let s = 0; s < sig.length; s++) {
    const t = sig[s];
    if (t.k !== 'ID') continue;
    if (t.v === 'import') {
      const prev = sig[s - 1];
      if (prev && prev.k === 'P' && (prev.v === '.' || prev.v === '?.')) continue;
      const next = sig[s + 1];
      if (!next) { unproven.push('dangling import'); continue; }
      if (next.k === 'P' && next.v === '.') continue; // import.meta: not a module load
      if (next.k === 'P' && next.v === '(') {
        const a = sig[s + 2]; const b = sig[s + 3];
        if (a && a.k === 'STR' && b && b.k === 'P' && b.v === ')') { loads.push({ kind: 'import()', spec: unquoteString(a.v) }); s += 3; continue; }
        unproven.push('dynamic import with a non-literal specifier');
        continue;
      }
      let found = -1;
      for (let j = s + 1; j < sig.length && j < s + 200; j++) {
        const cur = sig[j];
        if (cur.k === 'P' && (cur.v === ';' || cur.v === '(' || cur.v === '=')) break;
        if (cur.k === 'STR') {
          const p = sig[j - 1];
          if (p && p.k === 'ID' && (p.v === 'from' || p.v === 'import')) { found = j; break; }
          continue;
        }
      }
      if (found < 0) { unproven.push('unparsed import declaration'); continue; }
      loads.push({ kind: 'import', spec: unquoteString(sig[found].v) });
      s = found;
      continue;
    }
    if (t.v === 'require') {
      const prev = sig[s - 1];
      const isMember = prev && prev.k === 'P' && (prev.v === '.' || prev.v === '?.');
      const next = sig[s + 1]; const a = sig[s + 2]; const b = sig[s + 3];
      if (!isMember && next && next.k === 'P' && next.v === '(' && a && a.k === 'STR' && b && b.k === 'P' && b.v === ')') {
        loads.push({ kind: 'require', spec: unquoteString(a.v) });
        s += 3;
        continue;
      }
      unproven.push('require usage that is not a direct literal require(...) call');
    }
  }
  return { loads, unproven };
}

/** True when a NEW relative specifier resolves inside the spec's own test tree or a test-helper location. */
function resolvesToTestHelper(specPath, spec) {
  if (!(spec.startsWith('./') || spec.startsWith('../'))) return false;
  const dir = specPath.includes('/') ? specPath.slice(0, specPath.lastIndexOf('/')) : '';
  const resolved = path.posix.normalize(path.posix.join(dir, spec));
  if (resolved === '..' || resolved.startsWith('../')) return false;
  return TEST_HELPER_RE.test(resolved);
}

/**
 * Content proof for a modified/added Jest spec (C1 + C3). Returns { ok:true, reason } or { ok:false, fallback, reason }.
 * The proof is one-directional: it refuses anything it cannot establish. It is a lexical content rule, not a sandbox:
 * it proves the absence of the listed cross-suite mechanisms, not the absence of every conceivable side effect.
 */
function proveLeafSpec(specPath, spec, status, before, after) {
  const readable = (v) => typeof v === 'string' && v.trim().length > 0;
  // C3: readable content is mandatory before any spec proof is attempted; a spec with no readable content is never inert.
  if (status === 'modified' && (!readable(before) || !readable(after))) {
    return { ok: false, fallback: 'CONTENT_MISSING', reason: 'Jest spec is modified but its before/after content is missing or empty: a spec with no readable content is never inert (C3)' };
  }
  if (status === 'added' && !readable(after)) {
    return { ok: false, fallback: 'CONTENT_MISSING', reason: 'Jest spec is added but its after content is missing or empty: a spec with no readable content is never inert (C3)' };
  }
  let beforeTok = null; let afterTok;
  try {
    if (status === 'modified') beforeTok = tokenizeJs(before);
    afterTok = tokenizeJs(after);
  } catch (e) {
    if (e instanceof LexerError) return { ok: false, fallback: 'LEXER_UNPROVEN', reason: `spec content cannot be tokenised (${e.code}: ${e.message})` };
    throw e;
  }
  const afterSig = significantTokens(afterTok.tokens);

  const jestUse = scanJestUsage(afterSig);
  if (jestUse) return { ok: false, fallback: 'SPEC_MODULE_MOCK', reason: `spec uses ${jestUse.member}: module mocks, shared module mutation and jest aliasing are not leaf-spec content` };
  for (const t of afterSig) if (t.k === 'ID' && GLOBAL_STATE_IDS.has(t.v)) return { ok: false, fallback: 'SPEC_ENV_OR_GLOBAL_STATE', reason: `spec references '${t.v}': process/global state (process.env or globalThis writes, reads or aliases) is never leaf-spec content` };
  for (const t of afterSig) if (t.k === 'ID' && DYNAMIC_CODE_IDS.has(t.v)) return { ok: false, fallback: 'SPEC_DYNAMIC_CODE', reason: `spec references '${t.v}': dynamic code can reach global state and is never leaf-spec content` };
  for (const t of afterSig) if (t.k === 'ID' && (t.v === 'export' || t.v === 'exports')) return { ok: false, fallback: 'SPEC_EXPORT_UNPROVEN', reason: `spec uses '${t.v}': an export can be consumed by another suite, so the spec is not provably leaf` };
  const sideEffect = scanSideEffects(afterSig);
  if (sideEffect) return { ok: false, fallback: 'SPEC_FIXTURE_OR_SNAPSHOT_WRITE', reason: `spec references '${sideEffect}': fixture/snapshot writes and child-process effects are not leaf-spec content` };

  const afterImports = extractModuleLoads(afterSig);
  if (afterImports.unproven.length) return { ok: false, fallback: 'SPEC_CONTENT_UNPROVEN', reason: `spec import usage cannot be proven: ${afterImports.unproven[0]}` };
  for (const l of afterImports.loads) {
    const fb = FORBIDDEN_MODULE_FALLBACKS.get(l.spec);
    if (fb) return { ok: false, fallback: fb, reason: `spec loads '${l.spec}' (${l.kind}): filesystem/process/child-process/vm/module loading is never leaf-spec content (aliasing of its effects cannot be ruled out)` };
  }
  let beforeImports = { loads: [], unproven: [] };
  if (beforeTok) {
    beforeImports = extractModuleLoads(significantTokens(beforeTok.tokens));
    if (beforeImports.unproven.length) return { ok: false, fallback: 'SPEC_CONTENT_UNPROVEN', reason: `before-content import usage cannot be proven: ${beforeImports.unproven[0]}` };
  }
  const baseline = new Set(beforeImports.loads.map((l) => l.spec));
  for (const l of afterImports.loads) {
    if (baseline.has(l.spec)) continue;
    if (resolvesToTestHelper(specPath, l.spec)) continue;
    return { ok: false, fallback: 'SPEC_NEW_PRODUCTION_IMPORT', reason: `spec introduces new ${l.kind} specifier '${l.spec}' which is not a proven test helper (own test project / test helpers only): importing a new production module or package is not inert` };
  }
  return { ok: true, reason: `Jest ${spec.project} spec content is leaf-spec proven (${SPEC_CONTENT_PROOF_VERSION}): no module mocks or disallowed jest usage, no process/global state, no exports, no fixture/snapshot/child-process effects, no new non-helper imports` };
}

/** Decide the inertness of ONE changed file. The policy is frozen in this module; a second argument is refused (C2). */
export function analyzeFile(file, ...rest) {
  if (rest.length > 0) return unknown('POLICY_OVERRIDE_REFUSED', 'caller policy overrides are refused: the policy is frozen inside the approved-base analyzer module (C2)');
  if (!file || typeof file !== 'object') return unknown('MALFORMED_FILE', 'file entry is not an object');
  const { path, previousPath } = file;
  const status = normalizeStatus(file.status);
  if (!safePath(path)) return unknown('UNSAFE_PATH', 'path is missing, absolute, contains traversal/control characters or is too long');
  if (previousPath !== undefined && previousPath !== null && !safePath(previousPath)) return unknown('UNSAFE_PATH', 'previous path is unsafe');
  if (!status) return unknown('UNKNOWN_STATUS', `unrecognised change status '${String(file.status)}'`);
  const renamed = status === 'renamed' || status === 'copied' || (typeof previousPath === 'string' && previousPath !== path);
  const beforeStd = typeof file.before === 'string';
  const afterStd = typeof file.after === 'string';

  // 1. DOC_PROSE_INERT: both sides of a rename must be prose in the proven-inert allowlist; content is never executed.
  const docNew = MARKETPLACE_DOC_RE.test(path);
  const docOld = !renamed || (typeof previousPath === 'string' && previousPath !== path && MARKETPLACE_DOC_RE.test(previousPath));
  if (docNew && docOld) {
    return inert('DOC_PROSE_INERT', 'docs-allowlist+rename-safe', 'markdown prose in the proven-inert docs allowlist; no runtime reader (existing selector still runs scanner suites)');
  }
  if (docNew && renamed && !docOld) {
    return unknown('RENAME_FROM_CODE', `renamed into the docs allowlist from a non-doc path (${previousPath}); rename disguise is never certified`);
  }

  // 2. Rename/copy is never certified for non-doc paths: the old path may be runtime code and the new name may change labels.
  if (renamed) return unknown('RENAME_UNPROVEN', 'renamed/copied non-doc file: old-path impact and suite labels cannot be proven unchanged');

  // 2b. Policy hazards are never certified, whatever their content proof would say.
  if (HAZARD_RE.test(path)) return unknown('HAZARD_PATH_POLICY', 'high-risk trigger path (Decision 12 section 6 / Phase B HIGH): FULL regardless of any content proof');

  // 3. TEST_ONLY_LEAF_SPEC: modified or added Jest spec WITH content proof; deletion is never inert (coverage protection),
  //    and missing/unreadable content is never inert (C3).
  const spec = SPEC_PROJECTS.find((s) => s.re.test(path));
  if (spec) {
    if (status === 'removed') return unknown('TEST_DELETION', `deletion of a test file (${spec.project} project) is a coverage change, not inert`);
    if (status !== 'modified' && status !== 'added') return unknown('UNKNOWN_STATUS', `unsupported status for a spec file`);
    const proof = proveLeafSpec(path, spec, status, file.before, file.after);
    if (!proof.ok) return unknown(proof.fallback, proof.reason);
    return inert('TEST_ONLY_LEAF_SPEC', `jest-project:${spec.project}+spec-content-safe`, proof.reason, { specContent: SPEC_CONTENT_PROOF_VERSION });
  }

  // 4. Only JS/TS and JSON have content proofs in v0; any other modified/added kind is unknown before content is looked at.
  const isJson = /\.json$/i.test(path);
  const isJsTs = JS_TS_EXT.test(path);
  if (!isJson && !isJsTs) {
    return unknown('KIND_UNPROVEN', 'file kind has no inertness proof in v0 (runtime source other than JS/TS, SQL, YAML, lockfile, markdown outside the prose allowlist, binary or unknown extension)');
  }
  // 4b. Deleting a non-prose file is a behaviour or coverage change, never inert.
  if (status === 'removed') return unknown('DELETION_UNPROVEN', 'deletion of a source/JSON file is a semantic change');

  // 5. Everything else needs the old and the new content.
  if (!beforeStd || !afterStd) {
    return unknown('CONTENT_MISSING', 'runtime/config file without both before and after content: nothing to prove (an added file has no before-content, so it is never certified)');
  }

  // 6. JSON: canonical semantic equality (formatting-only), only on the proven JSON.parse-only registry path set.
  if (isJson) {
    if (!JSON_PROOF_RE.test(path)) return unknown('KIND_UNPROVEN', 'JSON outside the proven JSON.parse-only registry set: no inertness proof in v0');
    let b, a;
    try { b = JSON.stringify(JSON.parse(file.before)); a = JSON.stringify(JSON.parse(file.after)); }
    catch { return unknown('JSON_UNPARSEABLE', 'JSON file could not be parsed; cannot certify'); }
    if (b === a && typeof b === 'string') return inert('JSON_SEMANTICALLY_EQUAL', 'json-canonical-equality', 'JSON.parse -> JSON.stringify identical before and after: formatting only');
    return unknown('TOKEN_STREAM_CHANGED', 'JSON value/key-order changed');
  }

  // 7. JS/TS: token-stream equality with directive-comment equality.
  if (isJsTs) {
    let tb, ta;
    try { tb = tokenizeJs(file.before); ta = tokenizeJs(file.after); }
    catch (e) {
      if (e instanceof LexerError) return unknown('LEXER_UNPROVEN', `lexer cannot prove equivalence (${e.code}: ${e.message})`);
      throw e;
    }
    if (tb.tokens.length !== ta.tokens.length || tb.tokens.some((t, idx) => t !== ta.tokens[idx])) {
      return unknown('TOKEN_STREAM_CHANGED', 'token stream differs: the edit can change behaviour and is never certified');
    }
    if (tb.directives.length !== ta.directives.length || tb.directives.some((d, idx) => d !== ta.directives[idx])) {
      return unknown('DIRECTIVE_COMMENT_CHANGED', 'directive comment (ts-ignore/ts-expect-error/ts-nocheck/reference/jsx/eslint/...) differs');
    }
    return inert('TOKEN_EQUIVALENT', 'token-stream-identical+directives-identical', 'comments/horizontal whitespace only: token stream and directive comments identical before and after');
  }

  return unknown('KIND_UNPROVEN', 'file kind has no inertness proof in v0 (runtime source, SQL, YAML, lockfile, binary or unknown extension)');
}

export function normalizeStatus(status) {
  if (typeof status !== 'string') return null;
  const s = status.trim().toLowerCase();
  if (['modified', 'changed', 'm'].includes(s)) return 'modified';
  if (['added', 'added?', 'a'].includes(s)) return 'added';
  if (['removed', 'deleted', 'd'].includes(s)) return 'removed';
  if (['renamed', 'r'].includes(s)) return 'renamed';
  if (['copied', 'c'].includes(s)) return 'copied';
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// Change-set verdict (pure, deterministic, never throws)
// ---------------------------------------------------------------------------------------------------------

/**
 * analyzeChangeSet({ repo, files })
 *   files: [{ path, previousPath?, status, before?, after? }]  (content optional; omitted content can never be certified)
 * Returns an evidence object; unknown input yields verdict 'forces-full' and a machine fallback code.
 * A caller-supplied `policy` property is REFUSED (forces-full / POLICY_OVERRIDE_REFUSED, C2): policy is never read from the
 * change set, the caller or PR content, only from the approved-base analyzer module.
 */
export function analyzeChangeSet(input) {
  try {
    if (!input || typeof input !== 'object' || !Array.isArray(input.files)) {
      return { schema: SCHEMA, repo: null, fileCount: 0, inputDigest: sha256('invalid'), verdict: 'forces-full', class: 'unknown', narrowAllowed: false, fallback: 'EMPTY_OR_INVALID_CHANGE_SET', results: [], reasons: ['change set is not an object with a files array'] };
    }
    if (Object.prototype.hasOwnProperty.call(input, 'policy') || Object.prototype.hasOwnProperty.call(input, 'policyOverrides')) {
      return { schema: SCHEMA, repo: typeof input.repo === 'string' ? input.repo : null, fileCount: Array.isArray(input.files) ? input.files.length : 0, inputDigest: sha256('policy-override-refused'), verdict: 'forces-full', class: 'unknown', narrowAllowed: false, fallback: 'POLICY_OVERRIDE_REFUSED', results: [], reasons: ['caller-supplied policy override refused: the policy (hazardRe, specProjects, jsonProofRe, doc rules) is frozen inside the approved-base analyzer module (C2)'] };
    }
    const repo = typeof input.repo === 'string' ? input.repo : null;
    const files = input.files;
    if (files.length === 0) {
      return { schema: SCHEMA, repo, fileCount: 0, inputDigest: sha256('empty'), verdict: 'forces-full', class: 'unknown', narrowAllowed: false, fallback: 'EMPTY_CHANGE_SET', results: [], reasons: ['empty change set: nothing is proven, full integration testing applies'] };
    }
    // Duplicate paths (same path twice) are ambiguous: refuse to certify.
    const seen = new Set();
    for (const f of files) {
      const key = f && typeof f === 'object' ? `k:${f.previousPath ?? ''}>${f.path ?? ''}` : `bad:${seen.size}`;
      if (seen.has(key)) {
        return { schema: SCHEMA, repo, fileCount: files.length, inputDigest: sha256('duplicate'), verdict: 'forces-full', class: 'unknown', narrowAllowed: false, fallback: 'DUPLICATE_PATH', results: [], reasons: [`duplicate path entry: ${String(f?.path)}`] };
      }
      seen.add(key);
    }
    const lines = files.map((f) => {
      const p = f && typeof f === 'object' ? f : {};
      const before = typeof p.before === 'string' ? sha256(p.before) : '-';
      const after = typeof p.after === 'string' ? sha256(p.after) : '-';
      return `${typeof p.status === 'string' ? p.status.toLowerCase() : String(p.status)}:${typeof p.previousPath === 'string' ? p.previousPath : ''}:${typeof p.path === 'string' ? p.path : ''}:${before}:${after}`;
    }).sort();
    const inputDigest = sha256(lines.join('\n'));
    const results = files.map((f) => {
      try {
        const r = analyzeFile(f);
        return { path: f && typeof f === 'object' ? (f.path ?? null) : null, previousPath: f && typeof f === 'object' ? (f.previousPath ?? null) : null, status: f && typeof f === 'object' ? (f.status ?? null) : null, ...r };
      } catch (e) {
        return { path: f && typeof f === 'object' ? (f.path ?? null) : null, previousPath: null, status: null, ...unknown('ANALYZER_ERROR', `analyzer exception: ${e?.message ?? e}`) };
      }
    });
    const bad = results.filter((r) => r.runtimeImpact !== 'none');
    const reasons = [];
    if (bad.length === 0) {
      for (const r of results) reasons.push(`${r.path}: ${r.kind} (${r.proof})`);
      return { schema: SCHEMA, repo, fileCount: files.length, inputDigest, verdict: 'inert', class: 'none', narrowAllowed: true, fallback: null, results, reasons };
    }
    const fallback = bad[0].fallback ?? 'UNKNOWN';
    for (const r of results) reasons.push(`${r.path}: ${r.runtimeImpact === 'none' ? `${r.kind} (${r.proof})` : `NOT CERTIFIED [${r.fallback}] ${r.reason}`}`);
    return {
      schema: SCHEMA, repo, fileCount: files.length, inputDigest,
      verdict: 'forces-full', class: 'unknown', narrowAllowed: false,
      fallback,
      fallbacks: [...new Set(bad.map((r) => r.fallback))],
      results, reasons,
      rule: 'at least one changed file is not proven inert: run FULL integration testing (unknown is never treated as safe)',
    };
  } catch (e) {
    return { schema: SCHEMA, repo: null, fileCount: 0, inputDigest: sha256('error'), verdict: 'forces-full', class: 'unknown', narrowAllowed: false, fallback: 'ANALYZER_ERROR', results: [], reasons: [`analyzer exception: ${e?.message ?? e}`] };
  }
}
