// P12-30-C static guard tests (node --test scripts/check-audit-chain-producers.test.mjs; offline, no database, no network).
// Red controls prove each shared rule fires through the SAME guard the CI script runs; the real-tree run must be clean on the pinned platform
// (Marketplace has 0 checkpoint writes / seal calls; the only platform hits allowed are the owner-resident paths of OWNER_PATHS).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSharedGuard, scanRoots, runRealGuard, OWNER_PATHS } from './check-audit-chain-producers.mjs';

const file = (path, content) => ({ path, content });
const rules = (vs) => vs.map((v) => v.rule).sort();

test('shared rule C1_CHECKPOINT_DELEGATE_WRITE: a Marketplace producer calling any auditChainCheckpoint write delegate is flagged', async () => {
  const guard = await loadSharedGuard();
  for (const method of ['create', 'createMany', 'upsert', 'update', 'updateMany', 'delete', 'deleteMany']) {
    const vs = guard.scanAuditChainGuard([file('ops/new-writer.ts', `await prisma.auditChainCheckpoint.${method}({ data: {} });`)]);
    assert.deepEqual(rules(vs), ['C1_CHECKPOINT_DELEGATE_WRITE'], method);
    assert.equal(vs[0].file, 'ops/new-writer.ts');
    assert.equal(vs[0].line, 1);
  }
});

test('shared rule C2_RAW_CHECKPOINT_WRITE: raw DML on "AuditChainCheckpoint" outside migrations/seeds/tests is flagged', async () => {
  const guard = await loadSharedGuard();
  for (const sql of ['INSERT INTO "AuditChainCheckpoint" ("id") VALUES ($1)', 'UPDATE "AuditChainCheckpoint" SET "seq" = 1', 'DELETE FROM "AuditChainCheckpoint" WHERE 1 = 0']) {
    const vs = guard.scanAuditChainGuard([file('ops/new-writer.ts', `await prisma.$executeRawUnsafe(\`${sql}\`);`)]);
    assert.deepEqual(rules(vs), ['C2_RAW_CHECKPOINT_WRITE'], sql);
  }
});

test('shared rule C3_SEAL_CALL_IN_PRODUCER: calling seal on an audit/integrity/chain receiver or sealAudit directly is flagged', async () => {
  const guard = await loadSharedGuard();
  for (const line of ["await this.integrity.seal('u1');", "await this.svc.auditChain.seal('u1');", "await auditChain.sealAudit(store, 'kiorly', {});"]) {
    const vs = guard.scanAuditChainGuard([file('ops/new-writer.ts', line)]);
    assert.deepEqual(rules(vs), ['C3_SEAL_CALL_IN_PRODUCER'], line);
  }
});

test('a clean producer file (audit row create, reads, an unrelated .seal on a non-audit receiver) is not flagged', async () => {
  const guard = await loadSharedGuard();
  const vs = guard.scanAuditChainGuard([
    file('ops/clean.ts', "await prisma.auditLog.create({ data: { actor: 'a', action: 'ops.x', resource: 'X' } });\nawait prisma.auditChainCheckpoint.findMany({});\n// auditChainCheckpoint.create in a comment is ignored\nawait pdfDocument.seal();"),
  ]);
  assert.deepEqual(vs, []);
});

test('scanRoots: planted files turn the Marketplace tree and the platform tree red; the owner-resident paths are the ONLY platform exemption', async () => {
  const guard = await loadSharedGuard();
  const root = mkdtempSync(join(tmpdir(), 'p12-30-c-guard-'));
  try {
    const own = join(root, 'own'); const plat = join(root, 'platform');
    mkdirSync(join(own, 'ops'), { recursive: true }); mkdirSync(join(plat, 'ops'), { recursive: true }); mkdirSync(join(plat, 'outbox', 'audit-chain'), { recursive: true }); mkdirSync(join(plat, 'comms'), { recursive: true });
    writeFileSync(join(own, 'ops', 'clean.ts'), 'export const x = 1;\n');
    // platform: a non-owner SHARED controller that (wrongly) seals, plus the owner chain modules that legitimately seal / write checkpoints
    writeFileSync(join(plat, 'comms', 'comms-admin.controller.ts'), "export class X { run() { return this.svc.auditChain.seal('u'); } }\n");
    writeFileSync(join(plat, 'outbox', 'audit-chain', 'audit-chain-owner.ts'), "export class AuditChainOwner { x() { return this.owner.seal('kiorly'); } }\n");
    writeFileSync(join(plat, 'comms', 'comms-audit.ts'), "export class CommsAuditChain { seal() { return this.chainOwner.seal({}); } }\n");
    writeFileSync(join(plat, 'ops', 'audit-integrity.service.ts'), "export class AuditIntegrityService { seal() { return this.chainOwner.seal({}); } }\n");
    let r = scanRoots(own, plat, guard);
    assert.deepEqual(r.marketplace, []);
    assert.deepEqual(r.violations.map((v) => `${v.tree} ${v.rule} ${v.file}`), ['platform C3_SEAL_CALL_IN_PRODUCER comms/comms-admin.controller.ts']);
    assert.equal(OWNER_PATHS.test('outbox/audit-chain/audit-chain-owner.ts'), true);
    assert.equal(OWNER_PATHS.test('comms/comms-audit.ts'), true);
    assert.equal(OWNER_PATHS.test('ops/audit-integrity.service.ts'), true);
    assert.equal(OWNER_PATHS.test('comms/comms-admin.controller.ts'), false);
    // raw checkpoint DML is NEVER exempted by the owner list
    writeFileSync(join(plat, 'outbox', 'audit-chain', 'raw.ts'), 'await db.$executeRawUnsafe(`DELETE FROM "AuditChainCheckpoint"`);\n');
    r = scanRoots(own, plat, guard);
    assert.ok(r.violations.some((v) => v.tree === 'platform' && v.rule === 'C2_RAW_CHECKPOINT_WRITE' && v.file === 'outbox/audit-chain/raw.ts'));
    rmSync(join(plat, 'outbox', 'audit-chain', 'raw.ts'));
    // a planted Marketplace-own writer turns the producer tree red
    writeFileSync(join(own, 'ops', 'bad.ts'), "await prisma.auditChainCheckpoint.create({ data: {} });\n");
    r = scanRoots(own, plat, guard);
    assert.deepEqual(r.marketplace.map((v) => `${v.rule} ${v.file}`), ['C1_CHECKPOINT_DELEGATE_WRITE ops/bad.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('REAL TREES on the pinned platform: Marketplace src 0 violations and platform src 0 violations outside OWNER_PATHS', async () => {
  const r = await runRealGuard();
  assert.deepEqual(r.violations.map((v) => `${v.tree} ${v.rule} ${v.file}:${v.line} ${v.text}`), []);
});
