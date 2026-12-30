import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  GATE_CHECKLIST,
  REQUIRED_SCAN_SURFACES,
  NON_PROD_ENVIRONMENTS,
  MAX_MANIFEST_BYTES,
  MAX_SCAN_AGE_HOURS,
  MAX_REHEARSAL_AGE_HOURS,
  INHERENT_LIMIT_NOTE,
  DEMO_RESET_DESIGN,
  computePlanDigest,
  evaluateCopyRemovalGate,
  renderResetDesignText,
  runCli,
} from './copy-removal-gate.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('./copy-removal-gate.mjs', import.meta.url));
const TMP = mkdtempSync('/tmp/q719-gate-tests-');
after(() => { rmSync(TMP, { recursive: true, force: true }); });

const EXPECTED_GATE_IDS = [
  'OWNER_CUTOVER_DONE',
  'PER_TENANT_COUNTS_AND_HASHES',
  'AUDIT_CHAIN_CONTINUITY',
  'ZERO_RUNTIME_DEPENDENCY',
  'RESTORABLE_BACKUP_AND_REHEARSAL',
  'INDEPENDENT_REVIEW',
  'ROLLBACK_PLAN',
  'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT',
];

const hex64 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex');
let seq = 0;
const nextTmpFile = (ext = '.json') => join(TMP, `case-${++seq}${ext}`);

function rebind(m) {
  const d = computePlanDigest(m);
  m.planSha256 = d;
  m.review.reviewedPlanSha256 = d;
  return m;
}

function makeValidManifest(nowMs = Date.now()) {
  const ids = ['syn-t1', 'syn-t2', 'syn-t3', 'syn-t4', 'syn-t5'];
  const tenants = {};
  for (let i = 0; i < ids.length; i++) {
    const h = hex64(`synthetic-count-hashes-${ids[i]}`);
    tenants[ids[i]] = { source: { count: 120 + i, sha256: h }, target: { count: 120 + i, sha256: h } };
  }
  const m = {
    schemaVersion: 1,
    mode: 'verify',
    targetId: 'marketplace.obsolete_copy_synth_v1',
    environment: 'test',
    environmentClass: 'SYNTHETIC',
    syntheticDataOnly: true,
    regulatedDataPresent: false,
    planSha256: '',
    ownerCutover: { verified: true, evidenceRef: 'cutover-evidence-synth-001' },
    expectedTenantIds: ids,
    tenants,
    auditChain: { headHash: hex64('audit-head-synth'), firstSequence: 41, lastSequence: 50, eventCount: 10, linksMatch: true, truncated: false },
    runtimeScan: { runtimeReferenceCount: 0, evidenceRef: 'scan-evidence-synth-001', scannedAt: new Date(nowMs - 60_000).toISOString(), scannedSurfaces: [...REQUIRED_SCAN_SURFACES] },
    backup: {
      ref: 'backups/synthetic/demo-snapshot-001.bin',
      checksumSha256: hex64('backup-payload-synth'),
      recordedChecksumSha256: hex64('backup-payload-synth'),
      sizeBytes: 4096,
      restoreEvidenceRef: 'restore-evidence-synth-001',
      restoreVerified: true,
      rehearsedAt: new Date(nowMs - 3600_000).toISOString(),
      maxRehearsalAgeHours: 24,
    },
    review: { verdict: 'APPROVE', reviewer: 'reviewer-synth-ind-1', author: 'author-synth-1', reviewedPlanSha256: '', evidenceRef: 'review-evidence-synth-001' },
    rollback: { rollbackSteps: ['pause synthetic demo writer via owner switch', 'restore pre-change snapshot through owner API', 'verify owner audit chain head continuity'], rollbackPointVerified: true, ownerSignoffRef: 'signoff-evidence-synth-001' },
  };
  return rebind(m);
}

function writeRaw(raw) {
  const p = nextTmpFile();
  writeFileSync(p, raw);
  return p;
}

function runManifestCli(input, extraArgs = []) {
  const p = typeof input === 'string' || Buffer.isBuffer(input) ? writeRaw(input) : writeRaw(JSON.stringify(input));
  const r = runCli(['--verify', '--manifest', p, ...extraArgs]);
  let parsed = null;
  try { parsed = JSON.parse((r.out || '').trim() || (r.err || '').trim()); } catch { parsed = null; }
  return { ...r, parsed };
}

const runPure = (m, opts = {}) => evaluateCopyRemovalGate(m, opts);

// ------------------------------------------------------------------ positive / design tests

test('exports all eight Q-719 gates as a data-driven constant with required evidence and pass condition', () => {
  assert.deepEqual(GATE_CHECKLIST.map((g) => g.id), EXPECTED_GATE_IDS);
  for (const g of GATE_CHECKLIST) {
    assert.equal(typeof g.requirement, 'string');
    assert.ok(g.requirement.length > 10);
    assert.ok(Array.isArray(g.requiredEvidence) && g.requiredEvidence.length >= 1);
    assert.equal(typeof g.passCondition, 'string');
    assert.ok(g.passCondition.length > 10);
  }
  assert.deepEqual(REQUIRED_SCAN_SURFACES, ['app-code', 'routes', 'config', 'jobs']);
});

