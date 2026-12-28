import { AppModule } from '../app.module';
import { appRoots, excludedRootReferences, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { CommissionPolicyGovernanceModule, CommissionsModule } from '@kiorly/platform/commissions/commissions-public';
import { PayModule } from '@kiorly/platform/pay/pay-public';
import { serviceExtras, serviceRootExclusions } from '../service-bootstrap';
import { EXCLUSION_SLOTS, declaredView, excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * Q-091 (AH-C2 P12-16 PR-4 composition, RED FIRST): the Marketplace business role stops mounting `CommissionsModule` behind a default-OFF S5 slot
 * (precedent: P12-04 `service-exclusions/policy.ts`, P12-28-E `service-exclusions/empi.ts`) and mounts `CommissionPolicyGovernanceModule` instead, so the 4
 * `admin/commissions/policy` maker-checker routes stay here while the commission runtime moves to the owner (`CommissionsOwnerRuntimeModule`).
 * Design: Clinic `_docs/separation/P12_16_OWNER_OPS_N6_N7_PR4_DESIGN_2026-12-28.md` section 4.
 *
 * `it` cases pin today's composition and must stay green. `it.failing` cases name the slot that does not exist on main; the PR that adds
 * `service-exclusions/commissions.ts` flips them to `it` in the same commit (a case that starts passing while still marked failing turns CI red).
 * The slot flag name `SERVICE_EXCLUSIONS_COMMISSIONS_OWNER` is the design's PROPOSAL (pattern `SERVICE_EXCLUSIONS_<RELATION>_OWNER`).
 * Mounts are read from the marketplace root selection plus excludedRootReferences plus the service extras, so a module imported by another selected root counts as mounted:
 * FinanceDocumentsModule imports CommissionsModule and PayModule, so the slot PR breaks that import or excludes the importer too (design decision D-2).
 * The fail-closed case is the design's coupling rule D-1: a served slot ON while PayModule stays local would leave commission netting and the payout gate unbound.
 */
const SLOT_FLAG = 'SERVICE_EXCLUSIONS_COMMISSIONS_OWNER';
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const ON = { ...env, [SLOT_FLAG]: 'true' };
/** D-1 PROPOSAL: the served slot is admitted only with the pay owner remote (payouts, netting and the payout gate run on the owner, where the commission runtime lives) */
const ON_REMOTE = { ...ON, PAY_OWNER_PORT_REMOTE: 'true' };
const selected = (e: Record<string, string | undefined>) => selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', e));
/** true when the marketplace composition for this env mounts `mod`: as a selected root, imported by any selected or dependency root, or added by the service extras */
const mounts = (e: Record<string, string | undefined>, mod: unknown): boolean => {
  const s = selected(e);
  const roots = [...s.active, ...s.dependencyRoots];
  return roots.includes(mod as (typeof roots)[number]) || excludedRootReferences(roots, [mod as (typeof roots)[number]]).length > 0 || serviceExtras('marketplace', e).includes(mod);
};

describe('[Q-091] P12-16 PR-4: CommissionsModule S5 slot on the marketplace business role', () => {
  beforeAll(() => { useAppModule(AppModule); });

  it('today: CommissionsModule is a SHARED AppModule root, mounted by the marketplace role and by role all; the governance module is not mounted', () => {
    expect(appRoots()).toContain(CommissionsModule);
    expect(zoneOfRoot(CommissionsModule)).toBe('SHARED');
    expect(mounts(env, CommissionsModule)).toBe(true);
    expect(mounts(env, PayModule)).toBe(true);
    expect(mounts(env, CommissionPolicyGovernanceModule)).toBe(false);
    expect(selectRoots('all').active).toContain(CommissionsModule);
  });

  it.failing('[RED Q-091] a `commissions` slot is registered in EXCLUSION_SLOTS', () => {
    expect(EXCLUSION_SLOTS.map((s) => s.name)).toContain('commissions');
  });

  it.failing('[RED Q-091] default OFF returns no commissions entry; slot ON (pay owner remote) returns exactly one CommissionsModule entry served by the platform owner with a P12-16 reason', () => {
    expect(excludeFromRole('marketplace', env).filter((e) => e.module === 'CommissionsModule')).toEqual([]);
    expect(excludeFromRole('marketplace', { ...env, [SLOT_FLAG]: 'false' }).filter((e) => e.module === 'CommissionsModule')).toEqual([]);
    const on = excludeFromRole('marketplace', ON_REMOTE).filter((e) => e.module === 'CommissionsModule');
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({ module: 'CommissionsModule', servedBy: 'platform' });
    expect(on[0].reason).toMatch(/P12-16/);
  });

  it.failing('[RED Q-091] declared view: CommissionsModule is not mounted anywhere in the graph, CommissionPolicyGovernanceModule is (4 governance routes stay), never both (Slice A mutual exclusion)', () => {
    expect(mounts(declaredView(env), CommissionsModule)).toBe(false);
    expect(mounts(declaredView(env), CommissionPolicyGovernanceModule)).toBe(true);
    expect(mounts(env, CommissionsModule) && mounts(env, CommissionPolicyGovernanceModule)).toBe(false);
  });

  it.failing('[RED Q-091] fail closed: slot ON while PayModule is still mounted on this role refuses composition (payout gate and commission netting would be unbound in the Pay engine)', () => {
    expect(mounts(env, PayModule)).toBe(true);
    expect(() => selected(ON)).toThrow(/PayModule/);
  });
});
