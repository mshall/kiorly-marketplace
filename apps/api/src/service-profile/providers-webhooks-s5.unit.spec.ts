import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../app.module';
import { appRoots, excludedRootReferences, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import type { RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceRootExclusions } from '../service-bootstrap';
import { PROVIDERS_ADMIN_OWNER_EXCLUSION, PROVIDERS_ADMIN_OWNER_FLAG, providersExclusions } from '../service-exclusions/providers';
import { WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION, WEBHOOKS_INBOX_ADMIN_OWNER_FLAG, webhooksExclusions } from '../service-exclusions/webhooks';
import { declaredView, excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * P12-31 Option A (S5 slots for `providers` and `webhooks` admin modules; flags default OFF, never activated here):
 * `ProvidersAdminModule` (5 `admin/provider-adapters` routes incl. public signed vendor webhook on that path, BC 0.66.0) and
 * `WebhooksInboxAdminModule` (2 `webhooks/inbox` routes, BC 0.66.0) are excludable on Marketplace while `ProvidersModule` (runtime service/stores)
 * and `WebhooksModule` (5 public receivers) stay mounted. Flags OFF keeps all 12 operations; declared view removes ONLY those 7 target operations
 * from Marketplace OpenAPI (same target-view convention as filled S5 slots). P12-08 edge rules are merged on main via PR 672 (route map only until workspace switch); other prerequisites in the PR body and slot flags default OFF until coordinator orders
 * before any flag activation.
 */
const API = resolve(__dirname, '../..');
const routeMap = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as { kernelOwnerRules: Array<{ pattern: string }> };
const openapi = JSON.parse(readFileSync(resolve(API, 'openapi/kiorly-api.v1.openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
const GEN = new URL(`file://${resolve(API, 'scripts/gen-service-route-map.mjs')}`).href;
const genRoutes = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { routes } from ${JSON.stringify(GEN)}; process.stdout.write(JSON.stringify(routes()));`], { cwd: API, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' })) as Array<{ path: string[]; dir: string }>;

const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // synthetic fixture values only
const selNames = (xs: unknown[]) => xs.map((r) => (r as { name: string }).name).sort();
const bothAdminExclusions: readonly RootExclusion[] = [PROVIDERS_ADMIN_OWNER_EXCLUSION, WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION];

describe('P12-31 providers and webhooks admin S5 slots (flags default OFF, no activation)', () => {
  beforeAll(() => { useAppModule(AppModule); });

  it('both admin modules are real AppModule roots of SHARED zone (excludable on Marketplace) and default OFF returns nothing', () => {
    const roots = appRoots();
    for (const M of ['ProvidersModule', 'ProvidersAdminModule', 'WebhooksModule', 'WebhooksInboxAdminModule']) {
      const cls = roots.find((r) => (r as { name: string }).name === M);
      expect(cls).toBeDefined();
      expect(zoneOfRoot(cls)).toBe('SHARED');
    }
    expect(providersExclusions({})).toEqual([]);
    expect(webhooksExclusions({})).toEqual([]);
    expect(serviceRootExclusions('marketplace', env)).toEqual([]);
    const sel = selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', env));
    expect(sel.excluded).toEqual([]);
    const activeNames = sel.active.map((r) => (r as { name: string }).name);
    for (const M of ['ProvidersModule', 'ProvidersAdminModule', 'WebhooksModule', 'WebhooksInboxAdminModule']) expect(activeNames).toContain(M);
  });

  it('flags OFF route inventory parity (F1): source scan still has all 5 admin/provider-adapters routes, 2 inbox routes and 5 public webhook routes (12 total)', () => {
    const pDir = genRoutes.filter((r) => r.dir === 'providers').map((r) => r.path.join('/')).sort();
    expect(pDir).toEqual(['admin/provider-adapters', 'admin/provider-adapters/:/flip', 'admin/provider-adapters/:/health', 'admin/provider-adapters/:/test', 'admin/provider-adapters/webhooks/:/:'].sort());
    const wDir = genRoutes.filter((r) => r.dir === 'webhooks').map((r) => r.path.join('/')).sort();
    expect(wDir).toEqual(['webhooks/dental', 'webhooks/inbox', 'webhooks/inbox/replay', 'webhooks/kiorly', 'webhooks/lab', 'webhooks/pharmacy', 'webhooks/radiology'].sort());
  });

  it('flag ON excludes ONLY the target admin module while ProvidersModule and WebhooksModule stay mounted and excludedRootReferences is empty', () => {
    const selP = selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', { ...env, [PROVIDERS_ADMIN_OWNER_FLAG]: 'true' }));
    expect(selNames(selP.excluded)).toEqual(['ProvidersAdminModule']);
    expect(excludedRootReferences(selP.active, selP.excluded)).toEqual([]);
    expect(selP.active.map((r) => (r as { name: string }).name)).not.toContain('ProvidersAdminModule');
    expect(selP.active.map((r) => (r as { name: string }).name)).toContain('ProvidersModule');

    const selW = selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', { ...env, [WEBHOOKS_INBOX_ADMIN_OWNER_FLAG]: 'true' }));
    expect(selNames(selW.excluded)).toEqual(['WebhooksInboxAdminModule']);
    expect(excludedRootReferences(selW.active, selW.excluded)).toEqual([]);
    expect(selW.active.map((r) => (r as { name: string }).name)).not.toContain('WebhooksInboxAdminModule');
    expect(selW.active.map((r) => (r as { name: string }).name)).toContain('WebhooksModule');

    const both = selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', { ...env, [PROVIDERS_ADMIN_OWNER_FLAG]: 'true', [WEBHOOKS_INBOX_ADMIN_OWNER_FLAG]: 'true' }));
    expect(selNames(both.excluded)).toEqual(['ProvidersAdminModule', 'WebhooksInboxAdminModule']);
    expect(selNames(both.active)).toEqual(expect.arrayContaining(['ProvidersModule', 'WebhooksModule']));
    expect(excludedRootReferences(both.active, both.excluded)).toEqual([]);
  });

  it('literal whole-module exclusion of ProvidersModule or WebhooksModule stays unreachable on the real AppModule importers', () => {
    for (const [mod, otherActiveExpected] of [['ProvidersModule', 'PayModule'], ['WebhooksModule', 'WebhooksInboxAdminModule']] as const) {
      const whole: RootExclusion[] = [{ module: mod, reason: 'probe whole-module exclusion must stay unreachable', servedBy: 'platform' }];
      const sel = selectRoots('marketplace', appRoots(), undefined, whole);
      const importers = excludedRootReferences(sel.active, sel.excluded).map((r) => r.importedBy);
      expect(importers.length).toBeGreaterThan(0);
      expect(importers).toContain(otherActiveExpected);
    }
  });

  it('role all (owner/monolith) refuses exclusions and keeps both admin modules mounted', () => {
    expect(selectRoots('all').excluded).toEqual([]);
    for (const M of ['ProvidersModule', 'ProvidersAdminModule', 'WebhooksModule', 'WebhooksInboxAdminModule']) expect(selectRoots('all').active.map((r) => (r as { name: string }).name)).toContain(M);
    expect(() => selectRoots('all', appRoots(), undefined, bothAdminExclusions)).toThrow(/not allowed for role "all"/);
  });

  it('declared view / committed target OpenAPI removes ONLY the 7 target admin paths and keeps all 5 public webhook receivers', () => {
    const declared = excludeFromRole('marketplace', declaredView(env));
    expect(declared.filter((d) => d.module === 'ProvidersAdminModule' || d.module === 'WebhooksInboxAdminModule')).toEqual([...bothAdminExclusions]);
    const declaredModules = declared.map((e) => e.module);
    expect(declaredModules.indexOf('ProvidersAdminModule')).toBeGreaterThan(declaredModules.indexOf('QualificationModule'));
    expect(declaredModules.indexOf('WebhooksInboxAdminModule')).toBe(declaredModules.indexOf('ProvidersAdminModule') + 1);

    const paths = Object.keys(openapi.paths);
    expect(paths.filter((p) => p.startsWith('/api/v1/admin/provider-adapters'))).toEqual([]);
    expect(paths.filter((p) => p === '/api/v1/webhooks/inbox' || p.startsWith('/api/v1/webhooks/inbox/'))).toEqual([]);
    for (const pub of ['/api/v1/webhooks/kiorly', '/api/v1/webhooks/pharmacy', '/api/v1/webhooks/lab', '/api/v1/webhooks/radiology', '/api/v1/webhooks/dental']) {
      expect(paths).toContain(pub);
    }
  });

  it('kernelOwnerRules from PR 672 carry the two prefixes on main while slot flags stay default OFF', () => {
    const patterns = routeMap.kernelOwnerRules.map((r) => r.pattern);
    expect(patterns).toContain('admin/provider-adapters');
    expect(patterns).toContain('webhooks/inbox');
    for (const s of [providersExclusions, webhooksExclusions]) expect(s({})).toEqual([]);
    expect(Object.isFrozen(PROVIDERS_ADMIN_OWNER_EXCLUSION)).toBe(true);
    expect(Object.isFrozen(WEBHOOKS_INBOX_ADMIN_OWNER_EXCLUSION)).toBe(true);
  });
});