test('happy path: synthetic all-gates-pass manifest evaluates exitCode 0 with zero failed gates', () => {
  const now = Date.now();
  const m = makeValidManifest(now);
  const r = runPure(m, { now: () => now });
  assert.equal(r.ok, true);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(Object.keys(r.gates).sort(), [...EXPECTED_GATE_IDS].sort());
  for (const id of EXPECTED_GATE_IDS) { assert.equal(r.gates[id].ok, true); assert.deepEqual(r.gates[id].reasons, []); }

  const mForCli = makeValidManifest();
  const cli = runManifestCli(mForCli);
  assert.equal(cli.code, 0);
  assert.equal(cli.err, '');
  assert.equal(cli.parsed.ok, true);
  assert.deepEqual(cli.parsed.failed, []);
  assert.equal(cli.parsed.planSha256, mForCli.planSha256);
  assert.equal(cli.parsed.targetId, mForCli.targetId);
  assert.equal(cli.parsed.environment, mForCli.environment);
  assert.equal(cli.parsed.inherentLimit, INHERENT_LIMIT_NOTE);
  assert.equal(typeof cli.parsed.inherentLimit, 'string');
});

test('APPROVED review verdict and NON_PRODUCTION environmentClass with syntheticDataOnly true also pass', () => {
  const now = Date.now();
  const m = makeValidManifest(now);
  m.review.verdict = 'APPROVED';
  m.environmentClass = 'NON_PRODUCTION';
  m.environment = 'staging-synthetic';
  rebind(m);
  assert.equal(runPure(m, { now: () => now }).exitCode, 0);
});

test('every allowlisted non-production environment passes and ambient NODE_ENV override is ignored', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    for (const env of NON_PROD_ENVIRONMENTS) {
      const now = Date.now();
      const m = makeValidManifest(now);
      m.environment = env;
      rebind(m);
      assert.equal(runPure(m, { now: () => now }).exitCode, 0, env);
    }
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prev;
  }
});

test('computePlanDigest is canonical across key order and excludes only review and planSha256', () => {
  const m = makeValidManifest();
  const d1 = computePlanDigest(m);
  assert.match(d1, /^[0-9a-f]{64}$/);
  const m2 = JSON.parse(JSON.stringify(m));
  m2.review.reviewedPlanSha256 = hex64('different-review-value');
  m2.planSha256 = hex64('different-plan-pin');
  assert.equal(computePlanDigest(m2), d1);
  // different insertion order of keys on a nested object produces identical digest
  const b = m.backup;
  m2.backup = { rehearsedAt: b.rehearsedAt, sizeBytes: b.sizeBytes, maxRehearsalAgeHours: b.maxRehearsalAgeHours, restoreVerified: b.restoreVerified, restoreEvidenceRef: b.restoreEvidenceRef, recordedChecksumSha256: b.recordedChecksumSha256, checksumSha256: b.checksumSha256, ref: b.ref };
  assert.equal(computePlanDigest(m2), d1);
});

test('--print-checklist emits the gate constant and demo reset design as JSON', () => {
  const r = runCli(['--print-checklist']);
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  const j = JSON.parse(r.out);
  assert.deepEqual(j.gates, GATE_CHECKLIST);
  assert.deepEqual(j.demoResetDesign, DEMO_RESET_DESIGN);
  assert.equal(j.demoResetDesign.executionPerformedByThisTool, false);
});

test('--print-reset-design emits human-readable design steps covering all required controls', () => {
  const r = runCli(['--print-reset-design']);
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  for (const s of DEMO_RESET_DESIGN.steps) assert.ok(r.out.includes(s.id), s.id);
  for (const needle of ['SYNTHETIC_DEMO', '--allow-tenant', 'checksum', 'audit', 'rollback', 'wildcard', 'production']) {
    assert.ok(r.out.toLowerCase().includes(needle.toLowerCase()), needle);
  }
  assert.equal(typeof renderResetDesignText(), 'string');
  assert.equal(DEMO_RESET_DESIGN.tenantScope.wildcardsForbidden, true);
});

// ------------------------------------------------------------------ 40+ negative / mutation cases

const CASE = (name, mutate, expectCode, gate, reason) => ({ name, mutate, expectCode, gate, reason });

