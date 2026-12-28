import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { AppModule } from '../app.module';
import { appRoots, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { CommissionPolicyGovernanceModule } from '@kiorly/platform/commissions/commissions-public';
import { composeServiceModule } from '../service-bootstrap';
import { EXCLUSION_SLOTS, excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * Q-091 (AH-C2 P12-16 PR-4 composition, RED FIRST): the Marketplace business role stops mounting `CommissionsModule` behind a default-OFF S5 slot
 * (precedent: P12-04 `service-exclusions/policy.ts` and `policy-s5.unit.spec.ts`) and mounts `CommissionPolicyGovernanceModule` instead, so the 4
 * `admin/commissions/policy` maker-checker routes stay here while the commission runtime moves to the owner (`CommissionsOwnerRuntimeModule`).
 * Design: Clinic `_docs/separation/P12_16_OWNER_OPS_N6_N7_PR4_DESIGN_2026-12-28.md` section 4.
 *
 * `it` cases pin today's composition and must stay green. `it.failing` cases name the slot that does not exist on main; the PR that adds
 * `service-exclusions/commissions.ts` flips them to `it` in the same commit (a case that starts passing while still marked failing turns CI red).
 * The slot flag name `SERVICE_EXCLUSIONS_COMMISSIONS_OWNER` is the design's PROPOSAL (pattern `SERVICE_EXCLUSIONS_<RELATION>_OWNER`).
 * A slot that names CommissionsModule alone is refused by the platform's compose-time validation while FinanceDocumentsModule still imports it
 * (`finance-documents.module.ts` imports CommissionsModule and PayModule): the slot PR breaks that import or excludes the importer too (design decision D-2).
 */
const SLOT_FLAG = 'SERVICE_EXCLUSIONS_COMMISSIONS_OWNER';
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const ON = { ...env, [SLOT_FLAG]: 'true' };
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const names = (m: unknown): string[] => importsOf(m).map(nameOf);

const METHOD: Record<number, string> = { [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH' };
function routesOf(mod: Function): string[] {
  const out: string[] = [];
  for (const c of (Reflect.getMetadata('controllers', mod) as Function[] | undefined) ?? []) {
    const base = String(Reflect.getMetadata('path', c) ?? '');
    for (const key of Object.getOwnPropertyNames(c.prototype as object)) {
      const h = (c.prototype as Record<string, unknown>)[key];
      if (key === 'constructor' || typeof h !== 'function') continue;
      const m = Reflect.getMetadata('method', h as object) as number | undefined;
      if (typeof m !== 'number') continue;
      out.push(`${METHOD[m] ?? m} ${[base, String(Reflect.getMetadata('path', h as object) ?? '')].join('/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '')}`);
    }
  }
  return out;
}
let commissionsModule: Function;

describe('[Q-091] P12-16 PR-4: CommissionsModule S5 slot on the marketplace business role', () => {
  beforeAll(() => { useAppModule(AppModule); commissionsModule = appRoots().find((r) => nameOf(r) === 'CommissionsModule') as Function; });

  it('today: CommissionsModule is a SHARED AppModule root, mounted by the marketplace role and by role all; the governance module is not mounted', () => {
    expect(commissionsModule).toBeDefined();
    expect(zoneOfRoot(commissionsModule)).toBe('SHARED');
    const off = names(composeServiceModule('marketplace', env));
    expect(off).toContain('CommissionsModule');
    expect(off).toContain('PayModule');
    expect(off).not.toContain('CommissionPolicyGovernanceModule');
    expect(selectRoots('all').active).toContain(commissionsModule);
  });

  it('today: the governance slice is exactly the admin/commissions/policy routes of CommissionsModule, and the rest is the runtime that moves to the owner', () => {
    const all = routesOf(commissionsModule);
    const governance = routesOf(CommissionPolicyGovernanceModule);
    expect(governance.length).toBe(4);
    expect(governance.every((r) => / admin\/commissions\/policy(\/|$)/.test(r))).toBe(true);
    expect(all.filter((r) => / admin\/commissions\/policy(\/|$)/.test(r)).sort()).toEqual([...governance].sort());
    expect(all.length).toBeGreaterThan(governance.length);
  });

  it.failing('[RED Q-091] a `commissions` slot is registered in EXCLUSION_SLOTS', () => {
    expect(EXCLUSION_SLOTS.map((s) => s.name)).toContain('commissions');
  });

  it.failing('[RED Q-091] default OFF returns no commissions entry; slot ON returns exactly one CommissionsModule entry served by the platform owner with a P12-16 reason', () => {
    expect(excludeFromRole('marketplace', env).filter((e) => e.module === 'CommissionsModule')).toEqual([]);
    expect(excludeFromRole('marketplace', { ...env, [SLOT_FLAG]: 'false' }).filter((e) => e.module === 'CommissionsModule')).toEqual([]);
    const on = excludeFromRole('marketplace', ON).filter((e) => e.module === 'CommissionsModule');
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({ module: 'CommissionsModule', servedBy: 'platform' });
    expect(on[0].reason).toMatch(/P12-16/);
  });

  it.failing('[RED Q-091] declared view: CommissionsModule is not imported, CommissionPolicyGovernanceModule is imported exactly once (4 governance routes stay), never both (Slice A mutual exclusion)', () => {
    const declared = names(composeServiceModule('marketplace', env, { declared: true }));
    expect(declared).not.toContain('CommissionsModule');
    expect(declared.filter((n) => n === 'CommissionPolicyGovernanceModule')).toHaveLength(1);
    const off = names(composeServiceModule('marketplace', env));
    expect(off.includes('CommissionsModule') && off.includes('CommissionPolicyGovernanceModule')).toBe(false);
  });

  it.failing('[RED Q-091] fail closed: slot ON while PayModule is still mounted on this role refuses composition (payout gate and commission netting would be unbound in the Pay engine)', () => {
    expect(names(composeServiceModule('marketplace', env))).toContain('PayModule');
    expect(() => composeServiceModule('marketplace', ON)).toThrow(/PayModule/);
  });
});
