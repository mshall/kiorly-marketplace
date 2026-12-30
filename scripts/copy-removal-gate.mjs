#!/usr/bin/env node
// Q-719 Marketplace script half: pure READ-ONLY conditional copy-removal gate evaluator and synthetic demo reset design emitter.
// Build only: this tool never executes removals, never mutates any database or filesystem, never opens network or database connections,
// and never spawns processes. Exit 0 means all gates pass (eligibility for a future human-reviewed window only, never execution).
// Inherent limit: all evidence is manifest-declared; exit 0 proves manifest consistency and digest binding only, never cutover/backup/env truth.
import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const MAX_MANIFEST_BYTES = 1048576; // 1 MiB
const MAX_ENV_DECL_BYTES = 65536;
export const MAX_SCAN_AGE_HOURS = 24;
export const MAX_REHEARSAL_AGE_HOURS = 168; // hard code ceiling 7 days: a manifest cannot self-set a larger rehearsal age limit
export const REQUIRED_SCAN_SURFACES = Object.freeze(['app-code', 'routes', 'config', 'jobs']);
export const NON_PROD_ENVIRONMENTS = Object.freeze(['test', 'testing', 'staging-synthetic', 'sandbox', 'dev', 'local']);
export const INHERENT_LIMIT_NOTE = 'Inherent limit: all evidence fields are manifest-declared and not independently queried by this script. Exit 0 means the manifest is internally consistent, bound to its target/digest/review and passes the gate rules only; it is NOT independent proof that owner cutover, backup/restore rehearsal or environment happened. A separate human-reviewed execution window must verify every evidence reference.';

const REVIEW_PARTY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const ISO_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const BACKUP_REF_PREFIX = 'backups/';
function safeBackupRef(v) {
  if (typeof v !== 'string' || v.length <= BACKUP_REF_PREFIX.length || v.length > 256 || !v.startsWith(BACKUP_REF_PREFIX)) return false;
  if (v.includes('@') || v.includes('://')) return false;
  const segs = v.slice(BACKUP_REF_PREFIX.length).split('/');
  return segs.every((s) => s.length >= 1 && s.length <= 120 && !s.startsWith('.') && s !== '..' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s));
}
const isCanonicalIsoMs = (s) => typeof s === 'string' && s.length <= 32 && ISO_UTC_MS.test(s) && Number.isFinite(Date.parse(s)) && new Date(Date.parse(s)).toISOString() === s;
const safeTargetId = (v) => typeof v === 'string' && SAFE_TARGET_RE.test(v) && !v.includes('..') && !v.startsWith('/') && !v.endsWith('/');

const MAX_ROLLBACK_STEPS = 20;
const MAX_STEP_LEN = 500;

