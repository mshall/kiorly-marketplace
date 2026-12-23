import { marketplaceDomainCoverage, providerResidualGaps } from './inventory-zone';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import {
  ADMIN_OP_REPOSITORY,
  REQUIRED_CC_DOMAINS,
  SEC02_RESIDUAL_GAPS,
  SEC02_SCOPE_DIMENSIONS,
  assertNoSilentInventoryDrop,
  coveredDomains,
  domainForAdminRoute,
  enrichAdminOperation,
  type AdminOperationRecord,
} from '@kiorly/platform/ops/admin-operation-inventory';

const inventoryPath = resolve(__dirname, '../../../../Docs/CONTROL_CENTER_ADMIN_ROUTE_INVENTORY.json');

describe('SEC-02 admin operation inventory', () => {
  it('maps Control Center surfaces to required domains (fail closed on unknown admin)', () => {
    expect(domainForAdminRoute('admin/providers')).toBe('providers');
    expect(domainForAdminRoute('admin/organisations')).toBe('orgs');
    expect(domainForAdminRoute('identity/facilities')).toBe('facilities');
    expect(domainForAdminRoute('identity/branches')).toBe('branches');
    expect(domainForAdminRoute('identity/workforce')).toBe('workforce');
    expect(domainForAdminRoute('admin/internal/control-center/patient-accounts/lookup')).toBe('patient_admin');
    expect(domainForAdminRoute('admin/bookings')).toBe('bookings');
    expect(domainForAdminRoute('admin/pharmacy/orders')).toBe('orders');
    expect(domainForAdminRoute('admin/kiorly-plans/proposals')).toBe('subscriptions');
    expect(domainForAdminRoute('admin/flags')).toBe('entitlements');
    expect(domainForAdminRoute('admin/payments/refund')).toBe('finance');
    expect(domainForAdminRoute('admin/internal/control-center/support-tickets')).toBe('support');
    expect(domainForAdminRoute('admin/reliability/conduct')).toBe('compliance');
    expect(domainForAdminRoute('admin/internal/control-center/customer-success/overview')).toBe('cs');
    expect(domainForAdminRoute('admin/growth/campaigns')).toBe('marketing');
    expect(domainForAdminRoute('admin/seo-settings')).toBe('cms');
    expect(domainForAdminRoute('admin/leads/export.csv')).toBe('exports');
    expect(domainForAdminRoute('admin/internal/control-center/admin-search')).toBe('search');
    expect(domainForAdminRoute('admin/audit-log')).toBe('audit');
    expect(domainForAdminRoute('admin/internal/control-center/approvals-inbox')).toBe('approvals');
    expect(domainForAdminRoute('admin/internal/control-center/jit')).toBe('jit');
    expect(domainForAdminRoute('admin/channels')).toBe('configuration');
    expect(domainForAdminRoute('identity/governance/queues')).toBe('identity_provider_management');
    expect(domainForAdminRoute('admin/empi/masters')).toBe('identity_provider_management');
    // Unmapped admin still classifies as other_ops (inventory coverage) — workspace map is the fail-closed gate
    expect(domainForAdminRoute('admin/continuity')).toBe('other_ops');
  });

  it('enriches an operation with every SEC-02 field and never silently drops restrictions', () => {
    const op = enrichAdminOperation({
      method: 'POST',
      route: 'admin/payments/refund',
      openapiPath: '/api/v1/admin/payments/refund',
      operationId: 'OpsController_refund',
      class: 'GLOBAL',
      dataSensitivity: 'FINANCIAL',
    });
    expect(op.repository).toBe(ADMIN_OP_REPOSITORY);
    expect(op.domain).toBe('finance');
    expect(op.controller).toBe('OpsController');
    expect(op.handler).toBe('refund');
    expect(op.method).toBe('POST');
    expect(op.resource).toBe('payments/refund');
    expect(op.requiredPermission).toContain('finance_scope');
    expect(op.scopeDimensions.length).toBeGreaterThan(0);
    expect(op.authorizationEnforcement).toBe('finance_scope');
    expect(op.mutationEnforcement).toBe('emergency_gate');
    expect(op.mfaRequirement).toBe('required');
    expect(op.auditRequirement.required).toBe(true);
    expect(op.emergencyGate?.capability).toBe('financialMutations');
    expect(assertNoSilentInventoryDrop([op])).toEqual([]);
  });

  it('SEC-01 scope dimension catalog is pinned (do not invent a second ABAC core)', () => {
    expect(SEC02_SCOPE_DIMENSIONS.query).toEqual(
      expect.arrayContaining(['product', 'country', 'organization', 'tenant', 'vertical', 'facility', 'branch']),
    );
    expect(SEC02_SCOPE_DIMENSIONS.obligation).toEqual(
      expect.arrayContaining(['dataClassification', 'sessionAssurance', 'approvalRequired']),
    );
    expect(SEC02_SCOPE_DIMENSIONS.meta).toContain('effectivity');
  });

  it('committed inventory document carries SEC-02 operations and domain coverage', () => {
    const doc = JSON.parse(readFileSync(inventoryPath, 'utf8')) as {
      schemaVersion: number;
      scopeDimensions?: typeof SEC02_SCOPE_DIMENSIONS;
      sec02?: { requirement: string; residualGaps: unknown[] };
      operations?: AdminOperationRecord[];
      routes: Array<{
        method: string;
        route: string;
        openapiPath?: string;
        operationId?: string | null;
        class?: string;
        dataSensitivity?: string;
        audit?: { required: boolean; level: string };
      }>;
    };
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(2);
    expect(doc.scopeDimensions?.query).toEqual([...SEC02_SCOPE_DIMENSIONS.query]);
    expect(doc.sec02?.requirement).toMatch(/SEC-02/);
    expect(Array.isArray(doc.operations)).toBe(true);
    expect((doc.operations ?? []).length).toBe(doc.routes.length);
    expect((doc.operations ?? []).length).toBeGreaterThan(500);

    const violations = assertNoSilentInventoryDrop(doc.operations ?? []);
    expect(violations).toEqual([]);
    expect(marketplaceDomainCoverage(doc.operations ?? [])).toEqual([]); // the provider-served domain (orders) is accepted only while the gateway map proves it

    const domains = new Set(coveredDomains(doc.operations ?? []));
    for (const d of REQUIRED_CC_DOMAINS) {
      const gapped = SEC02_RESIDUAL_GAPS.some((g) => g.domain === d) || providerResidualGaps(doc.operations ?? []).some((g) => g.domain === d);
      expect(domains.has(d) || gapped).toBe(true);
    }
  });

  it('residual gaps document deny-rather-than-drop policy', () => {
    for (const g of SEC02_RESIDUAL_GAPS) {
      expect(REQUIRED_CC_DOMAINS).toContain(g.domain);
      expect(g.reason.length).toBeGreaterThan(20);
      expect(g.denyPolicy.toLowerCase()).toMatch(/fail closed|deny|forbidden/);
    }
  });
});
