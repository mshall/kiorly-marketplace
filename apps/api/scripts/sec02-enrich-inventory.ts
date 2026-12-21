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
  assertDomainCoverage,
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
import { CONTROL_CENTER_EMERGENCY_GATES } from '@kiorly/platform/ops/control-center-emergency-gates';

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

// Stage 4: this inventory describes the MARKETPLACE service. The provider zone's admin routes are served by kiorly-provider-services (its own inventory and gate parity run
// there), so they are absent from this OpenAPI by construction. They are excluded only when the committed gateway map (boundaries/service-route-map.json, generated from the
// zone classification) proves the route is provider-served; any other missing gate still fails.
const routeMap = JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps/api/boundaries/service-route-map.json'), 'utf8')) as { providerRules: Array<{ pattern: string; regex: string }> };
const providerRules = routeMap.providerRules.map((r) => new RegExp(r.regex));
const providerServed = (route: string) => providerRules.some((re) => re.test(`/api/v1/${route.replace(/^\//, '').replace(/^[A-Z]+ /, '').replace(/:[A-Za-z]+/g, 'x')}`));
const marketplaceGates = CONTROL_CENTER_EMERGENCY_GATES.filter((gt) => !providerServed(gt.route));
// A domain with no marketplace route is accepted only when the gateway map proves the provider serves it (documented in the inventory as a residual gap with a deny policy).
const PROVIDER_SERVED_DOMAINS: Record<string, { reason: string; denyPolicy: string; prefixes: string[] }> = {
  orders: {
    reason: 'Pharmacy, lab and vertical order administration is served by kiorly-provider-services; its operation inventory and emergency-gate parity are enforced in that repository.',
    denyPolicy: 'Any orders-admin prefix the marketplace does not classify fails closed through admin-route-classification (null -> FORBIDDEN_WORKSPACE); the gateway routes admin/pharmacy and admin/lab/bookings to the provider.',
    prefixes: ['admin/pharmacy', 'admin/lab/bookings'],
  },
};
const drop = assertNoSilentInventoryDrop(operations);
const cov = assertDomainCoverage(operations).filter((m) => {
  const d = /^domain (\w+): no routes/.exec(m)?.[1];
  const ok = d && PROVIDER_SERVED_DOMAINS[d] && PROVIDER_SERVED_DOMAINS[d].prefixes.every((pre) => routeMap.providerRules.some((r) => r.pattern === pre || r.pattern.startsWith(`${pre}/`) || pre.startsWith(`${r.pattern}/`)));
  return !ok;
});
const final015 = [
  ...assertInventoryEmergencyGateParity(operations, marketplaceGates),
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
    residualGaps: [...SEC02_RESIDUAL_GAPS.map((g) => ({ ...g })), ...Object.entries(PROVIDER_SERVED_DOMAINS).filter(([d]) => !operations.some((o) => o.domain === d)).map(([domain, g]) => ({ domain, reason: g.reason, denyPolicy: g.denyPolicy }))],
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