export const GATE_CHECKLIST = Object.freeze([
  Object.freeze({
    id: 'OWNER_CUTOVER_DONE',
    requirement: 'Owner cutover is completed and verified with structured evidence, never self-declared text alone.',
    requiredEvidence: ['ownerCutover.verified', 'ownerCutover.evidenceRef'],
    passCondition: 'ownerCutover.verified === true and ownerCutover.evidenceRef is a non-empty opaque evidence reference string.',
  }),
  Object.freeze({
    id: 'PER_TENANT_COUNTS_AND_HASHES',
    requirement: 'Per-tenant row counts and SHA-256 hashes match between source snapshot and target owner copy for every declared expected tenant.',
    requiredEvidence: ['expectedTenantIds (non-empty, unique safe ids)', 'tenants.<id>.source.{count,sha256}', 'tenants.<id>.target.{count,sha256}'],
    passCondition: 'expectedTenantIds non-empty, unique and matching the tenants map keys exactly (no missing, extra or undocumented tenants); every source and target count is a non-negative safe integer and equal (all-zero total row count is refused — nothing to remove), and every source and target sha256 is 64 lowercase hex and equal.',
  }),
  Object.freeze({
    id: 'AUDIT_CHAIN_CONTINUITY',
    requirement: 'Audit chain head hash, contiguous sequence math, previous/head link check and append-only (non-truncated, non-rewritten) state are proven.',
    requiredEvidence: ['auditChain.headHash (64 lowercase hex)', 'auditChain.firstSequence', 'auditChain.lastSequence', 'auditChain.eventCount', 'auditChain.linksMatch', 'auditChain.truncated'],
    passCondition: 'headHash is 64 lowercase hex; firstSequence, lastSequence and eventCount are safe integers with firstSequence >= 1, eventCount >= 1, lastSequence >= firstSequence and eventCount === lastSequence - firstSequence + 1 (no gaps or overlaps); linksMatch === true; truncated === false.',
  }),
  Object.freeze({
    id: 'ZERO_RUNTIME_DEPENDENCY',
    requirement: 'Independent runtime dependency scan proves zero runtime references and covers app code, routes, configuration and jobs with fresh evidence.',
    requiredEvidence: ['runtimeScan.runtimeReferenceCount', 'runtimeScan.evidenceRef', 'runtimeScan.scannedAt', 'runtimeScan.scannedSurfaces'],
    passCondition: 'runtimeReferenceCount === 0 (safe integer zero), evidenceRef non-empty, scannedAt canonical UTC ISO YYYY-MM-DDTHH:mm:ss.sssZ not in the future and no older than MAX_SCAN_AGE_HOURS (24h) relative to clock, and scannedSurfaces is a closed-set list containing all of app-code, routes, config and jobs.',
  }),
  Object.freeze({
    id: 'RESTORABLE_BACKUP_AND_REHEARSAL',
    requirement: 'Restorable backup with verified checksum, positive size, verified restore rehearsal and rehearsal freshness bound are proven.',
    requiredEvidence: ['backup.ref', 'backup.checksumSha256', 'backup.recordedChecksumSha256', 'backup.sizeBytes', 'backup.restoreEvidenceRef', 'backup.restoreVerified', 'backup.rehearsedAt', 'backup.maxRehearsalAgeHours'],
    passCondition: 'ref starts with backups/ with clean non-dot segments (no .., no leading dot segments, no URLs or @), checksumSha256 and recordedChecksumSha256 are 64 lowercase hex and equal, sizeBytes is a safe integer > 0, restoreEvidenceRef non-empty, restoreVerified === true, and rehearsedAt is canonical UTC ISO with 0 <= now - rehearsedAt <= min(maxRehearsalAgeHours, MAX_REHEARSAL_AGE_HOURS) * 3600_000 (maxRehearsalAgeHours itself must be > 0 and <= MAX_REHEARSAL_AGE_HOURS = 168 code ceiling).',
  }),
  Object.freeze({
    id: 'INDEPENDENT_REVIEW',
    requirement: 'Independent non-author review with APPROVE verdict, evidence reference and binding to the exact recomputed canonical plan digest.',
    requiredEvidence: ['targetId (required inside canonical digest and emitted in CLI output)', 'review.verdict', 'review.reviewer (restricted ASCII id)', 'review.author (restricted ASCII id)', 'review.evidenceRef', 'review.reviewedPlanSha256', 'planSha256'],
    passCondition: 'targetId is a valid non-empty removal target identifier, verdict is APPROVE or APPROVED, reviewer and author each match restricted ASCII id shape (no whitespace, unicode, zero-width chars) and reviewer.toLowerCase() !== author.toLowerCase(), evidenceRef non-empty, and both planSha256 and review.reviewedPlanSha256 equal computePlanDigest(manifest) (targetId included in digest). Any post-review edit to gate inputs or targetId invalidates this gate.',
  }),
  Object.freeze({
    id: 'ROLLBACK_PLAN',
    requirement: 'Bounded non-empty rollback steps, verified rollback point and owner sign-off reference are present.',
    requiredEvidence: ['rollback.rollbackSteps', 'rollback.rollbackPointVerified', 'rollback.ownerSignoffRef'],
    passCondition: 'rollbackSteps is an array of 1 to 20 strings each with at least 3 non-whitespace trimmed characters (and at most 500 characters, no control characters), rollbackPointVerified === true (chosen requirement; rollbackRehearsed alone is insufficient), and ownerSignoffRef non-empty.',
  }),
  Object.freeze({
    id: 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT',
    requirement: 'Target environment is explicitly non-production and synthetic data only, with no regulated data present and optional env-declaration cross-check equal.',
    requiredEvidence: ['environment', 'environmentClass', 'syntheticDataOnly', 'regulatedDataPresent', 'optional --env-declaration cross-check'],
    passCondition: 'environment is in the explicit non-production allowlist (test, testing, staging-synthetic, sandbox, dev, local — never prod, production, live, pilot or empty), environmentClass is SYNTHETIC or NON_PRODUCTION, syntheticDataOnly === true (non-synthetic non-production datasets stay excluded until a separate approval), regulatedDataPresent === false, and if --env-declaration is supplied its four fields equal the manifest fields exactly. Ambient NODE_ENV is never consulted.',
  }),
]);

