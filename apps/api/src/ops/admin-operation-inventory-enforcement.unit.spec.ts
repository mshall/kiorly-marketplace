import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { CONTROL_CENTER_EMERGENCY_GATES } from '@kiorly/platform/ops/control-center-emergency-gates';
import type { AdminOperationRecord } from '@kiorly/platform/ops/admin-operation-inventory';
import {
  assertInventoryEmergencyGateParity,
  assertInventoryEnforcementFitness,
  assertInventoryLinkedTestsExist,
  assertInventoryMfaStepUpDeclarations,
  assertInventoryMutationGateConsistency,
  assertInventoryTupleEnforcementEvidence,
  inventoryRouteKey,
} from '@kiorly/platform/ops/admin-operation-inventory-enforcement';

const repoRoot = resolve(__dirname, '../../../..');
const inventoryPath = resolve(repoRoot, 'Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json');
const apiSrc = resolve(__dirname, '..');

function walkTs(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) {
      if (f === 'generated' || f === 'node_modules') return [];
      return walkTs(p);
    }
    return p.endsWith('.controller.ts') ? [p] : [];
  });
}

/** Source-level @StepUp probe for inventory handlers (Nest-free). */
function stepUpDeclaredInSource(op: AdminOperationRecord): boolean | null {
  if (!op.handler) return null;
  const files = walkTs(apiSrc);
  const want = op.controller ? files.filter((f) => f.endsWith(`${controllerFileSuffix(op.controller!)}.ts`) || f.includes(`/${op.controller!.replace(/Controller$/, '').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}.controller.ts`)) : files;
  const candidates = want.length ? want : files;
  for (const file of candidates) {
    const src = readFileSync(file, 'utf8');
    const re = new RegExp(`@[\\s\\S]{0,500}?\\b${op.handler}\\s*\\(`, 'm');
    const m = src.match(re);
    if (m) return /@StepUp\s*\(/.test(m[0]);
  }
  return null;
}

function controllerFileSuffix(controller: string): string {
  const base = controller.replace(/Controller$/, '');
  return `${base.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}.controller`;
}

describe('FINAL-015 inventory → enforcement fitness', () => {
  const doc = JSON.parse(readFileSync(inventoryPath, 'utf8')) as { operations: AdminOperationRecord[] };
  const ops = doc.operations;

  it('normalizes OpenAPI {param} to Nest :param route keys', () => {
    expect(inventoryRouteKey('POST', 'admin/payments/{paymentId}/review/refund')).toBe(
      'POST admin/payments/:paymentId/review/refund',
    );
  });

  it('fixture: emergency-gate claim without live gate is refused', () => {
    const fake: AdminOperationRecord = {
      ...ops[0]!,
      method: 'POST',
      route: 'admin/internal/control-center/does-not-exist/apply',
      mutationEnforcement: 'emergency_gate',
      emergencyGate: { capability: 'elevation', category: 'migration_apply' },
      mfaRequirement: 'required',
      tests: ['apps/api/src/ops/admin-operation-inventory-enforcement.unit.spec.ts'],
    };
    expect(assertInventoryEmergencyGateParity([fake], CONTROL_CENTER_EMERGENCY_GATES).some((v) => /missing from CONTROL_CENTER_EMERGENCY_GATES/.test(v))).toBe(true);
  });

  it('fixture: mutationEnforcement/emergencyGate inconsistency is refused', () => {
    const bad: AdminOperationRecord = {
      ...ops[0]!,
      method: 'POST',
      route: 'admin/payments/refund',
      mutationEnforcement: 'roles_guard',
      emergencyGate: { capability: 'financialMutations', category: 'refund_execution' },
    };
    expect(assertInventoryMutationGateConsistency([bad])[0]).toMatch(/mutationEnforcement=roles_guard/);
  });

  it('fixture: dangling linked test path is refused', () => {
    const bad: AdminOperationRecord = {
      ...ops[0]!,
      tests: ['apps/api/src/ops/this-file-does-not-exist.unit.spec.ts'],
    };
    expect(assertInventoryLinkedTestsExist([bad], { repoRoot })[0]).toMatch(/linked test missing/);
  });

  it('fixture: gated elevation/financial mutation without @StepUp is refused', () => {
    const bad: AdminOperationRecord = {
      ...ops[0]!,
      method: 'POST',
      route: 'admin/internal/control-center/seat-assignments/apply',
      mfaRequirement: 'required',
      emergencyGate: { capability: 'elevation', category: 'migration_apply' },
      mutationEnforcement: 'emergency_gate',
      handler: 'seatAssignmentApply',
      controller: 'InternalDashboardsController',
    };
    expect(assertInventoryMfaStepUpDeclarations([bad], () => false)[0]).toMatch(/@StepUp/);
  });

  it('committed inventory ↔ emergency gates are bidirectional (no silent drop)', () => {
    expect(assertInventoryEmergencyGateParity(ops)).toEqual([]);
    expect(assertInventoryMutationGateConsistency(ops)).toEqual([]);
  });

  it('committed inventory linked tests exist on disk', () => {
    expect(assertInventoryLinkedTestsExist(ops, { repoRoot })).toEqual([]);
  });

  it('tuple-enforcement claims carry linked test evidence', () => {
    expect(assertInventoryTupleEnforcementEvidence(ops)).toEqual([]);
  });

  it('elevation/financialMutations MFA-required mutations declare @StepUp in controller source', () => {
    const v = assertInventoryMfaStepUpDeclarations(ops, stepUpDeclaredInSource);
    expect(v).toEqual([]);
  });

  it('aggregate FINAL-015 fitness is green on committed inventory', () => {
    const r = assertInventoryEnforcementFitness({
      ops,
      repoRoot,
      stepUpDeclared: stepUpDeclaredInSource,
    });
    expect(r).toEqual({ ok: true, violations: [] });
  });

  it('does not require LEGACY_BROAD flip (fitness module source stays flag-neutral)', () => {
    const src = readFileSync(resolve(__dirname, 'admin-operation-inventory-enforcement.ts'), 'utf8');
    expect(src).toMatch(/Does \*\*not\*\* flip CONTROL_CENTER_LEGACY_BROAD_WORKSPACE/);
    expect(src).not.toMatch(/CONTROL_CENTER_LEGACY_BROAD_WORKSPACE\s*=\s*['"]?(true|false)/);
    expect(existsSync(inventoryPath)).toBe(true);
  });
});
