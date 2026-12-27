#!/usr/bin/env node
// V22.3 WS-D (W882 condition C2, High): TRUSTED POLICY BOUNDARY for the semantic change analyzer.
//
// Threat: the analyzer would live in the repository and run in a PR's job. If the job imported the analyzer (or accepted its
// policy) from the PR checkout, the PR itself could ship a permissive analyzer/policy that certifies its own change set as
// inert. W882 probe: `policy.jsonProofRe = /.*/` made any JSON registry edit inert.
//
// Boundary implemented here
//   1. The analyzer source is read from the APPROVED BASE COMMIT's git object, never from the working tree / PR checkout:
//        git show <baseCommit>:.github/ci/semantic-change-analyzer.mjs
//      The base commit is resolved to a full 40-hex SHA and recorded. A branch ref may be named, but it is resolved and
//      pinned to the commit it points at; `origin/main` is the default. A PR cannot change what origin/main points at on
//      the runner; the caller (CI) should pass the trusted event base SHA explicitly.
//   2. The loaded blob's SHA-256 is computed and (optionally) compared with an approved digest; the digest is returned so
//      the semantic artifact can record exactly which analyzer produced the verdict.
//   3. The policy travels INSIDE that blob (`POLICY`, frozen) and is never read from the change set, the caller, an
//      environment variable or PR content. The analyzer itself refuses `input.policy` (POLICY_OVERRIDE_REFUSED).
//   4. Loading this module's own code from the PR checkout is harmless only because it never reads the analyzer from the
//      working tree; the returned `analyzerDigest` / `policyDigest` / `baseCommit` are what a consumer must record and check.
//
// Fail closed: any failure (not a git repository, unknown base, missing blob, digest mismatch, bad exports) throws; a caller
// that catches must return forces-full, never inert. Marketplace copy (V22.3 WS-D Phase 2): the only change from Clinic PR 780
// is TRUSTED_ANALYZER_PATH, rebound to the Marketplace base path below; the Phase 2 adapter `.github/ci/semantic-shadow.mjs`
// calls this loader report-only from the `changes` job. Loading, hashing, digest-pin and trust-record logic are unchanged.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TRUSTED_ANALYZER_PATH = '.github/ci/semantic-change-analyzer.mjs';
export const DEFAULT_BASE_REF = 'origin/main';
export const TRUSTED_BOUNDARY_SCHEMA = 'kiorly.semantic-change-trusted/v1';

const FULL_SHA_RE = /^[0-9a-f]{40}$/;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function git(repoRoot, args, opts = {}) {
  return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

/** Resolve a ref (default origin/main) or a full SHA to the full 40-hex commit SHA it names. Throws when unknown. */
export function resolveBaseCommit(repoRoot, baseRef = DEFAULT_BASE_REF) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) throw new Error('repoRoot is required');
  if (typeof baseRef !== 'string' || baseRef.length === 0 || /[\s\0]/.test(baseRef)) throw new Error('baseRef must be a non-empty ref or 40-hex commit SHA');
  const root = resolve(repoRoot);
  const out = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${baseRef}^{commit}`]).trim();
  if (!FULL_SHA_RE.test(out)) throw new Error(`baseRef ${JSON.stringify(baseRef)} did not resolve to a full commit SHA`);
  if (FULL_SHA_RE.test(baseRef) && out !== baseRef) throw new Error(`baseRef ${baseRef} resolved to a different commit ${out}`);
  return out;
}

/** Read the analyzer blob from the base commit's git object. Never reads the working tree. */
export function readBaseAnalyzerSource(repoRoot, baseCommit) {
  if (!FULL_SHA_RE.test(String(baseCommit))) throw new Error('baseCommit must be a full 40-hex commit SHA');
  const root = resolve(repoRoot);
  let source;
  try {
    source = git(root, ['show', `${baseCommit}:${TRUSTED_ANALYZER_PATH}`]);
  } catch (e) {
    throw new Error(`cannot read ${TRUSTED_ANALYZER_PATH} from base commit ${baseCommit} (is the commit fetched? does the base contain the analyzer?): ${String(e.stderr ?? e.message).trim().split('\n')[0]}`);
  }
  if (typeof source !== 'string' || source.length === 0) throw new Error(`base commit ${baseCommit}:${TRUSTED_ANALYZER_PATH} is empty`);
  return { source, digest: sha256(source), baseCommit };
}

/**
 * Load the analyzer + policy from the approved base commit.
 * @param {{ repoRoot: string, baseRef?: string, expectedDigest?: string }} opts
 * @returns {Promise<{ analyzer: object, analyzerDigest: string, policyDigest: string, baseCommit: string, analyzerPath: string, schema: string, policy: object }>}
 */
export async function loadTrustedAnalyzer(opts = {}) {
  const { repoRoot, baseRef = DEFAULT_BASE_REF, expectedDigest } = opts;
  const baseCommit = resolveBaseCommit(repoRoot, baseRef);
  const { source, digest } = readBaseAnalyzerSource(repoRoot, baseCommit);
  if (expectedDigest !== undefined && expectedDigest !== digest) {
    throw new Error(`semantic analyzer digest mismatch at base ${baseCommit}: expected ${expectedDigest}, got ${digest}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'kiorly-semantic-base-'));
  const file = join(dir, 'semantic-change-analyzer.mjs');
  try {
    writeFileSync(file, source, { mode: 0o600 });
    // Import the blob we just hashed (content-addressed cache-buster), not any workspace path.
    const mod = await import(`${pathToFileURL(file).href}?sha256=${digest}`);
    for (const name of ['analyzeChangeSet', 'analyzeFile', 'POLICY', 'policyDigest', 'SCHEMA']) {
      if (mod[name] === undefined) throw new Error(`base analyzer at ${baseCommit} does not export ${name}`);
    }
    if (!Object.isFrozen(mod.POLICY)) throw new Error('base analyzer POLICY is not frozen: refusing the trusted load');
    const policyDigest = mod.policyDigest();
    return {
      schema: TRUSTED_BOUNDARY_SCHEMA,
      analyzer: mod,
      analyzerDigest: digest,
      policyDigest,
      baseCommit,
      analyzerPath: TRUSTED_ANALYZER_PATH,
      policy: mod.POLICY,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Record of the trusted load for the semantic artifact (Phase 2 wires this into the shadow artifact).
 * `jsonProofRe`, `hazardRe` and `specProjects` sources are taken from the loaded (base) module only.
 */
export function trustRecord(loaded) {
  return {
    schema: TRUSTED_BOUNDARY_SCHEMA,
    baseCommit: loaded.baseCommit,
    analyzerPath: loaded.analyzerPath,
    analyzerDigest: loaded.analyzerDigest,
    policyDigest: loaded.policyDigest,
    policyVersion: loaded.policy.version,
    policySources: {
      hazardRe: loaded.policy.hazardRe.source,
      jsonProofRe: loaded.policy.jsonProofRe.source,
      specProjects: loaded.policy.specProjects.map((s) => ({ project: s.project, re: s.re.source })),
      docRe: loaded.policy.docRe.source,
    },
  };
}