export const DEMO_RESET_DESIGN = Object.freeze({
  title: 'Disposable synthetic demo tenant reset design (design only; this script performs no reset)',
  executionPerformedByThisTool: false,
  environmentRule: 'Allowed only in an explicit non-production allowlisted environment with syntheticDataOnly true and regulatedDataPresent false; production, live and pilot are refused.',
  tenantScope: Object.freeze({
    tenantKindRequired: 'SYNTHETIC_DEMO',
    allowTenantFlag: '--allow-tenant',
    repeatedRequired: true,
    wildcardsForbidden: true,
    nonAllowlistedTenantRefused: true,
  }),
  steps: Object.freeze([
    Object.freeze({
      order: 1, id: 'STEP_01_SYNTHETIC_MARKER_PRECONDITION',
      action: 'Confirm every target tenant metadata record carries tenantKind === SYNTHETIC_DEMO and an explicit synthetic data marker.',
      preconditions: 'Tenant kind equals SYNTHETIC_DEMO, syntheticDataOnly === true, regulatedDataPresent === false; refuse otherwise.',
      verification: 'Recorded per-tenant marker evidence reference (read-only query through owner metadata).',
      rollback: 'Nothing changed yet; abort without any write if marker check fails.',
    }),
    Object.freeze({
      order: 2, id: 'STEP_02_NON_PRODUCTION_PROOF',
      action: 'Verify non-production environment proof from explicit declaration files only (never ambient shell environment).',
      preconditions: 'Environment in non-production allowlist and environmentClass SYNTHETIC; production, live and pilot refused.',
      verification: 'Recorded environment declaration digest and gate report hash.',
      rollback: 'Abort before backup or write if environment proof fails.',
    }),
    Object.freeze({
      order: 3, id: 'STEP_03_EXPLICIT_TENANT_ALLOWLIST',
      action: 'Collect target tenant ids only from repeated --allow-tenant flags supplied by a human operator in an approved future window.',
      preconditions: 'Each flag supplies exactly one safe tenant id; wildcard tokens are forbidden and rejected; every id is non-empty and valid.',
      verification: 'Sorted allowlist hash recorded in plan; every target tenant is in the allowlist and marked SYNTHETIC_DEMO; any non-allowlisted tenant refuses the whole run.',
      rollback: 'Abort before any write on allowlist mismatch.',
    }),
    Object.freeze({
      order: 4, id: 'STEP_04_PRE_RESET_EXPORT_AND_CHECKSUM',
      action: 'Take a pre-reset owner export/backup snapshot of only the allowlisted synthetic demo tenants before any reset step.',
      preconditions: 'Backup destination prefix is an approved opaque object prefix with no credentials in reference.',
      verification: 'Compute and record backup SHA-256 checksum (checksum match required) and non-zero sizeBytes; store restore rehearsal evidence ref.',
      rollback: 'Abort before reset if export fails, sizeBytes is not positive or checksum does not match.',
    }),
    Object.freeze({
      order: 5, id: 'STEP_05_PER_TABLE_COUNT_SNAPSHOT',
      action: 'Record a per-table row count snapshot for each allowlisted demo tenant through read-only owner metadata queries.',
      preconditions: 'Pre-reset backup checksum already verified and recorded.',
      verification: 'Signed count-snapshot evidence reference stored with the run plan digest; counts are non-negative safe integers.',
      rollback: 'Abort before any reset write if snapshot is incomplete.',
    }),
    Object.freeze({
      order: 6, id: 'STEP_06_OWNER_API_TRANSACTIONAL_PLAN',
      action: 'Build the reset plan as transactional owner-API commands scoped strictly to the allowlisted synthetic demo tenants.',
      preconditions: 'No raw cross-product SQL and no direct database client writes; plan uses owner API transactions or ordered idempotent owner commands.',
      verification: 'Canonical plan SHA-256 reviewed and approved by an independent non-author reviewer bound to the exact plan digest.',
      rollback: 'Abort before writes if review is self-review, non-APPROVE or digest-mismatched.',
    }),
    Object.freeze({
      order: 7, id: 'STEP_07_AUDIT_EVENT_BEFORE',
      action: 'Append a BEFORE reset audit event through the owner audit path recording plan digest, allowlist digest and operator identity.',
      preconditions: 'Owner audit append endpoint reachable and responding.',
      verification: 'Audit sequence number and previous hash link recorded for post-reset continuity comparison.',
      rollback: 'Abort reset if audit append fails or audit chain head cannot be verified.',
    }),
    Object.freeze({
      order: 8, id: 'STEP_08_OWNER_API_RESET_WINDOW',
      action: 'Execute owner-API transactional reset of the allowlisted demo tenants inside a separate human-approved execution window (never by this gate script).',
      preconditions: 'All eight Q-719 gates passed at plan digest AND separate human execution authorization for this exact window; each command carries its own idempotency key.',
      verification: 'Owner transaction responses and per-command status recorded by the future executor.',
      rollback: 'On partial failure or smoke failure invoke STEP_10_ROLLBACK_RESTORE; never widen scope to other tenants.',
    }),
    Object.freeze({
      order: 9, id: 'STEP_09_POST_AUDIT_AND_SMOKE_COUNTS',
      action: 'Append AFTER reset audit event and run post-reset smoke count checks per table on the allowlisted tenants.',
      preconditions: 'Owner reset transaction reported complete for all allowlisted tenants.',
      verification: 'Audit sequence contiguous (eventCount === lastSequence - firstSequence + 1, linksMatch true, headHash 64 hex, not truncated); smoke counts match expected empty or demo-seed baseline counts and no non-allowlisted tenant count changed.',
      rollback: 'If audit continuity or smoke counts fail, run STEP_10_ROLLBACK_RESTORE immediately.',
    }),
    Object.freeze({
      order: 10, id: 'STEP_10_ROLLBACK_RESTORE',
      action: 'Rollback via restore of the verified pre-reset backup snapshot through the owner restore path.',
      preconditions: 'Pre-reset backup checksum and sizeBytes still verified and owner restore path available.',
      verification: 'Restored per-table counts equal the pre-reset count snapshot, checksums match and audit chain continuity is re-verified after restore.',
      rollback: 'Escalate to human owner on-call with backup ref and count-snapshot evidence refs if restore verification fails (still never run raw cross-product SQL).',
    }),
  ]),
  prohibitions: Object.freeze([
    'Never reset production, live or pilot environments.',
    'Never touch real regulated data or any dataset with syntheticDataOnly false.',
    'Never touch a tenant outside the repeated --allow-tenant allowlist and never accept a wildcard (no wildcard expansion).',
    'Never run raw cross-product SQL or use direct database client tools; all reset and rollback operations go through owner API transactions only.',
    'Never proceed without pre-reset export checksum verification, count snapshot and append-only audit events before and after.',
  ]),
});

