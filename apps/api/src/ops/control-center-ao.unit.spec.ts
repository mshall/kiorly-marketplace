import { describe, expect, it } from '@jest/globals';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  AO_API_EVIDENCE,
  AO_SCENARIOS,
  aoA_standaloneClinicIsolation,
  aoB_dualProductOrgPaths,
  aoC_marketplaceVsBusinessTags,
  aoD_scopedOpsEgypt,
  aoE_pricingSimulateOnly,
  aoF_refundStaysGateD,
  aoG_executiveIsGlobalAggregate,
  aoH_noClinicalInControlCenterApis,
  aoI_regionalIsolation,
  aoJ_killSwitchIndependent,
  aoK_jitCannotMintClinicalRoles,
  aoL_multiRoleNoCrossProduct,
  aoM_migrationIsDryRun,
  aoN_simulateDoesNotMutate,
  aoO_exportRespectsMarketBoundary,
  evaluateAllAo,
  isControlCenterAdminWriteAction,
  isControlCenterElevationAction,
  isControlCenterFinancialMutationAction,
  isControlCenterKillSwitchPath,
} from '@kiorly/platform/ops/control-center-ao';

describe('Control Center A–O acceptance harness (FIXTURE_TESTED)', () => {
  it('registers all fifteen scenarios A–O', () => {
    expect(AO_SCENARIOS.map((s) => s.letter).join('')).toBe('ABCDEFGHIJKLMNO');
    for (const s of AO_SCENARIOS) {
      expect(s.name.length).toBeGreaterThan(3);
      expect(s.acceptance.length).toBeGreaterThan(20);
    }
  });

  it('Scenario A: standalone clinic Business isolation', () => {
    expect(aoA_standaloneClinicIsolation()).toBe(true);
  });

  it('Scenario B: dual-product org paths without role-family mix', () => {
    expect(aoB_dualProductOrgPaths()).toBe(true);
  });

  it('Scenario C: Marketplace suspension leaves Business tags distinct', () => {
    expect(aoC_marketplaceVsBusinessTags()).toBe(true);
  });

  it('Scenario D: scoped Egypt ops cannot reach Business/Global super or SA', () => {
    expect(aoD_scopedOpsEgypt()).toBe(true);
  });

  it('Scenario E: commercial CC path is SIMULATED only', () => {
    expect(aoE_pricingSimulateOnly()).toBe(true);
  });

  it('Scenario F: live Pay / Gate D stays excluded from CC enablement', () => {
    expect(aoF_refundStaysGateD()).toBe(true);
  });

  it('Scenario G: executive/queues are Global aggregates', () => {
    expect(aoG_executiveIsGlobalAggregate()).toBe(true);
  });

  it('Scenario H: support paths stay masked / Global; no clinical CC API claim', () => {
    expect(aoH_noClinicalInControlCenterApis()).toBe(true);
  });

  it('Scenario I: regional isolation denies SA when only EG is allowed', () => {
    expect(aoI_regionalIsolation()).toBe(true);
  });

  it('Scenario J: kill switch flips without coupling product APIs', () => {
    expect(aoJ_killSwitchIndependent()).toBe(true);
  });

  it('Scenario K: JIT cannot mint clinical/patient or legacy broad roles', () => {
    expect(aoK_jitCannotMintClinicalRoles()).toBe(true);
  });

  it('Scenario L: multi-role Marketplace+Business mix is refused', () => {
    expect(aoL_multiRoleNoCrossProduct()).toBe(true);
  });

  it('Scenario M: migration does not expand product-super privilege', () => {
    expect(aoM_migrationIsDryRun()).toBe(true);
  });

  it('Scenario N: commercial simulate is pure / non-mutating', () => {
    expect(aoN_simulateDoesNotMutate()).toBe(true);
  });

  it('Scenario O: export/country boundary respects EG pilot markets', () => {
    expect(aoO_exportRespectsMarketBoundary()).toBe(true);
  });

  it('evaluateAllAo passes every letter', () => {
    const r = evaluateAllAo();
    for (const letter of Object.keys(r) as Array<keyof typeof r>) {
      expect({ letter, ok: r[letter] }).toEqual({ letter, ok: true });
    }
  });

  it('every letter has real-API evidence pointing at an existing suite (drift guard)', () => {
    expect(Object.keys(AO_API_EVIDENCE).sort().join('')).toBe('ABCDEFGHIJKLMNO');
    for (const [letter, ev] of Object.entries(AO_API_EVIDENCE)) {
      expect({ letter, tests: ev.tests.length > 0 }).toEqual({ letter, tests: true });
      if (ev.status !== 'LOCAL_E2E_TESTED') expect({ letter, gaps: (ev.gaps ?? []).length > 0 }).toEqual({ letter, gaps: true });
      for (const t of ev.tests) {
        const file = t.split(' ')[0];
        // Stage 4: evidence suites that need the provider service are parked in test-two-service/ or live in kiorly-provider-services; only the single-service ones are checked here.
        // Parked suites must still EXIST in test-two-service/ (same path under that folder); only suites moved to kiorly-provider-services are exempt.
        const movedToProvider = ['test/plan-price-proposals.int.spec.ts' /* moved to kiorly-provider-services */];
        const parked = join(__dirname, '..', '..', file.replace(/^test\//, 'test-two-service/'));
        expect({ letter, file, exists: movedToProvider.includes(file) || existsSync(join(__dirname, '..', '..', file)) || existsSync(parked) }).toEqual({ letter, file, exists: true });
      }
    }
  });

  it('kill-switch path matcher covers control-center APIs but not me', () => {
    expect(isControlCenterKillSwitchPath('admin/internal/control-center/support-tickets')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/control-center/jit')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/me')).toBe(false);
    expect(isControlCenterKillSwitchPath('admin/internal/dashboards/operations')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/staff')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/access-reviews')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/support/lookup')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/bookings')).toBe(false);
    expect(isControlCenterKillSwitchPath('admin/providers')).toBe(false);
    expect(isControlCenterKillSwitchPath('admin/payments/refund')).toBe(false);
  });

  it('Scenario J finer switches do not classify product booking / non-decide Business plan paths', () => {
    expect(aoJ_killSwitchIndependent({ CONTROL_CENTER_ENABLED: 'false' })).toBe(true);
    expect(isControlCenterAdminWriteAction('POST', 'admin/bookings')).toBe(false);
    expect(isControlCenterElevationAction('POST', 'admin/bookings')).toBe(false);
    expect(isControlCenterFinancialMutationAction('PATCH', 'admin/kiorly-plans')).toBe(false);
    expect(isControlCenterFinancialMutationAction('POST', 'admin/kiorly-plans')).toBe(false);
    // CC-governed plan decides are intentionally classified (service assert), without shell expansion.
    expect(isControlCenterFinancialMutationAction('POST', 'admin/kiorly-plans/proposals/kpp_x/approve')).toBe(true);
  });

  it('elevation classifier covers JIT request / approve / activate and excludes end paths', () => {
    expect(isControlCenterElevationAction('POST', 'admin/internal/control-center/jit/requests')).toBe(true);
    expect(isControlCenterElevationAction('POST', 'admin/internal/control-center/jit/abc/approve')).toBe(true);
    expect(isControlCenterElevationAction('POST', 'admin/internal/control-center/jit/abc/activate')).toBe(true);
    expect(isControlCenterElevationAction('POST', 'admin/internal/control-center/jit/abc/revoke')).toBe(false);
    expect(isControlCenterElevationAction('POST', 'admin/internal/control-center/jit/abc/reject')).toBe(false);
  });
});
