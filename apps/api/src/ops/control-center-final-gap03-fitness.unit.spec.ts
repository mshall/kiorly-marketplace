/**
 * FINAL-GAP-03 residual — architecture fitness for assignment-preserving ABAC call sites.
 *
 * Pins that RESOURCE_PRODUCT family surfaces keep the dual gate
 * (`roleCanAccess` ∧ `assignmentCoversProduct`) via `resourceScopeTuplesFor`,
 * and never reintroduce product-unbound structured seats on the row plane.
 */
import { describe, expect, it } from '@jest/globals';
import { readVirtual } from '../../test/platform-src';
import {
  RESOURCE_PRODUCT,
  providerScopeWhere,
  resourceScopeTuplesFor,
} from '@kiorly/platform/ops/control-center-resource-scope';
import type { RoleAssignment } from '@kiorly/platform/auth/assignments-public';

// the SHARED zone lives in @kiorly/platform: read the virtual union of apps/api/src and the package sources (same relative paths as before the move)
const read = (rel: string) => readVirtual(rel);

const CALL_SITES: ReadonlyArray<{ rel: string; families: readonly string[]; note: string }> = [
  {
    rel: 'ops/ops.controller.ts',
    families: ['providers', 'bookings', 'liquidity'],
    note: 'ops providers / bookings / timeline / liquidity',
  },
  {
    rel: 'ops/internal-dashboards.service.ts',
    families: ['partner_connections', 'leads'],
    note: 'admin-search partners + leads',
  },
  {
    rel: 'partner-onboarding/partner-onboarding.controller.ts',
    families: ['partner_connections'],
    note: 'partner onboarding queue list/get',
  },
];

describe('FINAL-GAP-03 architecture fitness (assignment-preserving ABAC call sites)', () => {
  it('resourceScopeTuplesFor still dual-gates with assignmentCoversProduct (no second kernel)', () => {
    const src = read('ops/control-center-resource-scope.ts');
    expect(src).toMatch(/assignmentCoversProduct/);
    expect(src).toMatch(/roleCanAccess\(a\.role\)\s*&&\s*assignmentCoversProduct\(a,\s*needed\)/);
    // Row-plane products: () => null is only allowed AFTER the seat product filter.
    expect(src).toMatch(/products:\s*\(\)\s*=>\s*null/);
    expect(src).toMatch(/Empty covering seats ⇒ no markets/);
  });

  it('every RESOURCE_PRODUCT family call site wires resourceScopeTuplesFor', () => {
    const families = new Set(Object.keys(RESOURCE_PRODUCT));
    const covered = new Set<string>();
    for (const site of CALL_SITES) {
      const src = read(site.rel);
      expect({ site: site.rel, hasTuples: /resourceScopeTuplesFor/.test(src) }).toEqual({
        site: site.rel,
        hasTuples: true,
      });
      expect(src).toMatch(/canAccessWorkspace/);
      // Must not fall back to market-only resolveResourceMarkets for these families without tuples.
      if (site.rel.includes('partner-onboarding')) {
        expect(src).not.toMatch(/resolveResourceMarkets\s*\(/);
      }
      for (const f of site.families) {
        expect(families.has(f)).toBe(true);
        covered.add(f);
      }
    }
    expect([...families].sort()).toEqual([...covered].sort());
  });

  it('admin-search partners/leads short-circuit when covering tuples are empty (no Prisma empty-OR reliance)', () => {
    const src = read('ops/internal-dashboards.service.ts');
    expect(src).toMatch(/partnerScope\.tuples\.length && partnerScope\.markets\.length/);
    expect(src).toMatch(/leadScope\.tuples\.length && leadScope\.markets\.length/);
    expect(src).toMatch(/Empty covering seats short-circuit/);
  });

  it('empty covering seats yield empty markets (liquidity / partner markets-only paths fail closed)', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA' };
    const seat = (o: Partial<RoleAssignment> = {}): RoleAssignment => ({
      role: 'ops_admin',
      productScope: 'marketplace',
      countries: ['EG'],
      verticals: ['*'],
      status: 'ACTIVE',
      source: 'claim',
      ...o,
    });
    const denied = resourceScopeTuplesFor({
      roles: ['ops_admin'],
      assignments: [seat()],
      family: 'providers',
      roleCanAccess: () => true,
      env,
    });
    expect(denied.tuples).toEqual([]);
    expect(denied.markets).toEqual([]);
    expect(providerScopeWhere(denied)).toEqual({ OR: [] });

    const allowed = resourceScopeTuplesFor({
      roles: ['ops_admin'],
      assignments: [seat()],
      family: 'bookings',
      roleCanAccess: () => true,
      env,
    });
    expect(allowed.markets).toEqual(['EG']);
    expect(providerScopeWhere(allowed)).toEqual({ OR: [{ market: { in: ['EG'] } }] });
  });

  it('does not flip CONTROL_CENTER_LEGACY_BROAD_WORKSPACE or invent product-unbound structured seats', () => {
    for (const site of CALL_SITES) {
      const src = read(site.rel);
      // No process.env mutation of the founder kill-switch (docs/rollback strings may mention the name).
      expect(src).not.toMatch(/process\.env\.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE\s*=/);
    }
    const kernel = read('ops/control-center-resource-scope.ts');
    expect(kernel).not.toMatch(/process\.env\.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE\s*=/);
    // Structured claim seats must not be rewritten to source:'legacy' at call sites.
    expect(read('ops/ops.controller.ts')).not.toMatch(/source:\s*['"]legacy['"]/);
    expect(read('partner-onboarding/partner-onboarding.controller.ts')).not.toMatch(/source:\s*['"]legacy['"]/);
  });
});
