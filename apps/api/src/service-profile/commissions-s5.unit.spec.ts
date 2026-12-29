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
 * `it` cases pin today's composition and must stay green. `it.failing` cases name the slot that does not exist on main.
 *
 * DRAFT VEHICLE ONLY (coordinator ruling Q-118, Clinic mailbox 20261228T0610Z): `it.failing` is allowed here only because this file sits on draft
 * PR 706, which must never merge to main. Rules for every `it.failing` case below:
 *   FLIP: the implementing PR is P12-16 PR-4 (Marketplace commissions S5 slot, `service-exclusions/commissions.ts`). PR-4 carries these cases as
 *         plain `it`, with red-to-green evidence (the same case red at the PR-4 base, green at the PR-4 head). Each case names what turns it green.
 *   EXPIRY: PR-4 landing on main, or 2027-01-31, whichever comes first. After expiry this draft is closed, never merged.
 * A case that starts passing while still marked failing turns CI red, so a silent flip cannot happen.
 *
 * The slot flag name `SERVICE_EXCLUSIONS_COMMISSIONS_OWNER` stays a PROPOSAL until PR-4 review; turning it ON is founder-only.
 * Mounts are read from the marketplace root selection plus excludedRootReferences plus the service extras, so a module imported by another selected root counts as mounted.
 * D-2 (ruled option a): FinanceDocumentsModule imports CommissionsModule and PayModule today; PR-4 moves the commission invoice reads behind a port (additive op) and drops that import.
 * D-1 (ruled option a): the served slot is refused unless `PAY_OWNER_PORT_REMOTE=true`; with Pay local, commission netting and the payout gate would be unbound.
 */
const SLOT_FLAG = 'SERVICE_EXCLUSIONS_COMMISSIONS_OWNER';
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const ON = { ...env, [SLOT_FLAG]: 'true' };
/** D-1 (Q-118 option a): the served slot is admitted only with the pay owner remote (payouts, netting and the payout gate run on the owner, where the commission runtime lives) */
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

  // FLIP to `it` in PR-4 when service-exclusions/commissions.ts exists and EXCLUSION_SLOTS registers it as `commissions`. EXPIRY PR-4 landing or 2027-01-31, whichever first.
  it.failing('[RED Q-091 flip:PR-4 exp:2027-01-31] a `commissions` slot is registered in EXCLUSION_SLOTS', () => {
    expect(EXCLUSION_SLOTS.map((s) => s.name)).toContain('commissions');
  });

  // FLIP to `it` in PR-4 when the slot returns one CommissionsModule entry (servedBy platform, P12-16 reason) only with its flag ON and `PAY_OWNER_PORT_REMOTE=true`. EXPIRY PR-4 landing or 2027-01-31, whichever first.
  it.failing('[RED Q-091 flip:PR-4 exp:2027-01-31] default OFF returns no commissions entry; slot ON (pay owner remote) returns exactly one CommissionsModule entry served by the platform owner with a P12-16 reason', () => {
    expect(excludeFromRole('marketplace', env).filter((e) => e.module === 'CommissionsModule')).toEqual([]);
    expect(excludeFromRole('marketplace', { ...env, [SLOT_FLAG]: 'false' }).filter((e) => e.module === 'CommissionsModule')).toEqual([]);
    const on = excludeFromRole('marketplace', ON_REMOTE).filter((e) => e.module === 'CommissionsModule');
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({ module: 'CommissionsModule', servedBy: 'platform' });
    expect(on[0].reason).toMatch(/P12-16/);
  });

  // FLIP to `it` in PR-4 when FinanceDocumentsModule no longer imports CommissionsModule (D-2 port) and the service extras mount CommissionPolicyGovernanceModule while the slot is active. EXPIRY PR-4 landing or 2027-01-31, whichever first.
  it.failing('[RED Q-091 flip:PR-4 exp:2027-01-31] declared view: CommissionsModule is not mounted anywhere in the graph, CommissionPolicyGovernanceModule is (4 governance routes stay), never both (Slice A mutual exclusion)', () => {
    expect(mounts(declaredView(env), CommissionsModule)).toBe(false);
    expect(mounts(declaredView(env), CommissionPolicyGovernanceModule)).toBe(true);
    expect(mounts(env, CommissionsModule) && mounts(env, CommissionPolicyGovernanceModule)).toBe(false);
  });

  // FLIP to `it` in PR-4 when the slot throws a /PayModule/ refusal for flag ON without `PAY_OWNER_PORT_REMOTE=true` (D-1). EXPIRY PR-4 landing or 2027-01-31, whichever first.
  it.failing('[RED Q-091 flip:PR-4 exp:2027-01-31] fail closed: slot ON while PayModule is still mounted on this role refuses composition (payout gate and commission netting would be unbound in the Pay engine)', () => {
    expect(mounts(env, PayModule)).toBe(true);
    expect(() => selected(ON)).toThrow(/PayModule/);
  });
});
