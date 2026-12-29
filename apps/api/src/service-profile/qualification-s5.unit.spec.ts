import 'reflect-metadata';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { AppModule } from '../app.module';
import { appRoots, ROOT_MODULE_ZONES, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, serviceRootExclusions } from '../service-bootstrap';
import { QUALIFICATION_OWNER_EXCLUSION, QUALIFICATION_OWNER_FLAG, qualificationExclusions } from '../service-exclusions/qualification';
import { declaredView, excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * P12-28-Q (AH-C2 Phase B, S5): QualificationEvidence, DeviceModel and IntegrationProfile live in the admin-only QualificationModule (6 routes under
 * /api/v1/admin/qualification). S5 means the marketplace business role does NOT mount that module at all: no controller, provider, scheduler or guard;
 * the kernel owner process (role `all`) keeps mounting it and serves the same 6 routes through the P12-08 kernelOwnerRules edge rule. No port, field,
 * DTO, schema or migration is added. The slot is flag-gated and default OFF, so merging this change alters no running composition.
 */
const API = resolve(__dirname, '../..');
const SRC = resolve(__dirname, '..');
const routeMap = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as {
  kernelOwnerRules: Array<{ pattern: string; regex: string; dirs: string[] }>; counts: Record<string, number>;
};
const openapi = JSON.parse(readFileSync(resolve(API, 'openapi/kiorly-api.v1.openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
const DOCS_API = readFileSync(resolve(API, '../../Docs/API.md'), 'utf8');
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const importsOf = (m: unknown): unknown[] => (Reflect.getMetadata('imports', m as object) as unknown[]) ?? [];
const nameOf = (r: unknown): string => ((r as { module?: Function }).module ?? (r as Function)).name;
const names = (m: unknown): string[] => importsOf(m).map(nameOf);
let QM: Function;

const METHOD: Record<number, string> = {
  [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.ALL]: 'ALL', [RequestMethod.OPTIONS]: 'OPTIONS', [RequestMethod.HEAD]: 'HEAD',
};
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

/** Static reach: every non-spec `.ts` under the platform package and this src that uses a delegate of the three relations, counted per file. */
function delegateSites() {
  const candidates = [resolve(API, '../../node_modules/@kiorly/platform/src'), resolve(API, 'node_modules/@kiorly/platform/src')];
  const platform = candidates.find((p) => existsSync(join(p, 'qualification/qualification.service.ts')));
  if (!platform) throw new Error('@kiorly/platform sources not found (run npm ci / bootstrap)');
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' || e.name === 'generated' ? [] : walk(join(d, e.name))) : [join(d, e.name)]));
  const re = /\b(?:deviceModel|integrationProfile|qualificationEvidence)\.[A-Za-z]+\(/g;
  const files: Record<string, number> = {};
  const add = (rel: string, abs: string) => {
    if (!abs.endsWith('.ts') || abs.endsWith('.d.ts') || abs.endsWith('.spec.ts')) return;
    const n = (readFileSync(abs, 'utf8').match(re) ?? []).length;
    if (n) files[rel.split('\\').join('/')] = n;
  };
  for (const abs of walk(platform)) add(`platform/${abs.slice(platform.length + 1)}`, abs);
  for (const abs of walk(SRC)) add(`marketplace/${abs.slice(SRC.length + 1)}`, abs);
  return files;
}

describe('P12-28-Q qualification S5: QualificationModule unmounted from the marketplace business role, served by the kernel owner', () => {
  beforeAll(() => { useAppModule(AppModule); QM = appRoots().find((r) => nameOf(r) === 'QualificationModule') as Function; });

  const Q_ROUTES = [
    { method: 'GET', path: 'admin/qualification' },
    { method: 'POST', path: 'admin/qualification/devices' },
    { method: 'PUT', path: 'admin/qualification/integrations/:key' },
    { method: 'POST', path: 'admin/qualification/evidence' },
    { method: 'POST', path: 'admin/qualification/evidence/:id/approve' },
    { method: 'POST', path: 'admin/qualification/evidence/:id/revoke' },
  ];

  it('the goal state is real: QualificationModule is a SHARED AppModule root with exactly the 6 admin/qualification routes, all covered by one kernel owner rule', () => {
    expect(QM).toBeDefined();
    expect(zoneOfRoot(QM)).toBe('SHARED');
    expect(routesOf(QM).sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`))).toEqual([...Q_ROUTES].sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`)));
    const rule = routeMap.kernelOwnerRules.find((r) => r.pattern === 'admin/qualification');
    expect(rule).toBeDefined();
    expect(rule!.regex).toBe('^/api/v1/admin/qualification(/.*)?$');
    expect(rule!.dirs).toEqual(['qualification']);
    for (const r of Q_ROUTES) expect([`${r.method} ${r.path}`, new RegExp(rule!.regex).test(`/api/v1/${r.path.replace(/:[^/]+/g, 'x')}`)]).toEqual([`${r.method} ${r.path}`, true]);
    expect(routeMap.counts.kernelOwnerRules).toBe(18);
  });

  it('default OFF: the slot returns nothing, the marketplace composition is unchanged and still mounts QualificationModule; the owner role (all) always mounts it', () => {
    expect(QUALIFICATION_OWNER_FLAG).toBe('SERVICE_EXCLUSIONS_QUALIFICATION_OWNER');
    expect(qualificationExclusions({})).toEqual([]);
    expect(qualificationExclusions({ [QUALIFICATION_OWNER_FLAG]: 'false' })).toEqual([]);
    expect(serviceRootExclusions('marketplace', env)).toEqual([]);
    expect(names(composeServiceModule('marketplace', env))).toContain('QualificationModule');
    const all = selectRoots('all');
    expect(all.active).toContain(QM);
    expect(all.excluded).toEqual([]);
  });

  it('flag ON (or declared view): the one entry is returned, the marketplace composition does not import QualificationModule, the owner role still does, and role all refuses exclusions', () => {
    expect(qualificationExclusions({ ...env, [QUALIFICATION_OWNER_FLAG]: 'true' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    expect(qualificationExclusions({ ...env, [QUALIFICATION_OWNER_FLAG]: 'TRUE ' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    expect(QUALIFICATION_OWNER_EXCLUSION).toMatchObject({ module: 'QualificationModule', servedBy: 'platform' });
    expect(QUALIFICATION_OWNER_EXCLUSION.reason).toMatch(/P12-28-Q/);
    expect(excludeFromRole('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    const on = names(composeServiceModule('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true' }));
    expect(on).not.toContain('QualificationModule');
    expect(names(composeServiceModule('marketplace', env, { declared: true }))).not.toContain('QualificationModule');
    // the owner monolith: role all keeps every AppModule root untouched and refuses any exclusion list (fail closed)
    expect(selectRoots('all').active).toEqual(appRoots());
    expect(() => selectRoots('all', appRoots(), undefined, [QUALIFICATION_OWNER_EXCLUSION])).toThrow(/not allowed for role "all"/);
    expect(selectRoots('all').active).toContain(QM);
  });

  it('composition parity: the served module, the OpenAPI export and the dependency generator all pass the SAME exclusion list (serviceRootExclusions) to createServiceModule (declared view = every slot flag ON: qualification, help-status and reference-catalogue)', () => {
    const servedOn = names(composeServiceModule('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true', SERVICE_EXCLUSIONS_HELP_STATUS_OWNER: 'true', SERVICE_EXCLUSIONS_POLICY_OWNER: 'true' }));
    // the declared view applies EVERY filled slot (each on its own flag): compare after removing what the slots NOT switched on here exclude (the reference catalogue)
    const others = excludeFromRole('marketplace', declaredView(env)).map((e) => e.module).filter((m) => !['QualificationModule', 'HelpModule', 'StatusModule', 'PolicyModule'].includes(m));
    const declared = names(composeServiceModule('marketplace', env, { declared: true }));
    expect(declared).toEqual(servedOn.filter((n) => !others.includes(n)));
    // the same composition reached through the shared helper with the declared view and explicit empty deps (the generator's call shape) yields the same module set
    expect(names(composeServiceModule('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true', SERVICE_EXCLUSIONS_HELP_STATUS_OWNER: 'true', SERVICE_EXCLUSIONS_POLICY_OWNER: 'true' }, { declared: true }))).toEqual(declared);
    expect(servedOn).not.toContain('QualificationModule');
    expect(servedOn).not.toContain('HelpModule');
    // the shared list itself: the 4th-argument source of truth excludes only QualificationModule when the flag is on, nothing when it is off
    expect(serviceRootExclusions('marketplace', env)).toEqual([]);
    expect(serviceRootExclusions('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true' })).toEqual([QUALIFICATION_OWNER_EXCLUSION]);
    // static pins on the three sites: one shared list, no second exclusion array literal
    const boot = readFileSync(resolve(SRC, 'service-bootstrap.ts'), 'utf8');
    // undefined on main; opts.deps once PR 628 (H0c) lands: either way the 4th argument is the same serviceRootExclusions(...) list
    expect(boot).toMatch(/createServiceModule\(role, serviceExtras\(role, env\), (?:undefined|opts\.deps), serviceRootExclusions\(role, opts\.declared \? declaredView\(env\) : env, opts\.slots\)\)/);
    expect(boot).toMatch(/export const serviceRootExclusions[^\n]*=> excludeFromRole\(role, env, slots\)/);
    const exp = readFileSync(resolve(SRC, 'openapi-export.ts'), 'utf8');
    expect(exp).toMatch(/composeServiceModule\('marketplace', process\.env, \{ declared: true \}\)/);
    const gen = readFileSync(resolve(API, 'scripts/gen-service-dependencies.ts'), 'utf8');
    // either the 4th-argument form on main, or the composeServiceModule({ declared: true, deps }) form PR 628 (H0c) will bring: both pass the same shared list
    expect(/createServiceModule\(role, serviceExtras\(role\), deps\.map\(\(d\) => d\.module\), serviceRootExclusions\(role\)\)/.test(gen) || /composeServiceModule\(role, process\.env, \{ declared: true, deps: deps\.map\(\(d\) => d\.module\) \}\)/.test(gen)).toBe(true);
    for (const f of ['service-bootstrap.ts', 'openapi-export.ts']) expect(readFileSync(resolve(SRC, f), 'utf8')).not.toMatch(/RootExclusion\[\]\s*=\s*\[\s*\{/);
  });

  it('route parity: 0 of the 6 admin/qualification routes are mounted by the marketplace composition with the flag ON (or declared view), while the owner role keeps all 6; the exported OpenAPI and Docs/API.md describe the declared (TEST target) composition', () => {
    const mountedQualificationRoutes = (ns: string[]) => (ns.includes('QualificationModule') ? routesOf(QM) : []);
    // default OFF: all 6 still mounted by the marketplace (baseline, and why the flag matters)
    expect(mountedQualificationRoutes(names(composeServiceModule('marketplace', env)))).toHaveLength(6);
    // flag ON and declared view: 0
    expect(mountedQualificationRoutes(names(composeServiceModule('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true' })))).toEqual([]);
    expect(mountedQualificationRoutes(names(composeServiceModule('marketplace', env, { declared: true })))).toEqual([]);
    // owner role keeps all 6 (role all = AppModule roots untouched, QualificationModule still an active root)
    expect(selectRoots('all').active).toContain(QM);
    expect(routesOf(QM)).toHaveLength(6);
    // the committed OpenAPI / Docs/API.md are the declared-view export: the 6 owner-served operations are not marketplace routes any more
    expect(Object.keys(openapi.paths).filter((p) => p.startsWith('/api/v1/admin/qualification'))).toEqual([]);
    expect(Object.keys(openapi.paths).length).toBeGreaterThan(120);
    expect(DOCS_API).not.toMatch(/\/api\/v1\/admin\/qualification/);
  });

  it('static reach: the three delegates are used in exactly one module source (10 sites, baseline) and that module is reachable from the marketplace composition only while the flag is OFF', () => {
    const files = delegateSites();
    expect(files).toEqual({ 'platform/qualification/qualification.service.ts': 10 });
    const perDir: Record<string, number> = {};
    for (const [rel, n] of Object.entries(files)) { const dir = rel.split('/')[1] ?? ''; perDir[dir] = (perDir[dir] ?? 0) + n; }
    // a module directory is mounted when a root module of that directory is in the composed root list (first segment of ROOT_MODULE_ZONES)
    const reachable = (ns: string[]) => Object.entries(perDir).reduce((sum, [dir, n]) => sum + (Object.entries(ROOT_MODULE_ZONES).some(([mod, z]) => z.dir === dir && ns.includes(mod)) ? n : 0), 0);
    expect(reachable(names(composeServiceModule('marketplace', env)))).toBe(10);
    expect(reachable(names(composeServiceModule('marketplace', { ...env, [QUALIFICATION_OWNER_FLAG]: 'true' })))).toBe(0);
    expect(reachable(names(composeServiceModule('marketplace', env, { declared: true })))).toBe(0);
    // the owner role still reaches the 10 sites (role all keeps QualificationModule active)
    expect(reachable(selectRoots('all').active.map(nameOf))).toBe(10);
  });
});
