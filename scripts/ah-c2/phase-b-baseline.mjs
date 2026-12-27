#!/usr/bin/env node
// AH-C2 Phase B PR 3 (wave 17 item 1): read-only baseline harness for criteria 9 and 10, Marketplace side.
//
// Criterion 9 (payment ledger integrity): money sums grouped by currency, tenant bucket and status; double-entry difference;
// duplicate idempotency keys. Criterion 10 (identity and consent integrity): ordered digest per identity and consent table
// partition (tenant partition `t:<tenantId>` for tenant-partitioned models, `b:00`..`b:15` subject-hash buckets for the rest),
// effective consent per bucket, and the replica / orphan / duplicate-primary-key checks.
//
// REUSE, NEVER COPY: this driver contains no ledger or identity aggregation logic. It spawns the two Clinic tools that already
// implement criteria 9 and 10 from a `--clinic-dir` checkout, with every executed/imported Clinic file pinned by SHA-256 in
// `phase-b-baseline.tools.lock.json` and re-hashed before each run:
//   scripts/separation/payment-ledger-baseline.mjs        snapshot + compare  (Clinic PR 758)
//   scripts/separation/identity-consent-db-snapshot.mjs   snapshot            (Clinic PR 762)
//   scripts/separation/identity-consent-reconcile.mjs     compare             (Clinic PR 762)
// The Clinic tools stay the single implementation; this file only orchestrates them, records provenance, refuses a drifted
// checkout, refuses non-scratch URLs and non-local output targets, enforces file mode 0600, and reports the numeric thresholds.
//
// RUN ONLY ON A LOCAL SCRATCH OR RESTORED COPY, NEVER ON A SHARED DATABASE. The database URL is read by the Clinic tool from the
// environment variable NAMED by --url-env; there is no --url option, the value is never put in argv, logged or written. The URL
// must be postgres(ql):// on localhost, 127.0.0.1 or ::1 with no query string or fragment; the Clinic tools enforce the same rule
// again, and every Clinic read runs in one READ ONLY REPEATABLE READ transaction. Nothing here marks criterion 9 or 10 MET: a
// baseline is an input to the B4 before/after window and to independent verification; the tool only ever reports EQUAL or
// DIFFERENCES for the two snapshots it is given.
//
// Output carries counts, sums and digests only (the Clinic tools never emit a row value, subject id or amount of a single row; the only
// non-digest identifier is the Clinic identity snapshot's own partition label t:<tenantId>, taken verbatim from the Clinic tool):
//   <out-dir>/ledger-<label>.json    the Clinic payment-ledger-baseline snapshot, byte for byte as written by the Clinic tool
//   <out-dir>/identity-<label>.json  the Clinic identity-consent-db-snapshot, byte for byte as written by the Clinic tool
//   <out-dir>/baseline-<label>.json  this driver's manifest: clinic pin + observed digests, file sha256, exit codes, criterion
//                                    summary and thresholds, and the embedded Clinic reports; own `digest` over its canonical body
// Existing files are never overwritten without --force. All three files are written mode 0600. Both Clinic snapshots and the
// manifest are produced inside a fresh private 0700 temp dir inside --out-dir and only then moved to their final names; a failed
// run (even with --force) leaves an existing good baseline byte for byte intact and drops the temp dir in `finally`, so no partial
// evidence remains. `compare` requires the numeric thresholds on BOTH snapshots (before and after), not only the after one.
//
// An EMPTY or wrong-database copy never passes: `ledgerHasRows` (sum of money-table row counts > 0), `idempotencyEvaluated`
// (Refund and LedgerTx, the two tables the Clinic ledger tool evaluates idempotency keys on, both present with numeric
// duplicate_keys / rows_minus_distinct) and `identityHasRows` (sum of identity table counts > 0) are part of thresholdsPass;
// there is no --allow-empty switch. `compare` also requires each manifest's embedded Clinic report to equal the sha256-verified
// evidence file, recomputes summary.criterion9 / summary.criterion10 from those reports, and refuses a manifest whose stored
// summary or Clinic pin (ref plus the six tool digests) differs from the current lock. `--out` may not overwrite a manifest or
// evidence file passed to compare.
//
// Usage:
//   node scripts/ah-c2/phase-b-baseline.mjs verify-tools --clinic-dir DIR
//   node scripts/ah-c2/phase-b-baseline.mjs snapshot --clinic-dir DIR --url-env NAME --label before|after --out-dir DIR [--force]
//   node scripts/ah-c2/phase-b-baseline.mjs compare  --clinic-dir DIR BEFORE_MANIFEST AFTER_MANIFEST [--out FILE]
// Exit codes: 0 OK / EQUAL, 1 mismatch, threshold failure or compare differences, 2 bad usage, refused URL, pin drift or
// unreadable/invalid input. In `snapshot`, exit 1 means the baseline WAS written byte for byte but a Clinic check or a numeric
// threshold failed (for example the identity tool exited 1 after writing its snapshot); inspect `summary.*.thresholds`.
//
// Self-tests (offline, no database): node --test scripts/ah-c2/phase-b-baseline.test.mjs
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TOOL_VERSION = '1.0.2-ahc2-phaseb-pr3';
const HERE = dirname(fileURLToPath(import.meta.url));
export const LOCK_PATH = join(HERE, 'phase-b-baseline.tools.lock.json');
export const LEDGER_TOOL = 'scripts/separation/payment-ledger-baseline.mjs';
export const IDENTITY_SNAPSHOT_TOOL = 'scripts/separation/identity-consent-db-snapshot.mjs';
export const IDENTITY_COMPARE_TOOL = 'scripts/separation/identity-consent-reconcile.mjs';
export const EXIT = Object.freeze({ OK: 0, FAIL: 1, USAGE: 2 });
/** The two tables the Clinic payment-ledger-baseline tool (PR 758 MONEY_TABLES) defines an idempotency column on: Refund.idempotencyKey, LedgerTx.idempotencyKey. */
export const IDEMPOTENCY_TABLES = Object.freeze(['Refund', 'LedgerTx']);

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_FILE = /^[A-Za-z0-9._-]+$/;
const LOCAL_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);
const MAX_CHILD_OUTPUT = 64 * 1024 * 1024;
const NON_CLAIMS = Object.freeze([
  'A baseline never marks AH-C2 criterion 9 or 10 MET; the after-run at B4 and independent verification are separate steps.',
  'Run only on a local scratch or restored copy, never on a shared database. The URL lives in the environment variable named by --url-env and is never printed.',
  'The Clinic tools are reused from --clinic-dir, pinned by SHA-256; no Clinic tool code is copied into Marketplace.',
]);