const USAGE_TEXT = [
  'Usage:',
  '  node scripts/copy-removal-gate.mjs --print-checklist',
  '  node scripts/copy-removal-gate.mjs --print-reset-design',
  '  node scripts/copy-removal-gate.mjs --verify --manifest <file.json> [--env-declaration <file.json>]',
  '  node scripts/copy-removal-gate.mjs --help',
  '',
  'Pure read-only conditional copy-removal gate evaluator (build only; never executes changes, accepts no execution flags).',
  'Exit codes: 0 = all gates pass (eligibility for a future human-reviewed window only); 1 = one or more gates failed/refused; 2 = usage error or malformed/unsafe manifest or flags.',
  'Test command: node --test scripts/copy-removal-gate.test.mjs',
  INHERENT_LIMIT_NOTE,
  '',
].join('\n');

// ------------------------------------------------------------------ canonical digest

function canonicalJson(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
  }
  throw new Error('canonical unsupported value');
}

/** Canonical SHA-256 over gate-relevant manifest inputs (all top-level fields except `review` and `planSha256`, keys sorted recursively). */
export function computePlanDigest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('manifest must be an object');
  const subset = {};
  for (const k of Object.keys(manifest)) if (k !== 'review' && k !== 'planSha256') subset[k] = manifest[k];
  return createHash('sha256').update(canonicalJson(subset), 'utf8').digest('hex');
}

