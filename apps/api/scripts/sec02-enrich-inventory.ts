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
} from '../src/ops/admin-operation-inventory';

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
const cov = assertDomainCoverage(operations);
if (drop.length || cov.length) {
  console.error('SEC-02 admin-operation-inventory fitness failed:');
  for (const v of [...drop, ...cov].slice(0, 40)) console.error(`  ${v}`);
  if (drop.length + cov.length > 40) console.error(`  … +${drop.length + cov.length - 40} more`);
  process.exit(1);
}

const domainCounts: Record<string, number> = {};
for (const op of operations) domainCounts[op.domain] = (domainCounts[op.domain] || 0) + 1;

const out = {
  schemaVersion: 2,
  evidence: 'BUILT',
  notes: [
    'Generated from committed OpenAPI (apps/api/openapi/kiorex-api.v1.openapi.json) + control-center-workspaces / admin-route-classification rules.',
    'Live Nest controller metadata is enforced separately by apps/api/test/admin-route-classification.int.spec.ts.',
    'Field values for MFA/approval are hints for operators — runtime enforcement lives in jwt-auth.guard + domain maker-checker.',
    'SEC-02: `operations[]` is the administrative operation inventory (Final Directive §20). Unmapped admin prefixes fail closed via admin-route-classification; inventory enrichment never silently drops required security fields (assertNoSilentInventoryDrop).',
    'SEC-01 ABAC core is not rebuilt here — scopeDimensions mirrors apps/api/src/common/abac-dimensions.ts / assignment-scoped-query.ts.',
  ],
  scopeDimensions: {
    query: [...SEC02_SCOPE_DIMENSIONS.query],
    obligation: [...SEC02_SCOPE_DIMENSIONS.obligation],
    meta: [...SEC02_SCOPE_DIMENSIONS.meta],
    source: SEC02_SCOPE_DIMENSIONS.source,
  },
  sec02: {
    requirement: 'SEC-02 Complete Authorization Coverage Across All Domains',
    requiredDomains: [...REQUIRED_CC_DOMAINS],
    residualGaps: SEC02_RESIDUAL_GAPS.map((g) => ({ ...g })),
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
