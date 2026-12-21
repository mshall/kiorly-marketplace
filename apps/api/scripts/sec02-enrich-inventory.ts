/**
 * SEC-02: enrich Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json with administrative
 * operation records. Invoked from lint-admin-route-classification.mjs after the
 * OpenAPI classification pass.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  REQUIRED_CC_DOMAINS,
  SEC02_RESIDUAL_GAPS,
  SEC02_SCOPE_DIMENSIONS,
    assertNoSilentInventoryDrop,
  enrichAdminOperation,
  type AdminOperationRecord,
} from '@kiorly/platform/ops/admin-operation-inventory';
import {
  assertInventoryEmergencyGateParity,
  assertInventoryLinkedTestsExist,
  assertInventoryMutationGateConsistency,
  assertInventoryTupleEnforcementEvidence,
} from '@kiorly/platform/ops/admin-operation-inventory-enforcement';
import { marketplaceDomainCoverage, marketplaceEmergencyGates, providerResidualGaps, providerServed } from '../src/ops/inventory-zone';

import { existsInRepoOrPackage } from '../test/platform-src';

const repoRoot = path.resolve(__dirname, '../../..');
const inventoryOut = path.join(repoRoot, 'Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json');

type RouteRow = {
  method: string;
  route: string;
  openapiPath?: string;
  operationId?: string | null;
  class?: string;
  dataSensitivity?: string;
  audit?: { required: boolean; level: string };
  mfaStepUpHint?: string | null;
  approvalHint?: string | null;
};

const doc = JSON.parse(fs.readFileSync(inventoryOut, 'utf8')) as {
  schemaVersion?: number;
  evidence?: string;
  notes?: string[];
  counts?: Record<string, number>;
  apiPrefixEntries?: number;
  opsPathEntries?: number;
  routes: RouteRow[];
  [k: string]: unknown;
};

const operations: AdminOperationRecord[] = doc.routes.map((r) =>
  enrichAdminOperation({
    method: r.method,
    route: r.route,
    openapiPath: r.openapiPath,
    operationId: r.operationId,
    class: r.class,
    dataSensitivity: r.dataSensitivity,
    audit: r.audit,
    mfaStepUpHint: r.mfaStepUpHint,
    approvalHint: r.approvalHint,
  }),
);

const drop = assertNoSilentInventoryDrop(operations);
const cov = marketplaceDomainCoverage(operations);
const final015 = [
  // a route the gateway map sends to the provider (the shared pay module still compiles it into this service) is gated and checked in the provider repository, like its gate row
  ...assertInventoryEmergencyGateParity(operations.filter((o) => !providerServed(o.route)), marketplaceEmergencyGates()),
  ...assertInventoryMutationGateConsistency(operations),
  ...assertInventoryLinkedTestsExist(operations, { repoRoot, exists: existsInRepoOrPackage(repoRoot) }),
  ...assertInventoryTupleEnforcementEvidence(operations),
];
if (drop.length || cov.length || final015.length) {
  console.error('SEC-02 / FINAL-015 admin-operation-inventory fitness failed:');
  for (const v of [...drop, ...cov, ...final015].slice(0, 40)) console.error(`  ${v}`);
  const n = drop.length + cov.length + final015.length;
  if (n > 40) console.error(`  … +${n - 40} more`);
  process.exit(1);
}

const domainCounts: Record<string, number> = {};
for (const op of operations) domainCounts[op.domain] = (domainCounts[op.domain] || 0) + 1;

const out = {
  schemaVersion: 2,
  evidence: 'BUILT',
  notes: [
    'Generated from committed OpenAPI (apps/api/openapi/kiorly-api.v1.openapi.json) + control-center-workspaces / admin-route-classification rules.',
    'Live Nest controller metadata is enforced separately by apps/api/test/admin-route-classification.int.spec.ts.',
    'Field values for MFA/approval: elevation/financialMutations mutations are FINAL-015 fitness-checked against @StepUp + emergency gates; other MFA/approval values remain operator hints (jwt-auth.guard + domain maker-checker).',
    'SEC-02: `operations[]` is the administrative operation inventory (Final Directive §20). Unmapped admin prefixes fail closed via admin-route-classification; inventory enrichment never silently drops required security fields (assertNoSilentInventoryDrop).',
    'FINAL-015: inventory→enforcement fitness — emergency-gate parity, mutation/gate consistency, linked-test existence, tuple-enforcement evidence (admin-operation-inventory-enforcement.ts). Does not flip LEGACY_BROAD.',
    'SEC-01 ABAC core is not rebuilt here — scopeDimensions mirrors apps/api/src/common/abac-dimensions.ts / assignment-scoped-query.ts.',
  ],
  final015: {
    requirement: 'FINAL-015 inventory → enforcement fitness',
    evidence: 'BUILT / FIXTURE_TESTED',
    checks: [
      'assertInventoryEmergencyGateParity',
      'assertInventoryMutationGateConsistency',
      'assertInventoryLinkedTestsExist',
      'assertInventoryTupleEnforcementEvidence',
      'assertInventoryMfaStepUpDeclarations (unit + live Nest Reflector int)',
    ],
  },
  scopeDimensions: {
    query: [...SEC02_SCOPE_DIMENSIONS.query],
    obligation: [...SEC02_SCOPE_DIMENSIONS.obligation],
    meta: [...SEC02_SCOPE_DIMENSIONS.meta],
    source: SEC02_SCOPE_DIMENSIONS.source,
  },
  sec02: {
    requirement: 'SEC-02 Complete Authorization Coverage Across All Domains',
    requiredDomains: [...REQUIRED_CC_DOMAINS],
    residualGaps: [...SEC02_RESIDUAL_GAPS.map((g) => ({ ...g })), ...providerResidualGaps(operations)],
    domainCounts,
    operationCount: operations.length,
  },
  counts: doc.counts,
  apiPrefixEntries: doc.apiPrefixEntries,
  opsPathEntries: doc.opsPathEntries,
  routes: doc.routes,
  operations,
};

fs.writeFileSync(inventoryOut, `${JSON.stringify(out, null, 2)}\n`);
console.log(
  `SEC-02 enrich OK (operations=${operations.length}; domains=${Object.keys(domainCounts).length}; residualGaps=${SEC02_RESIDUAL_GAPS.length})`,
);
