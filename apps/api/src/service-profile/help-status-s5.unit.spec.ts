import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { AppModule } from '../app.module';
import { appRoots, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, serviceRootExclusions } from '../service-bootstrap';
import { HELP_OWNER_EXCLUSION, HELP_STATUS_OWNER_FLAG, STATUS_OWNER_EXCLUSION, helpStatusExclusions } from '../service-exclusions/help-status';
import { excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * P12-07 (AH-C2 Phase B, S5): HelpArticleControl lives in HelpModule (admin/internal/help/*), StatusEvent, StatusProbe and SupportPolicy in StatusModule
 * (status/*, support/*, admin/status/*, admin/support/*). S5 means the marketplace business role does NOT mount the two modules (no controller, provider,
 * scheduler or guard); the kernel owner process (role `all`) keeps mounting them and serves the same routes through the P12-08 kernelOwnerRules edge rows.
 * No port, field, DTO, schema or migration is added. The slot is flag-gated and default OFF, so merging this change alters no running composition.
 */
const API = resolve(__dirname, '../..');
const routeMap = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as { kernelOwnerRules: Array<{ pattern: string; regex: string; dirs: string[] }> };
const openapi = JSON.parse(readFileSync(resolve(API, 'openapi/kiorly-api.v1.openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
const DOCS_API = readFileSync(resolve(API, '../../Docs/API.md'), 'utf8');
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const ON = { ...env, [HELP_STATUS_OWNER_FLAG]: 'true' };
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const names = (m: unknown): string[] => importsOf(m).map(nameOf);
const TARGETS = ['HelpModule', 'StatusModule'];
const mods: Record<string, Function> = {};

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
const mounted = (ns: string[]) => TARGETS.filter((t) => ns.includes(t)).flatMap((t) => routesOf(mods[t]!));

describe('P12-07 help and status S5: HelpModule and StatusModule unmounted from the marketplace business role, served by the kernel owner', () => {
  beforeAll(() => { useAppModule(AppModule); for (const t of TARGETS) mods[t] = appRoots().find((r) => nameOf(r) === t) as Function; });

  it('the goal state is real: both are SHARED AppModule roots and every route they declare is covered by a kernel owner rule', () => {
    for (const t of TARGETS) { expect(mods[t]).toBeDefined(); expect(zoneOfRoot(mods[t]!)).toBe('SHARED'); }
    const routes = TARGETS.flatMap((t) => routesOf(mods[t]!));
    expect(routesOf(mods.HelpModule!).length).toBe(10);
    expect(routesOf(mods.StatusModule!).length).toBe(14);
    const rules = routeMap.kernelOwnerRules.map((r) => new RegExp(r.regex));
    for (const r of routes) {
      const url = `/api/v1/${r.path.replace(/:[^/]+/g, 'x')}`;
      expect([`${r.method} ${r.path}`, rules.some((re) => re.test(url))]).toEqual([`${r.method} ${r.path}`, true]);
    }
    // the four relations named by the task are reachable through the declared paths
    for (const p of ['/api/v1/admin/internal/help/catalogue', '/api/v1/status/components', '/api/v1/admin/status/events', '/api/v1/support/policy']) expect([p, rules.some((re) => re.test(p))]).toEqual([p, true]);
    // the dirs of the covering rules are the dirs of the two modules, nothing else
    const dirs = new Set(routeMap.kernelOwnerRules.filter((r) => /help|status|support/.test(r.pattern)).flatMap((r) => r.dirs));
    expect([...dirs].sort()).toEqual(['help', 'status']);
  });

  it('default OFF: the slot returns nothing, the marketplace composition is unchanged and still mounts both modules; the owner role (all) always mounts them', () => {
    expect(HELP_STATUS_OWNER_FLAG).toBe('SERVICE_EXCLUSIONS_HELP_STATUS_OWNER');
    expect(helpStatusExclusions({})).toEqual([]);
    expect(helpStatusExclusions({ [HELP_STATUS_OWNER_FLAG]: 'false' })).toEqual([]);
    expect(serviceRootExclusions('marketplace', env)).toEqual([]);
    const off = names(composeServiceModule('marketplace', env));
    for (const t of TARGETS) expect(off).toContain(t);
    const all = selectRoots('all');
    for (const t of TARGETS) expect(all.active).toContain(mods[t]);
    expect(all.excluded).toEqual([]);
  });

  it('flag ON (or declared view): both entries are returned, the marketplace composition imports neither module, the owner role still does, and role all refuses exclusions', () => {
    expect(helpStatusExclusions(ON)).toEqual([HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION]);
    expect(helpStatusExclusions({ ...env, [HELP_STATUS_OWNER_FLAG]: 'TRUE ' })).toEqual([HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION]);
    expect(HELP_OWNER_EXCLUSION).toMatchObject({ module: 'HelpModule', servedBy: 'platform' });
    expect(STATUS_OWNER_EXCLUSION).toMatchObject({ module: 'StatusModule', servedBy: 'platform' });
    for (const e of [HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION]) expect(e.reason).toMatch(/P12-07/);
    expect(excludeFromRole('marketplace', ON)).toEqual([HELP_OWNER_EXCLUSION, STATUS_OWNER_EXCLUSION]);
    const on = names(composeServiceModule('marketplace', ON));
    for (const t of TARGETS) expect(on).not.toContain(t);
    for (const t of TARGETS) expect(names(composeServiceModule('marketplace', env, { declared: true }))).not.toContain(t);
    expect(selectRoots('all').active).toEqual(appRoots()); // the owner monolith keeps every AppModule root (the compose guard allows createServiceModule only in service-bootstrap.ts)
    expect(() => selectRoots('all', appRoots(), undefined, [HELP_OWNER_EXCLUSION])).toThrow(/not allowed for role "all"/);
    for (const t of TARGETS) expect(names(AppModule)).toContain(t);
  });

  it('composition parity: the served module (flag ON), the declared view and the dependency generator form mount the same modules', () => {
    // declared view = every slot flag ON (help-status, qualification and reference-catalogue), so the served comparison turns all three flags ON; per-slot parity: the help-status flag alone removes exactly the two help-status modules
    const ALL = { ...ON, SERVICE_EXCLUSIONS_QUALIFICATION_OWNER: 'true', SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER: 'true' };
    const servedAll = names(composeServiceModule('marketplace', ALL));
    expect(names(composeServiceModule('marketplace', env, { declared: true }))).toEqual(servedAll);
    expect(names(composeServiceModule('marketplace', ALL, { deps: [] }))).toEqual(servedAll);
    const off = names(composeServiceModule('marketplace', env));
    expect(off.filter((n) => !names(composeServiceModule('marketplace', ON)).includes(n)).sort()).toEqual(['HelpModule', 'StatusModule']);
  });

  it('route parity: 0 of the 24 help and status routes are mounted by the marketplace composition with the flag ON (or declared view); default OFF mounts all 24; the owner role keeps all 24; the committed OpenAPI and Docs/API.md describe the declared composition', () => {
    expect(mounted(names(composeServiceModule('marketplace', env)))).toHaveLength(24);
    expect(mounted(names(composeServiceModule('marketplace', ON)))).toEqual([]);
    expect(mounted(names(composeServiceModule('marketplace', env, { declared: true })))).toEqual([]);
    expect(mounted(names(AppModule))).toHaveLength(24);
    const owned = Object.keys(openapi.paths).filter((p) => /^\/api\/v1\/(admin\/internal\/help|status\/|admin\/status|admin\/support|support\/)/.test(p));
    expect(owned).toEqual([]);
    expect(Object.keys(openapi.paths).length).toBeGreaterThan(120);
    for (const p of ['/api/v1/admin/internal/help/', '/api/v1/status/components', '/api/v1/admin/status/events', '/api/v1/support/policy']) expect([p, DOCS_API.includes(p)]).toEqual([p, false]);
  });
});