export function renderResetDesignText(design = DEMO_RESET_DESIGN) {
  const lines = [
    design.title,
    `tool execution performed by this script: ${design.executionPerformedByThisTool}`,
    `environment rule: ${design.environmentRule}`,
    `tenant kind required: ${design.tenantScope.tenantKindRequired}; allowlist flag: ${design.tenantScope.allowTenantFlag} (repeated: ${design.tenantScope.repeatedRequired}, wildcards forbidden: ${design.tenantScope.wildcardsForbidden}, non-allowlisted tenant refused: ${design.tenantScope.nonAllowlistedTenantRefused})`,
    '',
    'Steps:',
  ];
  for (const s of design.steps) {
    lines.push(`${s.order}. [${s.id}] ${s.action}`);
    lines.push(`   preconditions: ${s.preconditions}`);
    lines.push(`   verification: ${s.verification}`);
    lines.push(`   rollback: ${s.rollback}`);
  }
  lines.push('', 'Prohibitions:');
  for (const p of design.prohibitions) lines.push(`- ${p}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ schema and safety validation (never echoes values)

class ShapeError extends Error {
  constructor(code) { super(code); this.name = 'ShapeError'; }
}
const SAFE_ERROR_CODES = new Set([
  'CLI_USAGE_ERROR', 'MANIFEST_READ_FAILED', 'MANIFEST_TOO_LARGE', 'MANIFEST_INVALID_JSON', 'MANIFEST_INVALID_UTF8',
  'ENV_DECLARATION_INVALID', 'MANIFEST_SCHEMA_INVALID', 'UNSAFE_EXECUTION_REQUEST', 'MANIFEST_EVALUATION_REFUSED',
]);

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObj = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};
const nonEmptyStr = (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 500 && !/[\u0000-\u001f\u007f]/.test(s);

function assertSafeTree(v, depth = 0) {
  if (depth > 30) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new ShapeError('MANIFEST_SCHEMA_INVALID'); return; }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) assertSafeTree(v[i], depth + 1);
    return;
  }
  if (typeof v === 'object') {
    if (!isPlainObj(v)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
    for (const k of Object.getOwnPropertyNames(v)) {
      if (k === 'constructor' || k === 'prototype' || k.startsWith('__')) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!d || !('value' in d)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
      assertSafeTree(d.value, depth + 1);
    }
    return;
  }
  throw new ShapeError('MANIFEST_SCHEMA_INVALID');
}

function exactObj(o, keys) {
  if (!isPlainObj(o)) return false;
  const actual = Object.keys(o);
  if (actual.length !== keys.length) return false;
  for (const k of keys) if (!hasOwn(o, k)) return false;
  return true;
}
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number';
const isBool = (v) => typeof v === 'boolean';
const strArr = (a) => Array.isArray(a) && a.every(isStr);
const nonNegSafeInt = (n) => Number.isSafeInteger(n) && n >= 0;
const isHex64 = (s) => typeof s === 'string' && HEX64.test(s);

function validateManifestSchema(m) {
  assertSafeTree(m);
  if (!isPlainObj(m)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  if ((hasOwn(m, 'execute')) || (hasOwn(m, 'allowDeletion')) || (hasOwn(m, 'mode') && m.mode !== 'verify')) throw new ShapeError('UNSAFE_EXECUTION_REQUEST');
  if (!exactObj(m, [
    'schemaVersion', 'mode', 'targetId', 'environment', 'environmentClass', 'syntheticDataOnly', 'regulatedDataPresent', 'planSha256',
    'ownerCutover', 'expectedTenantIds', 'tenants', 'auditChain', 'runtimeScan', 'backup', 'review', 'rollback',
  ])) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  if (m.schemaVersion !== 1 || !isStr(m.mode) || !isStr(m.targetId) || !isStr(m.environment) || !isStr(m.environmentClass) || !isStr(m.planSha256)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  if (!isBool(m.syntheticDataOnly) || !isBool(m.regulatedDataPresent)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');

  if (!exactObj(m.ownerCutover, ['verified', 'evidenceRef']) || !isBool(m.ownerCutover.verified) || !isStr(m.ownerCutover.evidenceRef)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  if (!strArr(m.expectedTenantIds)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  if (!isPlainObj(m.tenants)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  for (const k of Object.keys(m.tenants)) {
    const t = m.tenants[k];
    if (!exactObj(t, ['source', 'target'])) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
    for (const side of [t.source, t.target]) {
      if (!exactObj(side, ['count', 'sha256']) || !isNum(side.count) || !isStr(side.sha256)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
    }
  }
  const a = m.auditChain;
  if (!exactObj(a, ['headHash', 'firstSequence', 'lastSequence', 'eventCount', 'linksMatch', 'truncated']) || !isStr(a.headHash) || !isNum(a.firstSequence) || !isNum(a.lastSequence) || !isNum(a.eventCount) || !isBool(a.linksMatch) || !isBool(a.truncated)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  const rs = m.runtimeScan;
  if (!exactObj(rs, ['runtimeReferenceCount', 'evidenceRef', 'scannedAt', 'scannedSurfaces']) || !isNum(rs.runtimeReferenceCount) || !isStr(rs.evidenceRef) || !isStr(rs.scannedAt) || !strArr(rs.scannedSurfaces)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  const b = m.backup;
  if (!exactObj(b, ['ref', 'checksumSha256', 'recordedChecksumSha256', 'sizeBytes', 'restoreEvidenceRef', 'restoreVerified', 'rehearsedAt', 'maxRehearsalAgeHours']) || !isStr(b.ref) || !isStr(b.checksumSha256) || !isStr(b.recordedChecksumSha256) || !isNum(b.sizeBytes) || !isStr(b.restoreEvidenceRef) || !isBool(b.restoreVerified) || !isStr(b.rehearsedAt) || !isNum(b.maxRehearsalAgeHours)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  const r = m.review;
  if (!exactObj(r, ['verdict', 'reviewer', 'author', 'reviewedPlanSha256', 'evidenceRef']) || !isStr(r.verdict) || !isStr(r.reviewer) || !isStr(r.author) || !isStr(r.reviewedPlanSha256) || !isStr(r.evidenceRef)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  const rb = m.rollback;
  if (!exactObj(rb, ['rollbackSteps', 'rollbackPointVerified', 'ownerSignoffRef']) || !strArr(rb.rollbackSteps) || !isBool(rb.rollbackPointVerified) || !isStr(rb.ownerSignoffRef)) throw new ShapeError('MANIFEST_SCHEMA_INVALID');
  return true;
}

function validateEnvDecl(d) {
  try {
    assertSafeTree(d);
    if (!exactObj(d, ['environment', 'environmentClass', 'syntheticDataOnly', 'regulatedDataPresent'])) return false;
    return isStr(d.environment) && isStr(d.environmentClass) && isBool(d.syntheticDataOnly) && isBool(d.regulatedDataPresent);
  } catch { return false; }
}

// ------------------------------------------------------------------ gate evaluators (fixed reason codes only)

function gateOwnerCutover(m) {
  const r = [];
  if (m.ownerCutover.verified !== true) r.push('OWNER_CUTOVER_UNVERIFIED');
  if (!nonEmptyStr(m.ownerCutover.evidenceRef)) r.push('OWNER_CUTOVER_EVIDENCE_MISSING');
  return r;
}

function gateTenants(m) {
  const r = [];
  const ids = m.expectedTenantIds;
  const t = m.tenants;
  if (!Array.isArray(ids) || ids.length === 0) r.push('EXPECTED_TENANTS_EMPTY');
  else {
    if (ids.some((x) => !SAFE_ID.test(x))) r.push('EXPECTED_TENANT_ID_INVALID');
    if (new Set(ids).size !== ids.length) r.push('EXPECTED_TENANT_DUPLICATES');
    const tKeys = Object.keys(t);
    if (tKeys.length !== ids.length || !ids.every((id) => hasOwn(t, id))) r.push('TENANT_SET_MISMATCH');
  }
  let totalSource = 0;
  let sumSafe = true;
  for (const k of Object.keys(t)) {
    const s = t[k].source; const d = t[k].target;
    if (nonNegSafeInt(s.count)) { totalSource += s.count; if (!Number.isSafeInteger(totalSource)) sumSafe = false; }
    if (!nonNegSafeInt(s.count) || !nonNegSafeInt(d.count)) r.push('TENANT_COUNT_INVALID');
    else if (s.count !== d.count) r.push('TENANT_COUNT_MISMATCH');
    const hs = isHex64(s.sha256); const hd = isHex64(d.sha256);
    if (!hs || !hd) r.push('TENANT_HASH_INVALID');
    else if (s.sha256 !== d.sha256) r.push('TENANT_HASH_MISMATCH');
  }
  if (!sumSafe) r.push('TENANT_COUNT_INVALID');
  else if (totalSource === 0) r.push('TENANT_COUNTS_ALL_ZERO');
  return r;
}

function gateAuditChain(m) {
  const a = m.auditChain;
  const r = [];
  if (!isHex64(a.headHash)) r.push('AUDIT_HEAD_HASH_INVALID');
  if (!Number.isSafeInteger(a.firstSequence) || !Number.isSafeInteger(a.lastSequence) || !Number.isSafeInteger(a.eventCount)) r.push('AUDIT_SEQUENCE_INVALID');
  else if (a.firstSequence < 1 || a.eventCount < 1 || a.lastSequence < a.firstSequence || a.eventCount !== a.lastSequence - a.firstSequence + 1) r.push('AUDIT_SEQUENCE_GAP_OR_COUNT');
  if (a.linksMatch !== true) r.push('AUDIT_LINKS_MISMATCH');
  if (a.truncated !== false) r.push('AUDIT_TRUNCATED');
  return r;
}

function gateRuntimeScan(m, nowMs) {
  const s = m.runtimeScan;
  const r = [];
  if (!Number.isSafeInteger(s.runtimeReferenceCount) || s.runtimeReferenceCount !== 0) r.push('RUNTIME_DEPENDENCY_PRESENT');
  if (!nonEmptyStr(s.evidenceRef)) r.push('SCAN_EVIDENCE_MISSING');
  if (!isCanonicalIsoMs(s.scannedAt)) r.push('SCAN_TIMESTAMP_INVALID');
  else {
    const t = Date.parse(s.scannedAt);
    if (t > nowMs) r.push('SCAN_IN_FUTURE');
    else if (nowMs - t > MAX_SCAN_AGE_HOURS * 3600_000) r.push('SCAN_STALE');
  }
  if (!Array.isArray(s.scannedSurfaces) || !REQUIRED_SCAN_SURFACES.every((x) => s.scannedSurfaces.includes(x)) || !s.scannedSurfaces.every((x) => REQUIRED_SCAN_SURFACES.includes(x))) r.push('SCAN_SURFACES_INCOMPLETE');
  return r;
}

function gateBackup(m, nowMs) {
  const b = m.backup;
  const r = [];
  if (!safeBackupRef(b.ref)) r.push('BACKUP_REF_UNSAFE');
  const hc = isHex64(b.checksumSha256); const hr = isHex64(b.recordedChecksumSha256);
  if (!hc || !hr) r.push('BACKUP_CHECKSUM_INVALID');
  else if (b.checksumSha256 !== b.recordedChecksumSha256) r.push('BACKUP_CHECKSUM_MISMATCH');
  if (!Number.isSafeInteger(b.sizeBytes) || b.sizeBytes <= 0) r.push('BACKUP_SIZE_INVALID');
  if (!nonEmptyStr(b.restoreEvidenceRef)) r.push('RESTORE_EVIDENCE_MISSING');
  if (b.restoreVerified !== true) r.push('RESTORE_NOT_VERIFIED');
  const boundOk = Number.isFinite(b.maxRehearsalAgeHours) && b.maxRehearsalAgeHours > 0 && b.maxRehearsalAgeHours <= MAX_REHEARSAL_AGE_HOURS;
  if (!boundOk) r.push('REHEARSAL_AGE_BOUND_INVALID');
  if (!isCanonicalIsoMs(b.rehearsedAt)) r.push('REHEARSAL_TIMESTAMP_INVALID');
  else if (boundOk) {
    const ageMs = nowMs - Date.parse(b.rehearsedAt);
    const effectiveBoundMs = Math.min(b.maxRehearsalAgeHours, MAX_REHEARSAL_AGE_HOURS) * 3600_000;
    if (ageMs < 0) r.push('REHEARSAL_IN_FUTURE');
    else if (ageMs > effectiveBoundMs) r.push('REHEARSAL_TOO_OLD');
  }
  return r;
}

function gateReview(m, computedPlanSha) {
  const r = m.review;
  const out = [];
  if (!nonEmptyStr(r.evidenceRef)) out.push('REVIEW_EVIDENCE_MISSING');
  if (r.verdict !== 'APPROVE' && r.verdict !== 'APPROVED') out.push('REVIEW_VERDICT_NOT_APPROVE');
  if (!safeTargetId(m.targetId)) out.push('TARGET_ID_INVALID');
  if (typeof r.reviewer !== 'string' || typeof r.author !== 'string' || !REVIEW_PARTY_ID.test(r.reviewer) || !REVIEW_PARTY_ID.test(r.author)) out.push('REVIEW_PARTIES_INVALID');
  else if (r.reviewer.toLowerCase() === r.author.toLowerCase()) out.push('REVIEW_SELF_REVIEW');
  if (!isHex64(m.planSha256) || m.planSha256 !== computedPlanSha || !isHex64(r.reviewedPlanSha256) || r.reviewedPlanSha256 !== computedPlanSha) out.push('REVIEW_PLAN_DIGEST_MISMATCH');
  return out;
}

function gateRollback(m) {
  const b = m.rollback;
  const out = [];
  if (!Array.isArray(b.rollbackSteps) || b.rollbackSteps.length < 1 || b.rollbackSteps.length > MAX_ROLLBACK_STEPS || !b.rollbackSteps.every((s) => typeof s === 'string' && s.trim().length >= 3 && s.length <= MAX_STEP_LEN && !/[\u0000-\u001f\u007f]/.test(s))) out.push('ROLLBACK_STEPS_INVALID');
  if (b.rollbackPointVerified !== true) out.push('ROLLBACK_POINT_UNVERIFIED');
  if (!nonEmptyStr(b.ownerSignoffRef)) out.push('ROLLBACK_SIGNOFF_MISSING');
  return out;
}

function gateEnvironment(m, envDecl) {
  const out = [];
  if (!NON_PROD_ENVIRONMENTS.includes(m.environment)) out.push('ENV_NOT_ALLOWLISTED');
  if (m.environmentClass !== 'SYNTHETIC' && m.environmentClass !== 'NON_PRODUCTION') out.push('ENV_CLASS_INVALID');
  if (m.syntheticDataOnly !== true) out.push('SYNTHETIC_DATA_REQUIRED');
  if (m.regulatedDataPresent !== false) out.push('REGULATED_DATA_REFUSED');
  if (envDecl !== undefined && (envDecl.environment !== m.environment || envDecl.environmentClass !== m.environmentClass || envDecl.syntheticDataOnly !== m.syntheticDataOnly || envDecl.regulatedDataPresent !== m.regulatedDataPresent)) out.push('ENV_DECLARATION_MISMATCH');
  return out;
}

// ------------------------------------------------------------------ public pure evaluator

export function evaluateCopyRemovalGate(manifest, opts = {}) {
  try {
    validateManifestSchema(manifest);
    let envDecl;
    if (opts && typeof opts === 'object' && opts.envDeclaration !== undefined) {
      if (!validateEnvDecl(opts.envDeclaration)) return { ok: false, exitCode: 2, error: 'ENV_DECLARATION_INVALID', failed: [] };
      envDecl = opts.envDeclaration;
    }
    let nowMs;
    try {
      const raw = opts && typeof opts === 'object' && typeof opts.now === 'function' ? opts.now() : Date.now();
      nowMs = raw instanceof Date ? raw.getTime() : (typeof raw === 'number' ? raw : NaN);
    } catch { nowMs = NaN; }
    if (!Number.isFinite(nowMs)) return { ok: false, exitCode: 2, error: 'MANIFEST_EVALUATION_REFUSED', failed: [] };
    const computedPlanSha = computePlanDigest(manifest);
    const gates = {};
    const evaluators = {
      OWNER_CUTOVER_DONE: () => gateOwnerCutover(manifest),
      PER_TENANT_COUNTS_AND_HASHES: () => gateTenants(manifest),
      AUDIT_CHAIN_CONTINUITY: () => gateAuditChain(manifest),
      ZERO_RUNTIME_DEPENDENCY: () => gateRuntimeScan(manifest, nowMs),
      RESTORABLE_BACKUP_AND_REHEARSAL: () => gateBackup(manifest, nowMs),
      INDEPENDENT_REVIEW: () => gateReview(manifest, computedPlanSha),
      ROLLBACK_PLAN: () => gateRollback(manifest),
      SYNTHETIC_NON_PRODUCTION_ENVIRONMENT: () => gateEnvironment(manifest, envDecl),
    };
    const failed = [];
    for (const item of GATE_CHECKLIST) {
      const reasons = [...new Set(evaluators[item.id]())];
      gates[item.id] = { ok: reasons.length === 0, reasons };
      if (reasons.length > 0) failed.push({ gate: item.id, reasons });
    }
    return { ok: failed.length === 0, exitCode: failed.length === 0 ? 0 : 1, gates, failed, planSha256: computedPlanSha, targetId: safeTargetId(manifest.targetId) ? manifest.targetId : null, environment: NON_PROD_ENVIRONMENTS.includes(manifest.environment) ? manifest.environment : null, inherentLimit: INHERENT_LIMIT_NOTE };
  } catch (e) {
    const code = e instanceof ShapeError && SAFE_ERROR_CODES.has(e.message) ? e.message : 'MANIFEST_EVALUATION_REFUSED';
    return { ok: false, exitCode: 2, error: code, failed: [] };
  }
}

// ------------------------------------------------------------------ CLI (pure return object; entrypoint writes streams)

function jsonLine(obj) { return JSON.stringify(obj) + '\n'; }

function readJsonFileBounded(path, maxBytes, codes) {
  let buf;
  try { buf = readFileSync(path); } catch { return { ok: false, error: codes.read }; }
  if (!Buffer.isBuffer(buf)) return { ok: false, error: codes.read };
  if (buf.byteLength > maxBytes) return { ok: false, error: codes.tooLarge };
  const text = buf.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buf)) return { ok: false, error: codes.invalid };
  try { return { ok: true, value: JSON.parse(text) }; } catch { return { ok: false, error: codes.invalid }; }
}

export function runCli(argv) {
  try {
    if (!Array.isArray(argv) || !argv.every((x) => typeof x === 'string')) return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) };
    if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) return { code: 0, out: USAGE_TEXT, err: '' };
    if (argv.length === 1 && argv[0] === '--print-checklist') return { code: 0, out: JSON.stringify({ gates: GATE_CHECKLIST, demoResetDesign: DEMO_RESET_DESIGN, inherentLimit: INHERENT_LIMIT_NOTE }, null, 2) + '\n', err: '' };
    if (argv.length === 1 && argv[0] === '--print-reset-design') return { code: 0, out: renderResetDesignText() + '\n', err: '' };

    let verifySeen = 0;
    let manifestPath;
    let envDeclPath;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--verify') { verifySeen++; continue; }
      if (a === '--manifest' || a === '--env-declaration') {
        const val = argv[i + 1];
        if (typeof val !== 'string' || val.length === 0 || val.startsWith('--')) return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) };
        if (a === '--manifest') { if (manifestPath !== undefined) return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) }; manifestPath = val; }
        else { if (envDeclPath !== undefined) return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) }; envDeclPath = val; }
        i++;
        continue;
      }
      return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) };
    }
    if (verifySeen !== 1 || manifestPath === undefined) return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) };

    const mr = readJsonFileBounded(manifestPath, MAX_MANIFEST_BYTES, { read: 'MANIFEST_READ_FAILED', tooLarge: 'MANIFEST_TOO_LARGE', invalid: 'MANIFEST_INVALID_JSON' });
    if (!mr.ok) return { code: 2, out: '', err: jsonLine({ ok: false, error: mr.error }) };
    let envDecl;
    if (envDeclPath !== undefined) {
      const er = readJsonFileBounded(envDeclPath, MAX_ENV_DECL_BYTES, { read: 'ENV_DECLARATION_INVALID', tooLarge: 'ENV_DECLARATION_INVALID', invalid: 'ENV_DECLARATION_INVALID' });
      if (!er.ok) return { code: 2, out: '', err: jsonLine({ ok: false, error: 'ENV_DECLARATION_INVALID' }) };
      envDecl = er.value;
    }
    const result = evaluateCopyRemovalGate(mr.value, envDecl !== undefined ? { envDeclaration: envDecl } : {});
    if (result.exitCode === 2) return { code: 2, out: '', err: jsonLine({ ok: false, error: SAFE_ERROR_CODES.has(result.error) ? result.error : 'MANIFEST_EVALUATION_REFUSED' }) };
    return { code: result.exitCode, out: jsonLine({ ok: result.ok, failed: result.failed, planSha256: result.planSha256, targetId: result.targetId, environment: result.environment, inherentLimit: INHERENT_LIMIT_NOTE }), err: '' };
  } catch {
    return { code: 2, out: '', err: jsonLine({ ok: false, error: 'CLI_USAGE_ERROR' }) };
  }
}

let invokedDirectly = false;
try {
  const argv1 = process.argv[1];
  if (typeof argv1 === 'string' && argv1.length > 0) invokedDirectly = realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
} catch { invokedDirectly = false; }

if (invokedDirectly) {
  const res = runCli(process.argv.slice(2));
  if (res.out) process.stdout.write(res.out);
  if (res.err) process.stderr.write(res.err);
  process.exitCode = res.code;
}
