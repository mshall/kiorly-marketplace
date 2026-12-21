import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../app.module';
import { appRoots, resolveServiceRole, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { ROOT_MODULE_ZONES } from '@kiorly/platform/service-profile/service-profile-public';
import { DEPENDENCY_ROOTS } from '@kiorly/platform/service-profile/service-profile-public';

const API = resolve(__dirname, '..', '..');
useAppModule(AppModule);

describe('service profiles (marketplace / provider entry points)', () => {
  it('the module-zone table is current with app.module.ts and classification.json', () => {
    expect(execFileSync('node', ['scripts/gen-service-module-zones.mjs', '--check'], { cwd: API, encoding: 'utf8' })).toMatch(/is current/);
  });

  it('the gateway route map and Caddy snippet are current, and the unresolved (same path, both zones) list only shrinks', () => {
    expect(execFileSync('node', ['scripts/gen-service-route-map.mjs', '--check'], { cwd: API, encoding: 'utf8' })).toMatch(/is current/);
    const m = JSON.parse(readFileSync(resolve(API, 'boundaries', 'service-route-map.json'), 'utf8'));
    expect(m.unresolved.length).toBeLessThanOrEqual(3);
    expect(m.providerRules.length).toBeGreaterThan(0);
  });

  it('every AppModule root is in the table (a missing one would silently count as SHARED)', () => {
    const missing = appRoots().map((r) => ((r as { module?: Function }).module ?? (r as Function)).name).filter((n) => !ROOT_MODULE_ZONES[n]);
    expect(missing).toEqual([]);
  });

  it('role "all" is the monolith: every root, nothing excluded', () => {
    const sel = selectRoots('all');
    expect(sel.active).toEqual(appRoots());
    expect(sel.otherZone).toEqual([]);
  });

  it('marketplace is the only deployable of this repository: MARKETPLACE and SHARED roots, no provider root, no dependency-only root (the provider zone is reached over signed HTTP only)', () => {
    const sel = selectRoots('marketplace');
    // KiorlyModule and SitePlansLibModule come from @kiorly/platform (no directory in this repository, so no classification entry): selectRoots keeps UNCLASSIFIED roots, and only these two may be.
    const PACKAGE_ROOTS = ['KiorlyModule', 'SitePlansLibModule'];
    const name = (r: unknown) => ((r as { module?: Function }).module ?? (r as Function)).name;
    expect(sel.active.every((r) => ['MARKETPLACE', 'SHARED'].includes(zoneOfRoot(r)) || (zoneOfRoot(r) === 'UNCLASSIFIED' && PACKAGE_ROOTS.includes(name(r))))).toBe(true);
    expect(sel.active.some((r) => zoneOfRoot(r) === 'MARKETPLACE')).toBe(true);
    expect(sel.dependencyRoots).toEqual([]);
    expect(DEPENDENCY_ROOTS.marketplace).toEqual([]);
    expect(DEPENDENCY_ROOTS.provider).toEqual([]);
    expect(sel.otherZone).toEqual([]);
    expect(appRoots().filter((r) => zoneOfRoot(r) === 'PROVIDER')).toEqual([]);
  });

  it('resolveServiceRole rejects an unknown role and defaults to the monolith', () => {
    expect(resolveServiceRole({})).toBe('all');
    expect(resolveServiceRole({ KIORLY_SERVICE_ROLE: ' Provider ' })).toBe('provider');
    expect(() => resolveServiceRole({ KIORLY_SERVICE_ROLE: 'billing' })).toThrow(/must be one of/);
  });

  it('service-bootstrap runs the same start-up checks as main.ts (kept in step)', () => {
    const calls = (f: string) => [...readFileSync(resolve(API, 'src', f), 'utf8').matchAll(/^\s*(?:const \w+ = )?(?:await )?(installProcessSafetyNet|installJobScheduler|bootChannelConfig|logProviderStartup|assertHostConfig|assertRxSecret|assertProductionSecrets|verifyLeadSigningStartup|setupApp|applyHttpHardening)\(/gm)].map((m) => m[1]);
    expect(calls('service-bootstrap.ts')).toEqual(calls('main.ts'));
  });

  it('main.ts (the monolith entry point) does not reference the service profiles', () => {
    expect(readFileSync(resolve(API, 'src', 'main.ts'), 'utf8')).not.toMatch(/service-profile/);
  });
});
