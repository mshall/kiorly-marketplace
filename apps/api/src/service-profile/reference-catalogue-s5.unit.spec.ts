import 'reflect-metadata';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { AppModule } from '../app.module';
import { appRoots, ROOT_MODULE_ZONES, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { composeServiceModule, serviceRootExclusions } from '../service-bootstrap';
import { REFERENCE_CATALOGUE_OWNER_EXCLUSION, REFERENCE_CATALOGUE_OWNER_FLAG, referenceCatalogueExclusions } from '../service-exclusions/reference-catalogue';
import { declaredView, excludeFromRole } from '../service-exclusions/service-exclusions-public';

/**
 * P12-06 (AH-C2 Phase B, S5): ReferenceCatalogue, ReferenceItem, ReferenceImport (+ issues, rows) live in ReferenceCatalogueModule: the admin controller
 * (/api/v1/admin/reference-catalogues, 18 operations) and the product-key feed (/api/v1/reference/v1, 2 operations). There is no reader outside the module (P12-05 NOT_NEEDED,
 * guarded by scripts/check-reference-catalogue-readers.mjs), so S5 means the marketplace business role does NOT mount the module at all; the kernel owner process (role `all`)
 * keeps mounting it and serves the same routes through the P12-08 kernelOwnerRules. No port, field, DTO, schema or migration is added. The slot is flag-gated and default OFF,
 * so merging this change alters no running composition.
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
let RM: Function;
const EXPECTED_SITES = 35; // STATIC baseline at the pinned platform package: `prisma.`/`tx.` delegate calls of the five reference models, all inside src/reference-catalogue/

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

/** Static reach: every non-spec `.ts` under the platform package and this src that uses a delegate of the reference relations, counted per file. */
function delegateSites() {
  const candidates = [resolve(API, '../../node_modules/@kiorly/platform/src'), resolve(API, 'node_modules/@kiorly/platform/src')];
  const platform = candidates.find((p) => existsSync(join(p, 'reference-catalogue/reference-catalogue.service.ts')));
  if (!platform) throw new Error('@kiorly/platform sources not found (run npm ci / bootstrap)');
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' || e.name === 'generated' ? [] : walk(join(d, e.name))) : [join(d, e.name)]));
  const re = /\b(?:referenceCatalogue|referenceItem|referenceImport|referenceImportIssue|referenceImportRow)\.[A-Za-z]+\(/g;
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

describe('P12-06 reference catalogue S5: ReferenceCatalogueModule unmounted from the marketplace business role, served by the kernel owner', () => {
  beforeAll(() => { useAppModule(AppModule); RM = appRoots().find((r) => nameOf(r) === 'ReferenceCatalogueModule') as Function; });

  const R_ROUTES = [
    { method: 'GET', path: 'reference/v1/catalogues' },
    { method: 'GET', path: 'reference/v1/:kind/snapshot' },
  ];
  const sortRoutes = (rs: Array<{ method: string; path: string }>) => [...rs].sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
  const ADMIN = /^admin\/reference-catalogues(\/|$)/;
  const FEED = /^reference\/v1(\/|$)/;

  it('the goal state is real: ReferenceCatalogueModule is a SHARED AppModule root with 20 routes (2 feed + 18 admin), all covered by the two kernel owner rules and by no other rule', () => {
    expect(RM).toBeDefined();
    expect(zoneOfRoot(RM)).toBe('SHARED');
    const routes = routesOf(RM);
    expect(routes).toHaveLength(20);
    expect(sortRoutes(routes.filter((r) => FEED.test(r.path)))).toEqual(sortRoutes(R_ROUTES));
    expect(routes.filter((r) => ADMIN.test(r.path))).toHaveLength(18);
    expect(routes.filter((r) => !FEED.test(r.path) && !ADMIN.test(r.path))).toEqual([]);
    const admin = routeMap.kernelOwnerRules.find((r) => r.pattern === 'admin/reference-catalogues');
    const feed = routeMap.kernelOwnerRules.find((r) => r.pattern === 'reference/v1');
    expect(admin).toBeDefined();
    expect(feed).toBeDefined();
    expect(admin!.regex).toBe('^/api/v1/admin/reference-catalogues(/.*)?$');
    expect(feed!.regex).toBe('^/api/v1/reference/v1(/.*)?$');
    expect(admin!.dirs).toEqual(['reference-catalogue']);
    expect(feed!.dirs).toEqual(['reference-catalogue']);
    for (const r of routes) {
      const url = `/api/v1/${r.path.replace(/:[^/]+/g, 'x')}`;
      const hits = routeMap.kernelOwnerRules.filter((k) => new RegExp(k.regex).test(url)).map((k) => k.pattern);
      expect([`${r.method} ${r.path}`, hits.length]).toEqual([`${r.method} ${r.path}`, 1]);
    }
  });

  it('default OFF: the slot returns nothing, the marketplace composition is unchanged and still mounts ReferenceCatalogueModule; the owner role (all) always mounts it', () => {
    expect(REFERENCE_CATALOGUE_OWNER_FLAG).toBe('SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER');
    expect(referenceCatalogueExclusions({})).toEqual([]);
    expect(referenceCatalogueExclusions({ [REFERENCE_CATALOGUE_OWNER_FLAG]: 'false' })).toEqual([]);
    expect(referenceCatalogueExclusions({ [REFERENCE_CATALOGUE_OWNER_FLAG]: '' })).toEqual([]);
    expect(serviceRootExclusions('marketplace', env)).toEqual([]);
    expect(names(composeServiceModule('marketplace', env))).toContain('ReferenceCatalogueModule');
    const all = selectRoots('all');
    expect(all.active).toContain(RM);
    expect(all.excluded).toEqual([]);
  });

  it('flag ON (or declared view): the one entry is returned, the marketplace composition does not import ReferenceCatalogueModule, the owner role still does, and role all refuses exclusions', () => {
    expect(referenceCatalogueExclusions({ ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' })).toEqual([REFERENCE_CATALOGUE_OWNER_EXCLUSION]);
    expect(referenceCatalogueExclusions({ ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'TRUE ' })).toEqual([REFERENCE_CATALOGUE_OWNER_EXCLUSION]);
    expect(REFERENCE_CATALOGUE_OWNER_EXCLUSION).toMatchObject({ module: 'ReferenceCatalogueModule', servedBy: 'platform' });
    expect(REFERENCE_CATALOGUE_OWNER_EXCLUSION.reason).toMatch(/P12-06/);
    expect(Object.isFrozen(REFERENCE_CATALOGUE_OWNER_EXCLUSION)).toBe(true);
    expect(excludeFromRole('marketplace', { ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' })).toContainEqual(REFERENCE_CATALOGUE_OWNER_EXCLUSION);
    expect(names(composeServiceModule('marketplace', { ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' }))).not.toContain('ReferenceCatalogueModule');
    expect(names(composeServiceModule('marketplace', env, { declared: true }))).not.toContain('ReferenceCatalogueModule');
    // the owner monolith: role all keeps every AppModule root untouched and refuses any exclusion list (fail closed)
    expect(selectRoots('all').active).toEqual(appRoots());
    expect(() => selectRoots('all', appRoots(), undefined, [REFERENCE_CATALOGUE_OWNER_EXCLUSION])).toThrow(/not allowed for role "all"/);
    expect(selectRoots('all').active).toContain(RM);
  });

  it('composition parity: the served module and the declared export carry the same module set, from the one shared exclusion list; no second exclusion literal at the composition sites', () => {
    const servedOn = names(composeServiceModule('marketplace', { ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' }));
    // the declared view also applies every OTHER filled slot (each on its own flag), so compare after removing what the other slots exclude
    const others = excludeFromRole('marketplace', declaredView(env)).map((e) => e.module).filter((m) => m !== 'ReferenceCatalogueModule');
    expect(names(composeServiceModule('marketplace', env, { declared: true }))).toEqual(servedOn.filter((n) => !others.includes(n)));
    expect(servedOn).not.toContain('ReferenceCatalogueModule');
    expect(serviceRootExclusions('marketplace', { ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' })).toEqual([REFERENCE_CATALOGUE_OWNER_EXCLUSION]);
    for (const f of ['service-bootstrap.ts', 'openapi-export.ts']) expect(readFileSync(resolve(SRC, f), 'utf8')).not.toMatch(/RootExclusion\[\]\s*=\s*\[\s*\{/);
  });

  it('route parity: 0 of the 20 routes are mounted by the marketplace composition with the flag ON (or declared view), while the owner role keeps all 20; OpenAPI and Docs/API.md describe the declared composition', () => {
    const mountedRoutes = (ns: string[]) => (ns.includes('ReferenceCatalogueModule') ? routesOf(RM) : []);
    expect(mountedRoutes(names(composeServiceModule('marketplace', env)))).toHaveLength(20); // default OFF baseline: why the flag matters
    expect(mountedRoutes(names(composeServiceModule('marketplace', { ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' })))).toEqual([]);
    expect(mountedRoutes(names(composeServiceModule('marketplace', env, { declared: true })))).toEqual([]);
    expect(selectRoots('all').active).toContain(RM);
    expect(routesOf(RM)).toHaveLength(20);
    // the committed OpenAPI / Docs/API.md are the declared-view export: the feed controller is hidden from OpenAPI already, the 18 admin operations are owner-served now
    expect(Object.keys(openapi.paths).filter((p) => p.startsWith('/api/v1/admin/reference-catalogues') || p.startsWith('/api/v1/reference/v1'))).toEqual([]);
    expect(Object.keys(openapi.paths).length).toBeGreaterThan(120);
    expect(DOCS_API).not.toMatch(/\/api\/v1\/admin\/reference-catalogues/);
  });

  it('static reach: the five reference delegates are used only inside the reference-catalogue module (STATIC baseline) and that module is reachable from the marketplace composition only while the flag is OFF', () => {
    const files = delegateSites();
    expect(Object.keys(files).every((f) => f.startsWith('platform/reference-catalogue/'))).toBe(true);
    expect(Object.keys(files).length).toBeGreaterThan(0);
    const total = Object.values(files).reduce((a, b) => a + b, 0);
    expect(total).toBe(EXPECTED_SITES);
    const reachable = (ns: string[]) => (Object.entries(ROOT_MODULE_ZONES).some(([mod, z]) => z.dir === 'reference-catalogue' && ns.includes(mod)) ? total : 0);
    expect(reachable(names(composeServiceModule('marketplace', env)))).toBe(total);
    expect(reachable(names(composeServiceModule('marketplace', { ...env, [REFERENCE_CATALOGUE_OWNER_FLAG]: 'true' })))).toBe(0);
    expect(reachable(names(composeServiceModule('marketplace', env, { declared: true })))).toBe(0);
    expect(reachable(selectRoots('all').active.map(nameOf))).toBe(total);
  });
});