export const sha256hex = (text) => createHash('sha256').update(text).digest('hex');

/** Canonical JSON: sorted keys, no whitespace, so a digest never depends on key order. */
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

const redact = (s) => String(s ?? '').replace(/postgres(ql)?:\/\/\S+/gi, '<url>');
const tail = (s) => {
  const t = redact(String(s ?? '').trim().split('\n').slice(-3).join(' | '));
  return t ? `: ${t.slice(0, 400)}` : '';
};

// ------------------------------------------------------------------ scratch-only URL precondition (the Clinic tools enforce it again)
/** Local scratch only: postgres(ql) scheme, local host, NO query string or fragment at all. Errors never echo the URL. */
export function assertScratchUrl(url) {
  if (typeof url !== 'string' || url.length === 0) throw new Error('refused: no database URL value in the named environment variable');
  if (url.includes('?') || url.includes('#')) throw new Error('refused: the database URL must have no query parameters');
  let u;
  try { u = new URL(url); } catch { throw new Error('database URL is not parseable'); }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new Error('refused: scheme must be postgres or postgresql');
  if (u.search || u.hash) throw new Error('refused: the database URL must have no query parameters');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!LOCAL_HOSTS.includes(host)) throw new Error('refused: runs only against a local scratch database (localhost, 127.0.0.1, ::1)');
  return { host, port: u.port || '5432', database: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres' };
}

