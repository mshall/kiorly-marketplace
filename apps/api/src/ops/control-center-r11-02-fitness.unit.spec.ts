/**
 * R11-02 — architecture fitness for universal ABAC across expanded Control Center modules.
 *
 * Pins that DAM / activity-policy / follow-up / provider-acquisition CRM keep
 * assignment-preserving resource checks (assert*Access / *ScopeWhere) and do not
 * flip CONTROL_CENTER_LEGACY_BROAD_WORKSPACE.
 */
import { describe, expect, it } from '@jest/globals';
import { readVirtual } from '../../test/platform-src';

// the SHARED zone lives in @kiorly/platform: read the virtual union of apps/api/src and the package sources (same relative paths as before the move)
const read = (rel: string) => readVirtual(rel);

const CALL_SITES: ReadonlyArray<{
  rel: string;
  helpers: readonly string[];
  note: string;
}> = [
  {
    rel: 'ops/control-center-cms-dam.service.ts',
    helpers: ['assertDamResourceAccess', 'damAssetScopeWhere', 'damScopeFor'],
    note: 'DAM list/get/upload/download/archive',
  },
  {
    rel: 'growth-ops/activity-policy.service.ts',
    helpers: ['assertActivityPolicyAccess', 'activityPolicyScopeWhere', 'activityPolicyScopeFor'],
    note: 'activity policy list/create/activate/classify',
  },
  {
    rel: 'growth-ops/provider-followup.service.ts',
    helpers: ['assertFollowupAccess', 'followupScopeFor', 'resolveFollowupMarkets'],
    note: 'follow-up evaluate/approve/list',
  },
  {
    rel: 'growth/provider-acquisition/provider-acquisition.service.ts',
    helpers: ['assertPacResourceAccess', 'pacProspectScopeWhere', 'pacScopeFor'],
    note: 'provider acquisition CRM list/get/write',
  },
  {
    rel: 'ops/control-center-cms-publish.service.ts',
    helpers: ['assertCmsResourceAccess', 'cmsScopeFor', 'cmsPrincipalCanAccessSurface'],
    note: 'CMS publish + page builder (R10-03 retained); surface role sits on one assignment',
  },
  {
    rel: 'ops/control-center-commercial-management.service.ts',
    helpers: ['assertComResourceAccess', 'comScopeFor'],
    note: 'Commercial Management (R10-04 retained)',
  },
  {
    rel: 'ops/control-center-reporting.service.ts',
    helpers: ['reportMarketsToQuery', 'filterReportRowsToMarkets', 'reportGovernorMayRevoke'],
    note: 'Reporting loads only authorized markets; omitted filters do not default to EG; revoke uses one covering assignment',
  },
];

describe('R11-02 architecture fitness (universal ABAC call sites)', () => {
  it('every expanded-module call site wires assignment-preserving helpers', () => {
    for (const site of CALL_SITES) {
      const src = read(site.rel);
      for (const helper of site.helpers) {
        expect({ site: site.rel, helper, present: src.includes(helper) }).toEqual({
          site: site.rel,
          helper,
          present: true,
        });
      }
      // Coarse role gates may remain, but must not be the sole authority on scoped paths.
      expect(src).not.toMatch(/process\.env\.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE\s*=/);
    }
  });

  it('DAM / activity-policy / follow-up / PAC scope modules stay assignment-preserving (no seat cross-product)', () => {
    for (const rel of [
      'ops/control-center-cms-dam-scope.ts',
      'growth-ops/control-center-activity-policy-scope.ts',
      'growth-ops/control-center-provider-followup-scope.ts',
      'growth/provider-acquisition/provider-acquisition-scope.ts',
    ]) {
      const src = read(rel);
      expect(src).toMatch(/evaluateAbacAccess|buildScopeTuples/);
      expect(src).toMatch(/One eligible assignment|ONE eligible assignment|assignment-preserving|ONE assignment/i);
      expect(src).not.toMatch(/process\.env\.CONTROL_CENTER_LEGACY_BROAD_WORKSPACE\s*=/);
    }
  });

  it('R10-03/R10-04 CMS + COM scope modules remain (no regression)', () => {
    expect(read('ops/control-center-cms-scope.ts')).toMatch(/assertCmsResourceAccess/);
    expect(read('ops/control-center-commercial-scope.ts')).toMatch(/assertComResourceAccess/);
  });
});
