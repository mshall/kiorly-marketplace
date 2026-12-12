import { describe, expect, it } from '@jest/globals';
import {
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
  isControlCenterKillSwitchPath,
} from './control-center-ao';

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

  it('Scenario K: JIT cannot mint clinical/patient roles', () => {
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

  it('kill-switch path matcher covers control-center APIs but not me', () => {
    expect(isControlCenterKillSwitchPath('admin/internal/control-center/support-tickets')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/control-center/jit')).toBe(true);
    expect(isControlCenterKillSwitchPath('admin/internal/me')).toBe(false);
    expect(isControlCenterKillSwitchPath('admin/bookings')).toBe(false);
  });
});