// ------------------------------------------------------------------ pinned Clinic tools
export function loadLock(lockPath = LOCK_PATH) {
  let lock;
  try { lock = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { throw new Error('the pinned tool lock is unreadable'); }
  const errors = validateLock(lock);
  if (errors.length) throw new Error(`the pinned tool lock is invalid: ${errors.join('; ')}`);
  return lock;
}

/** Structural checks of the lock itself. Returns error strings; empty means valid. */
export function validateLock(lock) {
  const errors = [];
  if (!lock || typeof lock !== 'object' || Array.isArray(lock)) return ['lock is not an object'];
  if (lock.schema !== 1) errors.push('lock.schema must be 1');
  if (lock.clinicRepo !== 'mshall/kiorly-clinic') errors.push('lock.clinicRepo must be mshall/kiorly-clinic');
  if (!HEX40.test(lock.clinicRef ?? '')) errors.push('lock.clinicRef must be a 40-hex commit');
  if (!Array.isArray(lock.tools) || lock.tools.length === 0) { errors.push('lock.tools must be a non-empty array'); return errors; }
  const seen = new Set();
  for (const t of lock.tools) {
    const p = t?.path;
    if (typeof p !== 'string' || p.includes('..') || p.startsWith('/') || !p.startsWith('scripts/separation/')) errors.push(`lock tool path is invalid: ${String(p)}`);
    if (!HEX64.test(t?.sha256 ?? '')) errors.push(`lock tool sha256 is not 64 hex: ${String(p)}`);
    if (seen.has(p)) errors.push(`lock tool listed twice: ${p}`);
    seen.add(p);
  }
  for (const required of [LEDGER_TOOL, IDENTITY_SNAPSHOT_TOOL, IDENTITY_COMPARE_TOOL]) if (!seen.has(required)) errors.push(`lock does not pin ${required}`);
  return errors;
}

function gitHead(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  const h = String(r.stdout ?? '').trim();
  return HEX40.test(h) ? h : null;
}

/** Re-hash every pinned Clinic file in `clinicDir`. A missing file, a missing directory or one changed byte makes ok false. */
export function verifyClinicTools(clinicDir, lock) {
  const errors = validateLock(lock);
  if (errors.length) throw new Error(`the pinned tool lock is invalid: ${errors.join('; ')}`);
  const root = resolve(String(clinicDir ?? ''));
  const tools = lock.tools.map((t) => {
    const file = join(root, t.path);
    let actual = null;
    try { if (statSync(file).isFile()) actual = sha256hex(readFileSync(file)); } catch { actual = null; }
    return { path: t.path, expected: t.sha256, actual, ok: actual === t.sha256 };
  });
  return {
    ok: tools.every((t) => t.ok),
    clinicDir: root,
    clinicRepo: lock.clinicRepo,
    clinicRef: lock.clinicRef,
    clinicHead: gitHead(root),
    tools,
  };
}

function spawnClinicTool(root, rel, args, env) {
  const r = spawnSync(process.execPath, [join(root, rel), ...args], { encoding: 'utf8', env, cwd: root, maxBuffer: MAX_CHILD_OUTPUT });
  return { status: r.error ? -1 : (r.status ?? -1), stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

// ------------------------------------------------------------------ report shape checks and criterion summaries
function looksLikeLedgerReport(r) {
  return !!r && typeof r === 'object' && !Array.isArray(r)
    && r.tool === 'payment-ledger-baseline' && HEX64.test(r.digest ?? '')
    && !!r.tables && typeof r.tables === 'object' && !Array.isArray(r.tables)
    && !!r.double_entry && typeof r.double_entry === 'object' && !Array.isArray(r.double_entry);
}

function looksLikeIdentityReport(r) {
  return !!r && typeof r === 'object' && !Array.isArray(r)
    && r.harness?.name === 'identity-consent-reconcile'
    && !!r.tables && typeof r.tables === 'object' && !Array.isArray(r.tables)
    && !!r.checks && typeof r.checks === 'object' && !Array.isArray(r.checks);
}

/**
 * Criterion 9 numeric summary of one Clinic payment-ledger-baseline report. Reads only fields the Clinic tool emits:
 * `tables[name].groups` stay verbatim in the embedded report (money sums by currency/tenant/status) and `tables[name].idempotency`
 * and `double_entry` are lifted here for the thresholds.
 */
export function summarizeLedger(report) {
  const tables = report?.tables && typeof report.tables === 'object' ? report.tables : {};
  const present = []; const absent = []; const byTable = {};
  let duplicateKeys = 0; let nullKeys = 0; let rowsMinusDistinct = 0; let rows = 0;
  for (const [name, t] of Object.entries(tables)) {
    if (!t || t.present === false) { absent.push(name); continue; }
    present.push(name);
    rows += typeof t.count === 'number' && Number.isFinite(t.count) ? t.count : 0;
    if (t.idempotency && typeof t.idempotency === 'object') {
      const idem = {
        column: t.idempotency.column ?? null,
        nullKeys: t.idempotency.null_keys ?? null,
        duplicateKeys: t.idempotency.duplicate_keys ?? null,
        rowsMinusDistinct: t.idempotency.rows_minus_distinct ?? null,
      };
      byTable[name] = idem;
      duplicateKeys += idem.duplicateKeys ?? 0;
      nullKeys += idem.nullKeys ?? 0;
      rowsMinusDistinct += idem.rowsMinusDistinct ?? 0;
    }
  }
  const de = report?.double_entry && typeof report.double_entry === 'object' ? report.double_entry : { available: false };
  const balanced = de.available === true && de.unbalanced_groups === 0 && Object.keys(de.net_difference_by_currency ?? {}).length === 0;
  const noUnmatched = de.available === true && de.transactions_without_entries === 0 && de.entries_without_transaction === 0;
  // An empty or wrong-database copy must never look clean: rows must exist and the idempotency columns must actually be evaluated.
  const ledgerHasRows = rows > 0;
  const idempotencyEvaluated = IDEMPOTENCY_TABLES.every((name) => {
    const idem = byTable[name];
    return !!idem && typeof idem.column === 'string' && idem.column.length > 0
      && Number.isInteger(idem.duplicateKeys) && idem.duplicateKeys >= 0
      && Number.isInteger(idem.rowsMinusDistinct) && idem.rowsMinusDistinct >= 0;
  });
  const thresholds = {
    allMoneyTablesPresent: absent.length === 0 && present.length > 0,
    ledgerHasRows,
    idempotencyEvaluated,
    duplicateIdempotencyKeysZero: duplicateKeys === 0 && rowsMinusDistinct === 0,
    doubleEntryBalanced: balanced,
    noUnmatchedPostings: noUnmatched,
  };
  return {
    ledgerDigest: report?.digest ?? null,
    rows,
    moneyTablesPresent: present.sort(),
    moneyTablesAbsent: absent.sort(),
    ledgerHasRows,
    idempotencyEvaluated,
    duplicateIdempotencyKeys: duplicateKeys,
    nullIdempotencyKeys: nullKeys,
    rowsMinusDistinct,
    idempotencyKeys: { duplicateKeys, nullKeys, rowsMinusDistinct, byTable },
    doubleEntry: de,
    doubleEntryBalanced: balanced,
    thresholds,
    thresholdsPass: Object.values(thresholds).every(Boolean),
  };
}

/**
 * Criterion 10 summary of one Clinic identity-consent-db-snapshot report: the ordered per-(table, partition) hashes are lifted
 * verbatim from `tables[*].{count,digest,duplicatePk,partitions}` and `effectiveConsent.partitions`. Complete check logic stays in
 * the Clinic tool (its exit code is recorded as clinicChecksClean); here only the numeric thresholds are exposed.
 */
export function summarizeIdentity(report, exitCode) {
  const tables = report?.tables && typeof report.tables === 'object' ? report.tables : {};
  const orderedHashes = {};
  let duplicatePk = 0; let rows = 0;
  for (const [name, s] of Object.entries(tables)) {
    const dup = s?.duplicatePk ?? 0;
    duplicatePk += dup;
    rows += typeof s?.count === 'number' && Number.isFinite(s.count) ? s.count : 0;
    orderedHashes[name] = { count: s?.count ?? 0, digest: s?.digest ?? null, duplicatePk: dup, partitions: s?.partitions ?? {} };
  }
  const effectiveConsent = report?.effectiveConsent ?? null;
  const p1 = report?.checks?.p1 ?? null;
  const clinicChecksClean = exitCode === 0;
  // An empty or wrong-database copy must never look clean: identity and consent rows must exist.
  const identityHasRows = rows > 0;
  const thresholds = {
    modelsComplete: !!p1 && Array.isArray(p1.missing) && Array.isArray(p1.extra) && p1.missing.length === 0 && p1.extra.length === 0,
    identityHasRows,
    noDuplicatePrimaryKeys: duplicatePk === 0,
    clinicChecksClean,
  };
  return {
    identityDigest: sha256hex(canonical({ tables, effectiveConsent })),
    tableCount: Object.keys(tables).length,
    rows,
    identityHasRows,
    duplicatePk,
    orderedHashes,
    effectiveConsent,
    checks: report?.checks ?? null,
    clinicHarness: report?.harness ?? null,
    clinicChecksClean,
    thresholds,
    thresholdsPass: Object.values(thresholds).every(Boolean),
  };
}

// ------------------------------------------------------------------ snapshot
/**
 * Run both pinned Clinic tools on the local scratch database named by `urlEnv`, write their two evidence files unchanged, then
 * write the combined baseline manifest. Returns { code, text?, manifest?, error? }.
 * Atomic publish: the tools and the manifest are built inside a fresh private 0700 temp dir inside outDir; the three files are
 * moved to their final names only after both tools succeeded and the manifest validated. On any failure (code 2) no partial
 * evidence is left in outDir and an existing good baseline is untouched, even with --force (nothing is pre-deleted).
 */
export function snapshot({ clinicDir, urlEnv, label, outDir, force = false, env = process.env, lock = loadLock() } = {}) {
  const bad = (error) => ({ code: EXIT.USAGE, error });
  if (!clinicDir) return bad('missing --clinic-dir (a Clinic checkout holding the pinned scripts/separation tools)');
  if (!urlEnv || !ENV_NAME.test(urlEnv)) return bad('missing or invalid --url-env NAME (the NAME of an environment variable, never the URL itself)');
  if (!label || !LABEL.test(label)) return bad('missing or invalid --label (1 to 32 chars: letters, digits, dot, underscore, hyphen)');
  if (!outDir) return bad('missing --out-dir');
  let ver;
  try { ver = verifyClinicTools(clinicDir, lock); } catch (e) { return bad(e.message); }
  if (!ver.ok) {
    const drifted = ver.tools.filter((t) => !t.ok).map((t) => t.path);
    return bad(`refused: Clinic tool files do not match the pinned SHA-256: ${drifted.join(', ')}`);
  }
  if (!env[urlEnv]) return bad(`missing environment variable ${urlEnv}: pass only the NAME of an environment variable holding a local scratch URL`);
  try { assertScratchUrl(env[urlEnv]); } catch (e) { return bad(e.message); }

  const root = ver.clinicDir;
  const out = resolve(outDir);
  const finalLedger = join(out, `ledger-${label}.json`);
  const finalIdentity = join(out, `identity-${label}.json`);
  const finalManifest = join(out, `baseline-${label}.json`);
  const targets = [finalLedger, finalIdentity, finalManifest];
  if (!force) for (const f of targets) if (existsSync(f)) return bad(`refusing to overwrite existing baseline file ${basename(f)}; pass --force to replace it`);
  try { mkdirSync(out, { recursive: true, mode: 0o700 }); } catch { return bad('could not prepare --out-dir'); }

  // Nothing below touches an existing baseline: both Clinic snapshots and the manifest are built inside a fresh private temp dir
  // inside outDir and moved into the final names only after both tools succeeded and the manifest validated. A failure (code 2)
  // removes the temp dir in `finally`, leaving outDir as it was (no partial evidence) and any prior good baseline byte for byte intact.
  let tmpDir;
  try {
    tmpDir = mkdtempSync(join(out, '.phase-b-baseline-'));
    chmodSync(tmpDir, 0o700);
  } catch { return bad('could not create a private temp directory inside --out-dir'); }
  try {
    const ledgerPath = join(tmpDir, `ledger-${label}.json`);
    const identityPath = join(tmpDir, `identity-${label}.json`);
    const manifestPath = join(tmpDir, `baseline-${label}.json`);
    // 1) criterion 9: Clinic payment-ledger-baseline snapshot. The URL value is only in env[urlEnv]; argv carries the variable NAME.
    const ledgerRun = spawnClinicTool(root, LEDGER_TOOL, ['snapshot', '--url-env', urlEnv, '--label', label, '--out', ledgerPath], env);
    if (ledgerRun.status !== 0 || !existsSync(ledgerPath)) {
      return bad(`Clinic payment-ledger-baseline snapshot failed (exit ${ledgerRun.status})${tail(ledgerRun.stderr)}`);
    }
    try { chmodSync(ledgerPath, 0o600); } catch { return bad('could not set mode 0600 on the Clinic ledger snapshot'); }
    // 2) criterion 10: Clinic identity-consent-db-snapshot. Exit 1 = snapshot written byte for byte but a Clinic check failed.
    const identityRun = spawnClinicTool(root, IDENTITY_SNAPSHOT_TOOL, ['snapshot', '--url-env', urlEnv, '--label', label, '--out', identityPath], env);
    if ((identityRun.status !== 0 && identityRun.status !== 1) || !existsSync(identityPath)) {
      return bad(`Clinic identity-consent-db-snapshot snapshot failed (exit ${identityRun.status})${tail(identityRun.stderr)}`);
    }
    try { chmodSync(identityPath, 0o600); } catch { return bad('could not set mode 0600 on the Clinic identity snapshot'); }

    let ledgerSha; let identitySha; let ledgerReport; let identityReport;
    try {
      ledgerSha = sha256hex(readFileSync(ledgerPath));
      ledgerReport = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    } catch { return bad('Clinic ledger snapshot output is unreadable'); }
    if (!looksLikeLedgerReport(ledgerReport)) return bad('Clinic ledger snapshot output does not have the payment-ledger-baseline report shape');
    try {
      identitySha = sha256hex(readFileSync(identityPath));
      identityReport = JSON.parse(readFileSync(identityPath, 'utf8'));
    } catch { return bad('Clinic identity snapshot output is unreadable'); }
    if (!looksLikeIdentityReport(identityReport)) return bad('Clinic identity snapshot output does not have the identity-consent-reconcile shape');

    const manifest = {
      tool: 'phase-b-baseline',
      version: TOOL_VERSION,
      label,
      evidence: 'SCRATCH_OR_RESTORED_COPY_ONLY',
      scope: 'AH-C2 Phase B PR 3 baseline: criterion 9 payment ledger integrity and criterion 10 identity and consent integrity; read-only; counts, sums and digests only',
      nonClaims: [...NON_CLAIMS],
      clinic: {
        repo: lock.clinicRepo,
        ref: lock.clinicRef,
        head: ver.clinicHead,
        tools: lock.tools.map((t) => ({ path: t.path, sha256: t.sha256, mergedIn: t.mergedIn ?? null })),
      },
      files: {
        ledger: { name: basename(ledgerPath), sha256: ledgerSha, bytes: statSync(ledgerPath).size },
        identity: { name: basename(identityPath), sha256: identitySha, bytes: statSync(identityPath).size },
      },
      exit: { ledger: ledgerRun.status, identity: identityRun.status },
      summary: {
        criterion9: summarizeLedger(ledgerReport),
        criterion10: summarizeIdentity(identityReport, identityRun.status),
      },
      ledger: ledgerReport,
      identity: identityReport,
    };
    manifest.digest = sha256hex(canonical(manifest));
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    try {
      writeFileSync(manifestPath, text, { mode: 0o600 });
      chmodSync(manifestPath, 0o600);
    } catch { return bad('could not write the baseline manifest'); }

    // Everything validated: publish all three names. rename(2) inside the same outDir replaces an existing target atomically.
    try {
      renameSync(ledgerPath, finalLedger);
      renameSync(identityPath, finalIdentity);
      renameSync(manifestPath, finalManifest);
    } catch { return bad('could not publish the baseline files into --out-dir'); }
    const allClean = ledgerRun.status === 0 && identityRun.status === 0
      && manifest.summary.criterion9.thresholdsPass === true && manifest.summary.criterion10.thresholdsPass === true;
    return { code: allClean ? EXIT.OK : EXIT.FAIL, manifest, text };
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp cleanup is best effort; nothing in it was published */ }
  }
}

// ------------------------------------------------------------------ compare
/** Every problem of one baseline manifest, as short strings; an empty list means valid. Pure: no file reads.
 *  Checks: tool/version, rebuilt digest over the canonical body, embedded report shapes and exit codes, stored summary EQUAL to a
 *  fresh summarizeLedger/summarizeIdentity of the embedded reports (a hand-edited summary or thresholds is refused), and, when a
 *  lock is passed, the manifest's Clinic ref and six tool digests must equal the current lock (mixed-pin comparisons refused). */
export function validateBaseline(m, lock = undefined) {
  const errs = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['manifest is not an object'];
  if (m.tool !== 'phase-b-baseline') errs.push('tool is not phase-b-baseline');
  if (m.version !== TOOL_VERSION) errs.push(`version is not ${TOOL_VERSION}`);
  if (typeof m.digest !== 'string' || !HEX64.test(m.digest)) errs.push('digest is not 64 hex');
  else {
    const { digest, ...body } = m;
    if (sha256hex(canonical(body)) !== digest) errs.push('manifest digest does not match its canonical body');
  }
  if (!looksLikeLedgerReport(m.ledger)) errs.push('embedded ledger report has an unexpected shape');
  if (!looksLikeIdentityReport(m.identity)) errs.push('embedded identity report has an unexpected shape');
  if (!m.summary?.criterion9 || !m.summary?.criterion10) errs.push('summary.criterion9 / summary.criterion10 missing');
  if (!m.exit || m.exit.ledger !== 0 || (m.exit.identity !== 0 && m.exit.identity !== 1)) errs.push('exit codes are not ledger 0 and identity 0 or 1');
  if (errs.length) return errs;
  if (canonical(m.summary.criterion9) !== canonical(summarizeLedger(m.ledger))) errs.push('summary.criterion9 does not match the recomputed summary of the embedded ledger report');
  if (canonical(m.summary.criterion10) !== canonical(summarizeIdentity(m.identity, m.exit.identity))) errs.push('summary.criterion10 does not match the recomputed summary of the embedded identity report');
  if (lock) {
    if (m.clinic?.ref !== lock.clinicRef) errs.push('clinic.ref does not equal the current pinned Clinic ref');
    const have = Array.isArray(m.clinic?.tools) ? m.clinic.tools.map((t) => `${t?.path}\u0000${t?.sha256}`).sort() : [];
    const want = lock.tools.map((t) => `${t.path}\u0000${t.sha256}`).sort();
    if (JSON.stringify(have) !== JSON.stringify(want)) errs.push('clinic.tools do not equal the current pinned tool digests');
  }
  return errs;
}

/** Strict baseline manifest check (see validateBaseline); retained as a boolean helper for callers and tests. */
export function isValidBaseline(m, lock = undefined) {
  return validateBaseline(m, lock).length === 0;
}

function loadBaseline(manifestPath, lock) {
  let m;
  try { m = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return { error: 'unreadable baseline manifest' }; }
  const problems = validateBaseline(m, lock);
  if (problems.length) return { error: `invalid or tampered baseline manifest: ${problems.join('; ')}` };
  const dir = dirname(resolve(manifestPath));
  const files = {};
  for (const kind of ['ledger', 'identity']) {
    const f = m.files?.[kind];
    if (!f || typeof f.name !== 'string' || f.name === '.' || f.name === '..' || !SAFE_FILE.test(f.name)) return { error: `baseline manifest ${kind} file entry is invalid` };
    const p = join(dir, f.name);
    let bytes; let actual;
    try { bytes = readFileSync(p); actual = sha256hex(bytes); } catch { return { error: `missing baseline evidence file ${f.name}` }; }
    if (actual !== f.sha256) return { error: `evidence file ${f.name} sha256 does not match the manifest (tampered or replaced)` };
    let parsed;
    try { parsed = JSON.parse(bytes.toString('utf8')); } catch { return { error: `evidence file ${f.name} is not JSON` }; }
    // The embedded report (which every threshold and digest is computed from) must be the sha256-verified evidence file itself.
    if (canonical(parsed) !== canonical(m[kind])) return { error: `embedded ${kind} report does not match the evidence file ${f.name} (tampered manifest or replaced evidence)` };
    files[kind] = p;
  }
  return { manifest: m, dir, files };
}

/**
 * Run the Clinic compare tools on the two snapshots a `snapshot` call wrote, then turn their exit codes and the numeric
 * thresholds into one verdict. Exit 0 only when every criterion-9 and criterion-10 threshold holds and the two snapshots are equal.
 */
export function compare({ clinicDir, beforePath, afterPath, outFile = undefined, env = process.env, lock = loadLock() } = {}) {
  const bad = (error) => ({ code: EXIT.USAGE, error });
  if (!clinicDir) return bad('missing --clinic-dir');
  if (!beforePath || !afterPath) return bad('compare needs BEFORE_MANIFEST AFTER_MANIFEST');
  let ver;
  try { ver = verifyClinicTools(clinicDir, lock); } catch (e) { return bad(e.message); }
  if (!ver.ok) {
    const drifted = ver.tools.filter((t) => !t.ok).map((t) => t.path);
    return bad(`refused: Clinic tool files do not match the pinned SHA-256: ${drifted.join(', ')}`);
  }
  const lb = loadBaseline(beforePath, lock);
  if (lb.error) return bad(`before: ${lb.error}`);
  const la = loadBaseline(afterPath, lock);
  if (la.error) return bad(`after: ${la.error}`);
  if (outFile !== undefined) {
    if (!outFile) return bad('--out needs a file path');
    const outAbs = resolve(outFile);
    const inputs = new Set([resolve(beforePath), resolve(afterPath), resolve(lb.files.ledger), resolve(lb.files.identity), resolve(la.files.ledger), resolve(la.files.identity)]);
    if (inputs.has(outAbs)) return bad('refused: --out must not overwrite a manifest or evidence file passed to compare');
  }
  const root = ver.clinicDir;

  // Clinic payment-ledger-baseline compare: exit 0 equal, 1 differences, 2 usage or invalid report.
  const ledgerRun = spawnClinicTool(root, LEDGER_TOOL, ['compare', lb.files.ledger, la.files.ledger], env);
  if (ledgerRun.status !== 0 && ledgerRun.status !== 1) return bad(`Clinic payment-ledger-baseline compare failed (exit ${ledgerRun.status})${tail(ledgerRun.stderr)}`);
  let ledgerCmp;
  try { ledgerCmp = JSON.parse(ledgerRun.stdout); } catch { return bad('Clinic ledger compare output is not JSON'); }
  if (typeof ledgerCmp?.equal !== 'boolean') return bad('Clinic ledger compare output has no equal flag');

  // Clinic identity-consent-reconcile compare: exit 0 PASS, 1 FAIL, 2 usage or missing model.
  const identityRun = spawnClinicTool(root, IDENTITY_COMPARE_TOOL, ['compare', lb.files.identity, la.files.identity], env);
  if (identityRun.status !== 0 && identityRun.status !== 1) return bad(`Clinic identity-consent-reconcile compare failed (exit ${identityRun.status})${tail(identityRun.stderr)}`);
  let identityCmp;
  try { identityCmp = JSON.parse(identityRun.stdout); } catch { return bad('Clinic identity compare output is not JSON'); }
  if (typeof identityCmp?.verdict !== 'string') return bad('Clinic identity compare output has no verdict');

  const b = lb.manifest; const a = la.manifest;
  const b9 = b.summary.criterion9; const a9 = a.summary.criterion9;
  const b10 = b.summary.criterion10; const a10 = a.summary.criterion10;

  const c9 = {
    equal: ledgerCmp.equal === true && ledgerRun.status === 0,
    beforeThresholdsPass: b9.thresholdsPass === true,
    afterThresholdsPass: a9.thresholdsPass === true,
    duplicateIdempotencyKeys: a9.duplicateIdempotencyKeys,
    doubleEntryDifference: a9.doubleEntry?.unbalanced_groups ?? null,
    transactionsWithoutEntries: a9.doubleEntry?.transactions_without_entries ?? null,
    entriesWithoutTransaction: a9.doubleEntry?.entries_without_transaction ?? null,
    thresholds: a9.thresholds,
    differences: Array.isArray(ledgerCmp.differences) ? ledgerCmp.differences : [],
    beforeLedgerDigest: b9.ledgerDigest,
    afterLedgerDigest: a9.ledgerDigest,
  };
  c9.pass = c9.equal && c9.beforeThresholdsPass && c9.afterThresholdsPass;

  const c10 = {
    equal: identityRun.status === 0 && identityCmp.verdict === 'PASS',
    beforeThresholdsPass: b10.thresholdsPass === true,
    afterThresholdsPass: a10.thresholdsPass === true,
    digestDifferences: identityCmp.digestDifferences ?? null,
    effectiveConsentDifferences: identityCmp.effectiveConsentDifferences ?? null,
    rowsLost: identityCmp.rowsLost ?? null,
    rowsDuplicated: identityCmp.rowsDuplicated ?? null,
    grantedFalseDelta: identityCmp.grantedFalseDelta ?? null,
    differences: Array.isArray(identityCmp.differences) ? identityCmp.differences : [],
    effectiveDifferences: Array.isArray(identityCmp.effectiveDifferences) ? identityCmp.effectiveDifferences : [],
    failures: Array.isArray(identityCmp.failures) ? identityCmp.failures : [],
    thresholds: a10.thresholds,
    beforeIdentityDigest: b10.identityDigest,
    afterIdentityDigest: a10.identityDigest,
  };
  c10.pass = c10.equal && c10.beforeThresholdsPass && c10.afterThresholdsPass;

  const equal = c9.pass && c10.pass;
  const result = {
    tool: 'phase-b-baseline',
    version: TOOL_VERSION,
    verdict: equal ? 'EQUAL' : 'DIFFERENCES',
    equal,
    pass: equal,
    criteria: { criterion9: c9, criterion10: c10 },
    before: { file: basename(beforePath), label: b.label, digest: b.digest, ledgerDigest: b9.ledgerDigest, identityDigest: b10.identityDigest },
    after: { file: basename(afterPath), label: a.label, digest: a.digest, ledgerDigest: a9.ledgerDigest, identityDigest: a10.identityDigest },
    clinic: {
      repo: lock.clinicRepo,
      ref: lock.clinicRef,
      head: ver.clinicHead,
      tools: lock.tools.map((t) => ({ path: t.path, sha256: t.sha256 })),
      compareExit: { ledger: ledgerRun.status, identity: identityRun.status },
    },
    nonClaims: [...NON_CLAIMS],
  };
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (outFile !== undefined) {
    try {
      mkdirSync(dirname(resolve(outFile)), { recursive: true, mode: 0o700 });
      writeFileSync(resolve(outFile), text, { mode: 0o600 });
      chmodSync(resolve(outFile), 0o600);
    } catch { return bad('could not write --out file'); }
  }
  return { code: equal ? EXIT.OK : EXIT.FAIL, result, text };
}

// ------------------------------------------------------------------ CLI
function parseArgs(rest, valueOpts, flagOpts = []) {
  const values = {}; const flags = new Set(); const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (valueOpts.includes(a)) {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      values[a] = v; i++;
    } else if (flagOpts.includes(a)) flags.add(a);
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else positional.push(a);
  }
  return { values, flags, positional };
}

const defaultIo = () => ({ out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) });