const NEGATIVE_CASES = [
  CASE('production environment', (m) => { m.environment = 'production'; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_NOT_ALLOWLISTED'),
  CASE('prod environment shorthand', (m) => { m.environment = 'prod'; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_NOT_ALLOWLISTED'),
  CASE('live environment', (m) => { m.environment = 'live'; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_NOT_ALLOWLISTED'),
  CASE('pilot environment', (m) => { m.environment = 'pilot'; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_NOT_ALLOWLISTED'),
  CASE('empty environment string', (m) => { m.environment = ''; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_NOT_ALLOWLISTED'),
  CASE('undeclared environment label', (m) => { m.environment = 'undeclared'; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_NOT_ALLOWLISTED'),
  CASE('missing environment key fails schema closed', (m) => { delete m.environment; }, 2),
  CASE('syntheticDataOnly false on NON_PRODUCTION class is excluded until separate approval', (m) => { m.environmentClass = 'NON_PRODUCTION'; m.syntheticDataOnly = false; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'SYNTHETIC_DATA_REQUIRED'),
  CASE('regulatedDataPresent true hard refuse', (m) => { m.regulatedDataPresent = true; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'REGULATED_DATA_REFUSED'),
  CASE('environmentClass invalid value', (m) => { m.environmentClass = 'DEV_LIKE'; }, 1, 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT', 'ENV_CLASS_INVALID'),
  CASE('manifest execute true unsafe request', (m) => { m.execute = true; }, 2, null, 'UNSAFE_EXECUTION_REQUEST'),
  CASE('manifest allowDeletion true unsafe request', (m) => { m.allowDeletion = true; }, 2, null, 'UNSAFE_EXECUTION_REQUEST'),
  CASE('manifest mode not verify', (m) => { m.mode = 'execute'; }, 2, null, 'UNSAFE_EXECUTION_REQUEST'),
  CASE('owner cutover verified false', (m) => { m.ownerCutover.verified = false; }, 1, 'OWNER_CUTOVER_DONE', 'OWNER_CUTOVER_UNVERIFIED'),
  CASE('owner cutover missing evidence ref', (m) => { m.ownerCutover.evidenceRef = ''; }, 1, 'OWNER_CUTOVER_DONE', 'OWNER_CUTOVER_EVIDENCE_MISSING'),
  CASE('tenant count mismatch on 1 of 5 tenants', (m) => { m.tenants['syn-t3'].target.count += 1; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_COUNT_MISMATCH'),
  CASE('tenant hash mismatch on 1 of 5 tenants', (m) => { m.tenants['syn-t2'].target.sha256 = hex64('other-hash'); }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_HASH_MISMATCH'),
  CASE('missing tenant in map vs expectedTenantIds', (m) => { delete m.tenants['syn-t4']; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_SET_MISMATCH'),
  CASE('extra undocumented tenant in map', (m) => { m.tenants['syn-extra'] = { source: { count: 1, sha256: hex64('x') }, target: { count: 1, sha256: hex64('x') } }; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_SET_MISMATCH'),
  CASE('empty expectedTenantIds', (m) => { m.expectedTenantIds = []; m.tenants = {}; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'EXPECTED_TENANTS_EMPTY'),
  CASE('duplicate expected tenant id entries', (m) => { m.expectedTenantIds = ['syn-t1', 'syn-t1', 'syn-t2', 'syn-t3', 'syn-t4']; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'EXPECTED_TENANT_DUPLICATES'),
  CASE('hash length 63 invalid', (m) => { m.tenants['syn-t1'].source.sha256 = 'a'.repeat(63); }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_HASH_INVALID'),
  CASE('uppercase hash invalid', (m) => { m.tenants['syn-t1'].source.sha256 = m.tenants['syn-t1'].source.sha256.toUpperCase(); }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_HASH_INVALID'),
  CASE('non-hex hash invalid', (m) => { m.tenants['syn-t1'].target.sha256 = 'g'.repeat(64); }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_HASH_INVALID'),
  CASE('negative tenant count', (m) => { m.tenants['syn-t1'].source.count = -1; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_COUNT_INVALID'),
  CASE('fractional tenant count', (m) => { m.tenants['syn-t1'].target.count = 2.5; }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_COUNT_INVALID'),
  CASE('audit chain eventCount and sequence span mismatch (gap)', (m) => { m.auditChain.eventCount = 9; }, 1, 'AUDIT_CHAIN_CONTINUITY', 'AUDIT_SEQUENCE_GAP_OR_COUNT'),
  CASE('audit chain linksMatch false', (m) => { m.auditChain.linksMatch = false; }, 1, 'AUDIT_CHAIN_CONTINUITY', 'AUDIT_LINKS_MISMATCH'),
  CASE('audit chain truncated indicator true', (m) => { m.auditChain.truncated = true; }, 1, 'AUDIT_CHAIN_CONTINUITY', 'AUDIT_TRUNCATED'),
  CASE('audit head hash not hex64', (m) => { m.auditChain.headHash = 'abcd'; }, 1, 'AUDIT_CHAIN_CONTINUITY', 'AUDIT_HEAD_HASH_INVALID'),
  CASE('runtimeReferenceCount 1', (m) => { m.runtimeScan.runtimeReferenceCount = 1; }, 1, 'ZERO_RUNTIME_DEPENDENCY', 'RUNTIME_DEPENDENCY_PRESENT'),
  CASE('missing scanned surface jobs', (m) => { m.runtimeScan.scannedSurfaces = ['app-code', 'routes', 'config']; }, 1, 'ZERO_RUNTIME_DEPENDENCY', 'SCAN_SURFACES_INCOMPLETE'),
  CASE('backup ref empty', (m) => { m.backup.ref = ''; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_REF_UNSAFE'),
  CASE('backup ref containing @ credentials marker', (m) => { m.backup.ref = 'backups/user:pw@host/snap.bin'; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_REF_UNSAFE'),
  CASE('backup checksum mismatch vs recorded', (m) => { m.backup.checksumSha256 = hex64('tampered-backup'); }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_CHECKSUM_MISMATCH'),
  CASE('backup sizeBytes zero', (m) => { m.backup.sizeBytes = 0; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_SIZE_INVALID'),
  CASE('restore rehearsal restoreVerified false', (m) => { m.backup.restoreVerified = false; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'RESTORE_NOT_VERIFIED'),
  CASE('missing independent review evidence ref', (m) => { m.review.evidenceRef = ''; }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_EVIDENCE_MISSING'),
  CASE('self-review reviewer equals author', (m) => { m.review.reviewer = m.review.author; }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_SELF_REVIEW'),
  CASE('review verdict CHANGES_REQUESTED', (m) => { m.review.verdict = 'CHANGES_REQUESTED'; }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_VERDICT_NOT_APPROVE'),
  CASE('reviewedPlanSha256 mismatch with valid-looking hex', (m) => { m.review.reviewedPlanSha256 = m.review.reviewedPlanSha256 === hex64('a') ? hex64('b') : hex64('a'); }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_PLAN_DIGEST_MISMATCH'),
  CASE('missing rollback steps (empty array)', (m) => { m.rollback.rollbackSteps = []; }, 1, 'ROLLBACK_PLAN', 'ROLLBACK_STEPS_INVALID'),
  CASE('rollbackPointVerified false', (m) => { m.rollback.rollbackPointVerified = false; }, 1, 'ROLLBACK_PLAN', 'ROLLBACK_POINT_UNVERIFIED'),
  CASE('rollback ownerSignoffRef empty', (m) => { m.rollback.ownerSignoffRef = ''; }, 1, 'ROLLBACK_PLAN', 'ROLLBACK_SIGNOFF_MISSING'),
  CASE('unknown extra manifest top-level key', (m) => { m.extraNote = 'synthetic extra'; }, 2, null, 'MANIFEST_SCHEMA_INVALID'),
  CASE('unknown nested key in backup object', (m) => { m.backup.extraFlag = true; }, 2, null, 'MANIFEST_SCHEMA_INVALID'),
  CASE('IR1 self-review case-only difference author kimi reviewer Kimi', (m) => { m.review.author = 'kimi'; m.review.reviewer = 'Kimi'; }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_SELF_REVIEW'),
  CASE('IR1 self-review zero-width char appended to reviewer', (m) => { m.review.author = 'kimi'; m.review.reviewer = 'kimi\u200B'; }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_PARTIES_INVALID'),
  CASE('IR1 review author contains non-ASCII lookalike letter', (m) => { m.review.author = 'rev\u0430iewer'; m.review.reviewer = 'reviewer'; }, 1, 'INDEPENDENT_REVIEW', 'REVIEW_PARTIES_INVALID'),
  CASE('IR2 rehearsal age bound above code ceiling (9999 hours)', (m) => { m.backup.maxRehearsalAgeHours = 9999; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'REHEARSAL_AGE_BOUND_INVALID'),
  CASE('IR2 rehearsal age bound huge 1e12', (m) => { m.backup.maxRehearsalAgeHours = 1e12; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'REHEARSAL_AGE_BOUND_INVALID'),
  CASE('IR3 targetId missing fails schema closed', (m) => { delete m.targetId; }, 2, null, 'MANIFEST_SCHEMA_INVALID'),
  CASE('IR3 targetId empty string refused', (m) => { m.targetId = ''; }, 1, 'INDEPENDENT_REVIEW', 'TARGET_ID_INVALID'),
  CASE('IR3 targetId with traversal or whitespace refused', (m) => { m.targetId = 'table with spaces..bad'; }, 1, 'INDEPENDENT_REVIEW', 'TARGET_ID_INVALID'),
  CASE('IR4 non-ISO local string timestamp for rehearsal refused', (m) => { m.backup.rehearsedAt = 'Wed Dec 30 2026 03:00:00'; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'REHEARSAL_TIMESTAMP_INVALID'),
  CASE('IR4 non-ISO non-ms or offset timestamp for rehearsal refused', (m) => { m.backup.rehearsedAt = '2027-05-31T23:00:00Z'; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'REHEARSAL_TIMESTAMP_INVALID'),
  CASE('IR4 non-ISO scan timestamp refused', (m) => { m.runtimeScan.scannedAt = 'May 31, 2027 23:59:00 UTC'; }, 1, 'ZERO_RUNTIME_DEPENDENCY', 'SCAN_TIMESTAMP_INVALID'),
  CASE('lower: all tenant counts zero refused (nothing to remove)', (m) => { for (const k of Object.keys(m.tenants)) { m.tenants[k].source.count = 0; m.tenants[k].target.count = 0; m.tenants[k].source.sha256 = m.tenants[k].target.sha256 = hex64('empty-hash-zero'); } }, 1, 'PER_TENANT_COUNTS_AND_HASHES', 'TENANT_COUNTS_ALL_ZERO'),
  CASE('lower: whitespace-only rollback step refused', (m) => { m.rollback.rollbackSteps = ['   ', '\t  ']; }, 1, 'ROLLBACK_PLAN', 'ROLLBACK_STEPS_INVALID'),
  CASE('lower: backup ref a/../../x without backups prefix refused', (m) => { m.backup.ref = 'a/../../x'; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_REF_UNSAFE'),
  CASE('lower: backup ref path traversal segment under backups refused', (m) => { m.backup.ref = 'backups/a/../../x'; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_REF_UNSAFE'),
  CASE('lower: backup ref hidden dot segment under backups refused', (m) => { m.backup.ref = 'backups/.hidden/snap.bin'; }, 1, 'RESTORABLE_BACKUP_AND_REHEARSAL', 'BACKUP_REF_UNSAFE'),
];

assert.ok(NEGATIVE_CASES.length >= 40, `expected at least 40 named negative cases, got ${NEGATIVE_CASES.length}`);
test('negative table size meets at least 18 mutation cases requirement', () => { assert.ok(NEGATIVE_CASES.length >= 18); });

for (const c of NEGATIVE_CASES) {
  test(`negative: refuses ${c.name}`, () => {
    const m = makeValidManifest();
    c.mutate(m);
    // Rebind legitimate non-tamper fixture mutations so plan binding itself is not what fails (tamper is tested separately below).
    if (c.expectCode === 1 && c.gate !== 'INDEPENDENT_REVIEW') rebind(m);
    const r = runManifestCli(m);
    assert.equal(r.code, c.expectCode, `name=${c.name} err=${r.err} out=${r.out}`);
    if (c.expectCode === 1) {
      assert.ok(Array.isArray(r.parsed.failed));
      const entry = r.parsed.failed.find((f) => f.gate === c.gate);
      assert.ok(entry, `expected gate ${c.gate} in failed list ${JSON.stringify(r.parsed.failed)}`);
      if (c.reason) assert.ok(entry.reasons.includes(c.reason), `expected reason ${c.reason} in ${JSON.stringify(entry.reasons)}`);
      assert.equal(r.parsed.ok, false);
    } else {
      if (c.reason) assert.equal(r.parsed.error, c.reason);
      else assert.equal(typeof r.parsed.error, 'string');
      assert.equal(r.parsed.ok, false);
    }
  });
}

// Env-declaration cross-check (positive match and negative mismatch) and tamper binding

test('matching --env-declaration passes and mismatched --env-declaration fails ENV_DECLARATION_MISMATCH', () => {
  const m = makeValidManifest();
  const declPath = writeRaw(JSON.stringify({ environment: m.environment, environmentClass: m.environmentClass, syntheticDataOnly: m.syntheticDataOnly, regulatedDataPresent: m.regulatedDataPresent }));
  const okCli = runManifestCli(m, ['--env-declaration', declPath]);
  assert.equal(okCli.code, 0, okCli.err);
  const mismatchPath = writeRaw(JSON.stringify({ environment: 'sandbox', environmentClass: m.environmentClass, syntheticDataOnly: true, regulatedDataPresent: false }));
  const badCli = runManifestCli(m, ['--env-declaration', mismatchPath]);
  assert.equal(badCli.code, 1);
  const entry = badCli.parsed.failed.find((f) => f.gate === 'SYNTHETIC_NON_PRODUCTION_ENVIRONMENT');
  assert.ok(entry && entry.reasons.includes('ENV_DECLARATION_MISMATCH'));
});

test('env-declaration invalid schema returns exit 2 with stable code', () => {
  const m = makeValidManifest();
  const badPath = writeRaw(JSON.stringify({ environment: 'prod' }));
  const r = runManifestCli(m, ['--env-declaration', badPath]);
  assert.equal(r.code, 2);
  assert.equal(r.parsed.error, 'ENV_DECLARATION_INVALID');
});

test('post-review tamper with matching source and target count still fails ONLY INDEPENDENT_REVIEW', () => {
  const now = Date.now();
  const m = makeValidManifest(now);
  const before = runPure(m, { now: () => now });
  assert.equal(before.exitCode, 0);
  // Change a count identically on source and target so counts still match each other and stay valid non-negative integers
  m.tenants['syn-t1'].source.count = 777;
  m.tenants['syn-t1'].target.count = 777;
  const afterTamper = runPure(m, { now: () => now });
  assert.equal(afterTamper.exitCode, 1);
  assert.equal(afterTamper.gates.PER_TENANT_COUNTS_AND_HASHES.ok, true);
  assert.equal(afterTamper.gates.INDEPENDENT_REVIEW.ok, false);
  assert.deepEqual(afterTamper.failed.map((f) => f.gate), ['INDEPENDENT_REVIEW']);
  assert.ok(afterTamper.gates.INDEPENDENT_REVIEW.reasons.includes('REVIEW_PLAN_DIGEST_MISMATCH'));
  // Also manifest.planSha256 pin edit alone is caught
  const m2 = makeValidManifest(now);
  m2.planSha256 = hex64('forged-plan-pin');
  assert.equal(runPure(m2, { now: () => now }).gates.INDEPENDENT_REVIEW.ok, false);
});

// Exact boundaries with injected clock via pure function

test('rehearsal age exact boundary: bound-1 ms and exact bound pass, bound+1 ms fails', () => {
  const now = Date.UTC(2027, 5, 1, 0, 0, 0);
  for (const [delta, ok] of [[-1, true], [0, true], [1, false]]) {
    const m = makeValidManifest(now);
    const maxAgeMs = m.backup.maxRehearsalAgeHours * 3600_000;
    m.backup.rehearsedAt = new Date(now - maxAgeMs - delta).toISOString();
    rebind(m);
    const r = runPure(m, { now: () => now });
    assert.equal(r.gates.RESTORABLE_BACKUP_AND_REHEARSAL.ok, ok, `delta=${delta}`);
    assert.equal(r.exitCode, ok ? 0 : 1);
    if (!ok) assert.ok(r.gates.RESTORABLE_BACKUP_AND_REHEARSAL.reasons.includes('REHEARSAL_TOO_OLD'));
  }
});

test('rehearsal timestamp strictly in the future is refused even with clock offset +1 ms', () => {
  const now = Date.UTC(2027, 5, 1, 0, 0, 0);
  const m = makeValidManifest(now);
  m.backup.rehearsedAt = new Date(now + 1).toISOString();
  rebind(m);
  const r = runPure(m, { now: () => now });
  assert.equal(r.gates.RESTORABLE_BACKUP_AND_REHEARSAL.ok, false);
  assert.ok(r.gates.RESTORABLE_BACKUP_AND_REHEARSAL.reasons.includes('REHEARSAL_IN_FUTURE'));
});

test('scan freshness boundary: exact MAX_SCAN_AGE_HOURS passes, +1 ms older fails, future fails', () => {
  const now = Date.UTC(2027, 5, 1, 0, 0, 0);
  const maxMs = MAX_SCAN_AGE_HOURS * 3600_000;
  for (const [offsetMs, ok] of [[-maxMs, true], [-maxMs - 1, false], [1, false]]) {
    const m = makeValidManifest(now);
    m.runtimeScan.scannedAt = new Date(now + offsetMs).toISOString();
    rebind(m);
    const r = runPure(m, { now: () => now });
    assert.equal(r.gates.ZERO_RUNTIME_DEPENDENCY.ok, ok, `scan offset=${offsetMs}`);
  }
  assert.equal(runPure(mWithFutureScan(now), { now: () => now }).gates.ZERO_RUNTIME_DEPENDENCY.ok, false);
});

function mWithFutureScan(now) {
  const m = makeValidManifest(now);
  m.runtimeScan.scannedAt = new Date(now + 1).toISOString();
  return rebind(m);
}

// Prototype pollution, hostile values, malformed files and size boundaries

test('raw JSON string with own __proto__ key is rejected and prototype remains unpolluted', () => {
  const base = JSON.stringify(makeValidManifest());
  const polluted = base.replace('"schemaVersion":1,', '"schemaVersion":1,"__proto__":{"pollutedCanary":"yes"},');
  assert.ok(polluted.includes('"__proto__"'));
  const r = runManifestCli(polluted);
  assert.equal(r.code, 2);
  assert.equal(r.parsed.error, 'MANIFEST_SCHEMA_INVALID');
  assert.equal({}.pollutedCanary, undefined);
  assert.equal({}.polluted, undefined);
});

test('raw JSON string with constructor and prototype keys in nested object is rejected', () => {
  for (const badKey of ['constructor', 'prototype']) {
    const base = JSON.stringify(makeValidManifest());
    const polluted = base.replace('"ownerCutover":{', `"ownerCutover":{"${badKey}":1,`);
    const r = runManifestCli(polluted);
    assert.equal(r.code, 2);
    assert.equal(r.parsed.error, 'MANIFEST_SCHEMA_INVALID');
  }
});

test('evaluateCopyRemovalGate never throws raw on hostile Proxy/getter/non-finite/NaN inputs and returns exitCode 2', () => {
  const throwingProxy = new Proxy({}, { get() { throw new Error('getter boom'); }, ownKeys() { throw new Error('keys boom'); } });
  assert.doesNotThrow(() => evaluateCopyRemovalGate(throwingProxy));
  assert.equal(evaluateCopyRemovalGate(throwingProxy).exitCode, 2);
  assert.doesNotThrow(() => evaluateCopyRemovalGate(null));
  assert.equal(evaluateCopyRemovalGate(null).exitCode, 2);
  assert.doesNotThrow(() => evaluateCopyRemovalGate([]));
  assert.equal(evaluateCopyRemovalGate([]).exitCode, 2);
  const getterObj = { schemaVersion: 1 };
  Object.defineProperty(getterObj, 'mode', { get() { return 'verify'; }, enumerable: true });
  assert.equal(evaluateCopyRemovalGate(getterObj).exitCode, 2);
  // JSON number overflow 1e999 -> Infinity in parsed JSON
  const infRaw = JSON.stringify(makeValidManifest()).replace('"sizeBytes":4096', '"sizeBytes":1e999');
  assert.equal(runManifestCli(infRaw).code, 2);
});

test('manifest size boundary: exact 1 MiB padded JSON passes, 1 MiB + 1 byte refused with exit 2 MANIFEST_TOO_LARGE', () => {
  const m = makeValidManifest();
  const compact = JSON.stringify(m);
  const pad = MAX_MANIFEST_BYTES - Buffer.byteLength(compact, 'utf8');
  assert.ok(pad > 0);
  const exact = compact + ' '.repeat(pad);
  assert.equal(Buffer.byteLength(exact, 'utf8'), MAX_MANIFEST_BYTES);
  const ok = runManifestCli(exact);
  assert.equal(ok.code, 0, ok.err);
  const over = runManifestCli(exact + ' ');
  assert.equal(over.code, 2);
  assert.equal(over.parsed.error, 'MANIFEST_TOO_LARGE');
});

test('invalid UTF-8 bytes and garbled JSON are refused with exit 2 without echoing raw content', () => {
  const badUtf8 = Buffer.concat([Buffer.from('{"a":"', 'utf8'), Buffer.from([0xff, 0xfe]), Buffer.from('"}', 'utf8')]);
  assert.equal(runManifestCli(badUtf8).code, 2);
  assert.equal(runManifestCli('{not-json').code, 2);
  assert.equal(runManifestCli('').code, 2);
});

// Canary non-leak across stdout and stderr on both exit 1 and exit 2 paths

test('canary strings embedded in manifest fields never appear on stdout or stderr', () => {
  const canary = 'CANARY_SYNTH_VALUE_9a7b6c5d';
  const injectors = [
    (m) => { m.environment = canary; },
    (m) => { m.backup.ref = canary + '@host/path'; },
    (m) => { m.backup.checksumSha256 = canary; },
    (m) => { m.review.reviewer = canary; m.review.author = canary; },
    (m) => { m.rollback.rollbackSteps = [canary, canary]; },
    (m) => { m.tenants[canary] = m.tenants['syn-t5']; delete m.tenants['syn-t5']; },
    (m) => { m.ownerCutover.evidenceRef = canary; m.review.evidenceRef = canary; },
    (m) => { m.unknownField = canary; },
    (m) => { m.mode = canary; },
  ];
  for (const inject of injectors) {
    const m = makeValidManifest();
    inject(m);
    const r = runManifestCli(m);
    assert.ok(r.code === 1 || r.code === 2);
    assert.ok(!r.out.includes(canary), `canary leaked on stdout: ${r.out}`);
    assert.ok(!r.err.includes(canary), `canary leaked on stderr: ${r.err}`);
    assert.ok(!`${r.out}${r.err}`.includes('Error:'), 'no stack trace / error message leak');
  }
  // Malformed raw JSON containing canary and oversize file containing canary
  const badJson = runManifestCli(`{"environment":"${canary}", broken`);
  assert.equal(badJson.code, 2);
  assert.ok(!`${badJson.out}${badJson.err}`.includes(canary));
  const bigPath = writeRaw(`{"pad":"${canary}${'x'.repeat(MAX_MANIFEST_BYTES)}"}`);
  const big = runCli(['--verify', '--manifest', bigPath]);
  assert.equal(big.code, 2);
  assert.ok(!`${big.out}${big.err}`.includes(canary));
});


test('IR2 code ceiling and manifest bound both enforced: exact MAX_REHEARSAL_AGE_HOURS boundary at fixed clock', () => {
  assert.equal(MAX_REHEARSAL_AGE_HOURS, 168);
  const now = Date.UTC(2027, 5, 10, 12, 0, 0);
  const m1 = makeValidManifest(now);
  m1.backup.maxRehearsalAgeHours = MAX_REHEARSAL_AGE_HOURS;
  m1.backup.rehearsedAt = new Date(now - MAX_REHEARSAL_AGE_HOURS * 3600_000).toISOString();
  rebind(m1);
  assert.equal(runPure(m1, { now: () => now }).gates.RESTORABLE_BACKUP_AND_REHEARSAL.ok, true);
  m1.backup.rehearsedAt = new Date(now - MAX_REHEARSAL_AGE_HOURS * 3600_000 - 1).toISOString();
  rebind(m1);
  const old = runPure(m1, { now: () => now });
  assert.equal(old.gates.RESTORABLE_BACKUP_AND_REHEARSAL.ok, false);
  assert.ok(old.gates.RESTORABLE_BACKUP_AND_REHEARSAL.reasons.includes('REHEARSAL_TOO_OLD'));
});

test('IR3 targetId is inside canonical digest: post-review targetId swap fails review binding and CLI output names target and planSha256', () => {
  const now = Date.now();
  const m = makeValidManifest(now);
  const ok = runPure(m, { now: () => now });
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.planSha256, m.planSha256);
  assert.equal(ok.targetId, m.targetId);
  assert.equal(ok.environment, m.environment);
  m.targetId = 'marketplace.other_table_v2'; // changed after review WITHOUT rebinding review digest
  const after = runPure(m, { now: () => now });
  assert.equal(after.exitCode, 1);
  assert.equal(after.gates.INDEPENDENT_REVIEW.ok, false);
  assert.ok(after.gates.INDEPENDENT_REVIEW.reasons.includes('REVIEW_PLAN_DIGEST_MISMATCH'));

  const cliOk = runManifestCli(makeValidManifest(now));
  assert.equal(cliOk.code, 0);
  assert.equal(cliOk.parsed.targetId, 'marketplace.obsolete_copy_synth_v1');
  assert.match(cliOk.parsed.planSha256, /^[0-9a-f]{64}$/);
  assert.equal(cliOk.parsed.environment, 'test');
});

test('canary non-leak on output target/environment fields when invalid chars injected', () => {
  const canary = 'CANARY_TARGET_123xyz';
  const m = makeValidManifest();
  m.targetId = canary + ' has spaces';
  m.environment = canary;
  const r = runManifestCli(m);
  assert.ok(r.code === 1 || r.code === 2);
  assert.ok(!`${r.out}${r.err}`.includes(canary));
  if (r.code === 1) {
    assert.equal(r.parsed.targetId, null);
    assert.equal(r.parsed.environment, null);
  }
});

test('inherent limit note is documented in CLI help, --print-checklist and verify output', () => {
  assert.ok(runCli(['--help']).out.includes(INHERENT_LIMIT_NOTE));
  const pc = JSON.parse(runCli(['--print-checklist']).out);
  assert.equal(pc.inherentLimit, INHERENT_LIMIT_NOTE);
  const vr = runManifestCli(makeValidManifest());
  assert.equal(vr.parsed.inherentLimit, INHERENT_LIMIT_NOTE);
});

// Exact canonical fixture sanity: existing boundary tests use canonical ISO strings from toISOString()

// CLI usage surface

test('CLI help, no args, unknown flags, execution flags, duplicate/missing values and mixed modes return expected exit codes', () => {
  const help = runCli(['--help']);
  assert.equal(help.code, 0);
  assert.ok(help.out.includes('--verify') && help.out.includes('--print-checklist') && help.out.includes('--print-reset-design'));
  assert.equal(help.err, '');
  for (const argv of [
    [], ['--execute'], ['--allow-deletion'], ['--now', '2027-01-01T00:00:00.000Z'], ['--verify'],
    ['--verify', '--manifest'], ['--verify', '--manifest', nextTmpFile()], // nonexistent manifest file
    ['--verify', '--manifest', writeRaw(JSON.stringify(makeValidManifest())), '--manifest', writeRaw(JSON.stringify(makeValidManifest()))],
    ['--print-checklist', '--verify', '--manifest', writeRaw(JSON.stringify(makeValidManifest()))],
    ['--print-checklist', '--print-reset-design'], ['--print-checklist', 'extra'], ['--verify', '--manifest=foo.json'],
  ]) {
    const r = runCli(argv);
    assert.equal(r.code, 2, `argv=${JSON.stringify(argv)}`);
    assert.ok(!`${r.out}${r.err}`.includes('Error:'), `stack text leaked for ${JSON.stringify(argv)}`);
  }
});

test('static source self-check: gate script contains no process execution, deletion, SQL write or shell tokens', () => {
  const src = readFileSync(SCRIPT_PATH, 'utf8');
  for (const token of [
    'child_process', 'execSync', 'execFile', 'spawnSync', 'spawn(', 'rmSync', 'unlinkSync', 'fs.rm', 'rmdirSync',
    'DROP ', 'DROP\n', 'DELETE FROM', 'TRUNCATE ', 'drop table', 'docker', 'psql', 'CREATE TABLE', 'ALTER TABLE',
  ]) {
    assert.ok(!src.includes(token), `forbidden token in gate script: ${token}`);
  }
  // also verify read-only fs usage: reads present, no write calls
  assert.ok(src.includes('readFileSync'));
  for (const w of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'copyFileSync']) assert.ok(!src.includes(w), `write token in gate script: ${w}`);
});
