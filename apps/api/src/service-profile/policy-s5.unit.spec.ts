import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { AppModule } from '../app.module';
import { appRoots, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, serviceRootExclusions } from '../service-bootstrap';
import { POLICY_OWNER_EXCLUSION, POLICY_OWNER_FLAG, policyExclusions } from '../service-exclusions/policy';
import { excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * P12-04 (AH-C2 Phase B, S5): PolicySetting lives in PolicyModule (admin/policy). S5 means the marketplace business role does NOT mount the module (no controller, provider,
 * onModuleInit load or guard); the kernel owner process (role `all`) keeps mounting it and serves the same routes through the P12-08 kernelOwnerRules edge row `admin/policy`.
 * No port, field, DTO, schema or migration is added. The slot is flag-gated and default OFF, so merging this change alters no running composition.
 */
const API = resolve(__dirname, '../..');
const routeMap = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as { kernelOwnerRules: Array<{ pattern: string; regex: string; dirs: string[] }> };
const openapi = JSON.parse(readFileSync(resolve(API, 'openapi/kiorly-api.v1.openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
const DOCS_API = readFileSync(resolve(API, '../../Docs/API.md'), 'utf8');
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const ON = { ...env, [POLICY_OWNER_FLAG]: 'true' };
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const names = (m: unknown): string[] => importsOf(m).map(nameOf);
let policyModule: Function;

const METHOD: Record<number, string> = { [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH', [RequestMethod.ALL]: 'ALL', [RequestMethod.OPTIONS]: 'OPTIONS', [RequestMethod.HEAD]: 'HEAD' };
/** HTTP routes declared by a Nest module class from its own controller metadata (no boot, no database). */
function routesOf(mod: Function): Array<{ method: string; path: string }> {
  const out: Array<{ method: string; path: string }> = [];
  for (const c of (Reflect.getMetadata('controllers', mod) as Function[] | undefined) ?? []) {
    const base = String(Reflect.getMetadata('path', c) ?? '');
    for (const name of Object.getOwnPropertyNames(c.prototype as object)) {
      if (name === 'constructor') continue;
      const h = (c.prototype as Record<string, unknown>)[name];
      if (typeof h !== 'function') continue;
      const m = Reflect.getMetadata('method', h as object) as number | undefined;
      if (typeof m !== 'number') continue;
      const hp = String(Reflect.getMetadata('path', h as object) ?? '');
      out.push({ method: METHOD[m] ?? String(m), path: [base, hp].join('/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '') });
    }
  }
  return out;
}
const mounted = (ns: string[]) => (ns.includes('PolicyModule') ? routesOf(policyModule) : []);

describe('P12-04 policy S5: PolicyModule unmounted from the marketplace business role, served by the kernel owner', () => {
  beforeAll(() => { useAppModule(AppModule); policyModule = appRoots().find((r) => nameOf(r) === 'PolicyModule') as Function; });

  it('the goal state is real: PolicyModule is a SHARED AppModule root and every route it declares is covered by the kernel owner rule `admin/policy` (dirs policy only)', () => {
    expect(policyModule).toBeDefined();
    expect(zoneOfRoot(policyModule)).toBe('SHARED');
    const routes = routesOf(policyModule);
    expect(routes.length).toBe(3);
    const rules = routeMap.kernelOwnerRules.map((r) => new RegExp(r.regex));
    for (const r of routes) {
      const url = `/api/v1/${r.path.replace(/:[^/]+/g, 'x')}`;
      expect([`${r.method} ${r.path}`, rules.some((re) => re.test(url))]).toEqual([`${r.method} ${r.path}`, true]);
    }
    expect(rules.some((re) => re.test('/api/v1/admin/policy'))).toBe(true);
    expect(routeMap.kernelOwnerRules.filter((r) => r.pattern === 'admin/policy').flatMap((r) => r.dirs)).toEqual(['policy']);
  });

  it('default OFF: the slot returns nothing, the marketplace composition is unchanged and still mounts PolicyModule; the owner role (all) always mounts it', () => {
    expect(POLICY_OWNER_FLAG).toBe('SERVICE_EXCLUSIONS_POLICY_OWNER');
    expect(policyExclusions({})).toEqual([]);
    expect(policyExclusions({ [POLICY_OWNER_FLAG]: 'false' })).toEqual([]);
    expect(serviceRootExclusions('marketplace', env)).toEqual([]);
    expect(names(composeServiceModule('marketplace', env))).toContain('PolicyModule');
    const all = selectRoots('all');
    expect(all.active).toContain(policyModule);
    expect(all.excluded).toEqual([]);
  });

  it('flag ON (or declared view): the entry is returned, the marketplace composition does not import PolicyModule, the owner role still does', () => {
    expect(policyExclusions(ON)).toEqual([POLICY_OWNER_EXCLUSION]);
    expect(policyExclusions({ ...env, [POLICY_OWNER_FLAG]: 'TRUE ' })).toEqual([POLICY_OWNER_EXCLUSION]);
    expect(POLICY_OWNER_EXCLUSION).toMatchObject({ module: 'PolicyModule', servedBy: 'platform' });
    expect(POLICY_OWNER_EXCLUSION.reason).toMatch(/P12-04/);
    expect(excludeFromRole('marketplace', ON)).toEqual([POLICY_OWNER_EXCLUSION]);
    expect(names(composeServiceModule('marketplace', ON))).not.toContain('PolicyModule');
    expect(names(composeServiceModule('marketplace', env, { declared: true }))).not.toContain('PolicyModule');
    expect(selectRoots('all').active).toContain(policyModule);
  });

  it('composition parity: the flag alone removes exactly PolicyModule; the declared view equals every slot flag ON', () => {
    const ALL = { ...ON, SERVICE_EXCLUSIONS_QUALIFICATION_OWNER: 'true', SERVICE_EXCLUSIONS_HELP_STATUS_OWNER: 'true', SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER: 'true', SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER: 'true', SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER: 'true', SERVICE_EXCLUSIONS_EMPI_OWNER: 'true' };
    expect(names(composeServiceModule('marketplace', env, { declared: true }))).toEqual(names(composeServiceModule('marketplace', ALL)));
    const off = names(composeServiceModule('marketplace', env));
    expect(off.filter((n) => !names(composeServiceModule('marketplace', ON)).includes(n))).toEqual(['PolicyModule']);
  });

  it('route parity: 0 of the 3 policy routes are mounted by the marketplace composition with the flag ON (or declared view); default OFF mounts 3; the owner role keeps 3; the committed OpenAPI and Docs/API.md describe the declared composition', () => {
    expect(mounted(names(composeServiceModule('marketplace', env)))).toHaveLength(3);
    expect(mounted(names(composeServiceModule('marketplace', ON)))).toEqual([]);
    expect(mounted(names(composeServiceModule('marketplace', env, { declared: true })))).toEqual([]);
    expect(selectRoots('all').active.includes(policyModule) ? routesOf(policyModule) : []).toHaveLength(3);
    expect(Object.keys(openapi.paths).filter((p) => /^\/api\/v1\/admin\/policy(\/|$)/.test(p))).toEqual([]);
    expect(Object.keys(openapi.paths).length).toBeGreaterThan(120);
    expect(DOCS_API.includes('/api/v1/admin/policy')).toBe(false);
  });
});
