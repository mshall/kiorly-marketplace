#!/usr/bin/env node
// P12-30-C static guard: the Marketplace is a PRODUCER of audit events, never a writer of AuditChainCheckpoint and never a chain sealer
// (design AH_C2_P12_30_AUDIT_CHAIN_CHECKPOINT_DESIGN_2026-12-27.md section 4.7 item 4; acceptance A3 "static guard over Marketplace-mounted source: 0 hits").
//
// ONE rule, shared from the pinned @kiorly/platform (`scanAuditChainGuard` / `scanAuditChainGuardDir` of the P12-30-A owner chain module, exported through
// `@kiorly/platform/audit-outbox`), never copied here. The caller fails the build when the list is not empty.
//   C1_CHECKPOINT_DELEGATE_WRITE  auditChainCheckpoint.create|createMany|upsert|update|updateMany|delete|deleteMany
//   C2_RAW_CHECKPOINT_WRITE       raw INSERT INTO / UPDATE / DELETE FROM "AuditChainCheckpoint" outside migrations/seeds/tests
//   C3_SEAL_CALL_IN_PRODUCER      AuditIntegrityService.seal / CommsAuditChain.seal / the engine's sealAudit directly
//
// Two trees are scanned:
//   1. Marketplace-own source `apps/api/src` as a producer root, NO owner exemption: 0 hits expected.
//   2. The mounted platform sources (the pinned @kiorly/platform `src`, resolved through scripts/platform-src.mjs) with ONLY the owner-resident fragments
//      exempted: the owner chain module (outbox/audit-chain/**), the owner-only admin slice (audit-outbox/audit-chain/**), and the two owner-resident
//      writer services + the moved audit-integrity controller. Every other SHARED module the Marketplace mounts must stay clean. Raw checkpoint DML is
//      never exempted (not even in owner paths); only the shared guard's migration/seed/test allowance applies.
//
//   node scripts/check-audit-chain-producers.mjs [--json]
// Exit: 0 clean, 1 violation(s), 2 guard unavailable (platform build or shared guard export missing) - fail closed, never silently pass.
//
// Known limits are the shared guard's own (stated in audit-chain-guard.ts): computed member access (`auditChainCheckpoint['create']`), an alias renamed to
// an unrelated identifier, SQL assembled from string pieces, and an unqualified `.seal(` on a receiver with no audit/integrity/chain word in a file that
// names neither class. Comments are ignored.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const API_DIR = resolve(HERE, '..');
export const REPO_ROOT = resolve(API_DIR, '..', '..');

/** Owner-resident path fragments of the platform `src` tree (relative, POSIX) that legitimately seal or write checkpoints. C2 is never exempted by this list. */
export const OWNER_PATHS = /^(outbox\/audit-chain\/|audit-outbox\/audit-chain\/|ops\/audit-integrity\.service\.ts$|ops\/audit-integrity\.controller\.ts$|comms\/comms-audit\.ts$)/;

/** Resolve the shared guard from the pinned platform package. `@kiorly/platform/audit-outbox` exposes the module as a namespace (`auditOutbox`); accept flat shapes too. Throws when unavailable. */
export async function loadSharedGuard() {
  let mod;
  try {
    mod = await import('@kiorly/platform/audit-outbox');
  } catch (e) {
    throw new Error(`shared guard import failed (@kiorly/platform/audit-outbox): ${(e && e.message) || e}`);
  }
  const ns = (mod && typeof mod.scanAuditChainGuardDir === 'function' ? mod : mod?.auditOutbox) ?? mod?.default?.auditOutbox;
  if (!ns || typeof ns.scanAuditChainGuardDir !== 'function' || typeof ns.scanAuditChainGuard !== 'function') {
    throw new Error('the pinned @kiorly/platform does not export scanAuditChainGuard/scanAuditChainGuardDir (P12-30-A owner chain guard, platform >= 0.80.0): bump the pin');
  }
  return ns;
}

/**
 * Pure-ish scan over two trees. ownDir = Marketplace-own producer source root (no owner exemption); platformSrcDir = the pinned platform `src` tree
 * (owner fragments exempted). Returns the violations of both trees, each tagged with the tree it came from.
 */
export function scanRoots(ownDir, platformSrcDir, guard) {
  if (typeof guard?.scanAuditChainGuardDir !== 'function') throw new Error('scanRoots: the shared scanAuditChainGuardDir is required');
  if (!ownDir || !existsSync(ownDir)) throw new Error(`Marketplace source tree not found: ${ownDir}`);
  if (!platformSrcDir || !existsSync(platformSrcDir)) throw new Error(`@kiorly/platform src not found: ${platformSrcDir}`);
  const own = guard.scanAuditChainGuardDir(ownDir);
  const platform = guard.scanAuditChainGuardDir(platformSrcDir, { owner: OWNER_PATHS });
  return {
    marketplace: own.map((v) => ({ ...v, tree: 'marketplace' })),
    platform: platform.map((v) => ({ ...v, tree: 'platform' })),
    violations: [...own.map((v) => ({ ...v, tree: 'marketplace' })), ...platform.map((v) => ({ ...v, tree: 'platform' }))],
  };
}

/** Real-tree scan: Marketplace-own `apps/api/src` plus the installed @kiorly/platform `src`. */
export async function runRealGuard() {
  const guard = await loadSharedGuard();
  const { platformSrcDir } = await import('../../../scripts/platform-src.mjs');
  const platformDir = platformSrcDir();
  return scanRoots(join(API_DIR, 'src'), platformDir, guard);
}

const fmt = (v) => `${v.tree} ${v.rule} ${v.file}:${v.line} ${v.text}`;

async function main() {
  let result;
  try {
    result = await runRealGuard();
  } catch (e) {
    console.error(`audit-chain producer guard: UNAVAILABLE (fail closed): ${(e && e.message) || e}`);
    process.exit(2);
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ violations: result.violations, marketplace: result.marketplace.length, platform: result.platform.length }, null, 2));
  } else if (result.violations.length) {
    console.error(`audit-chain producer guard: FAILED - ${result.violations.length} violation(s): Marketplace-mounted source must not write AuditChainCheckpoint or seal a chain (P12-30)`);
    for (const v of result.violations) console.error(`  ${fmt(v)}`);
  } else {
    console.log('audit-chain producer guard: OK (marketplace src 0 violations; platform src 0 violations outside the owner-resident paths ' + String(OWNER_PATHS) + ')');
  }
  process.exit(result.violations.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`audit-chain producer guard: UNAVAILABLE (fail closed): ${(e && e.message) || e}`); process.exit(2); });
}