export function main(argv = process.argv.slice(2), io = defaultIo(), { env = process.env, lock } = {}) {
  const usage = 'usage: phase-b-baseline.mjs verify-tools --clinic-dir DIR | snapshot --clinic-dir DIR --url-env NAME --label L --out-dir DIR [--force] | compare --clinic-dir DIR BEFORE_MANIFEST AFTER_MANIFEST [--out FILE]';
  let command; let rest;
  try {
    const [cmd, ...r] = argv;
    command = cmd; rest = r;
    const lk = lock ?? loadLock();
    if (command === 'verify-tools') {
      const { values, positional } = parseArgs(rest, ['--clinic-dir']);
      if (!values['--clinic-dir'] || positional.length) { io.err(`${usage}\n`); return EXIT.USAGE; }
      const report = verifyClinicTools(values['--clinic-dir'], lk);
      io.out(`${JSON.stringify(report, null, 2)}\n`);
      return report.ok ? EXIT.OK : EXIT.FAIL;
    }
    if (command === 'snapshot') {
      const { values, flags, positional } = parseArgs(rest, ['--clinic-dir', '--url-env', '--label', '--out-dir'], ['--force']);
      if (positional.length || flags.size > 1) { io.err(`${usage}\n`); return EXIT.USAGE; }
      const r = snapshot({ clinicDir: values['--clinic-dir'], urlEnv: values['--url-env'], label: values['--label'], outDir: values['--out-dir'], force: flags.has('--force'), env, lock: lk });
      if (r.error) { io.err(`${r.error}\n`); return r.code; }
      io.out(r.text);
      return r.code;
    }
    if (command === 'compare') {
      const { values, positional } = parseArgs(rest, ['--clinic-dir', '--out']);
      if (positional.length !== 2) { io.err(`${usage}\n`); return EXIT.USAGE; }
      const r = compare({ clinicDir: values['--clinic-dir'], beforePath: positional[0], afterPath: positional[1], outFile: values['--out'], env, lock: lk });
      if (r.error) { io.err(`${r.error}\n`); return r.code; }
      io.out(r.text);
      return r.code;
    }
    io.err(`${usage}\n`);
    return EXIT.USAGE;
  } catch (e) {
    // Never echo a URL or credential: messages are produced by this file (they never contain the URL) or are redacted.
    io.err(`${redact(String(e?.message ?? e).slice(0, 400))}\n${usage}\n`);
    return EXIT.USAGE;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
