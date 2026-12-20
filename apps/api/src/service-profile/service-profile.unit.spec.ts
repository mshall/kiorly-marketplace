import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../app.module';
import { appRoots, resolveServiceRole, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { ROOT_MODULE_ZONES } from '@kiorly/platform/service-profile/module-zones.generated';
import { DEPENDENCY_ROOTS } from '@kiorly/platform/service-profile/service-dependencies.generated';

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

  it.each(['marketplace', 'provider'] as const)('%s keeps its zone and SHARED, never the other zone except generated dependency-only roots', (role) => {
    const own = role === 'marketplace' ? 'MARKETPLACE' : 'PROVIDER';
    const sel = selectRoots(role);
    expect(sel.active.every((r) => [own, 'SHARED'].includes(zoneOfRoot(r)))).toBe(true);
    expect(sel.active.some((r) => zoneOfRoot(r) === own)).toBe(true);
    const deps = sel.dependencyRoots.map((r) => ((r as { module?: Function }).module ?? (r as Function)).name).sort();
    expect(deps).toEqual(DEPENDENCY_ROOTS[role].map((d) => d.module).sort());
    expect(sel.dependencyRoots.every((r) => ![own, 'SHARED'].includes(zoneOfRoot(r)))).toBe(true);
    expect(sel.otherZone.length).toBeGreaterThan(0);
  });

  it('the two zones are disjoint and together with SHARED cover every root', () => {
    const m = selectRoots('marketplace').active, p = selectRoots('provider').active;
    const both = m.filter((r) => p.includes(r));
    expect(both.every((r) => zoneOfRoot(r) === 'SHARED')).toBe(true);
    expect(new Set([...m, ...p]).size).toBe(appRoots().length);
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
