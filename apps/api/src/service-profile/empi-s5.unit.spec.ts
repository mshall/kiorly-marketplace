import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppModule } from '../app.module';
import { EmpiModule } from '@kiorly/platform/empi/empi-public';
import { appRoots, excludedRootReferences, ROOT_MODULE_ZONES, selectRoots, useAppModule, zoneOfRoot } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceRootExclusions } from '../service-bootstrap';
import { EMPI_OWNER_EXCLUSION, EMPI_OWNER_FLAG, empiExclusions } from '../service-exclusions/empi';
import { DECLARED_VIEW_ENV, EXCLUSION_SLOTS, declaredView, excludeFromRole } from '../service-exclusions/service-exclusions-public';
import { identityReadinessUnavailable } from '../common/ports/identity-readiness-ops';

/**
 * P12-28-E E-1 (coordinator ruling 20261228T0215Z D-1..D-5, design Clinic PR 850): the whole EmpiModule leaves the marketplace business role by wiring only; the kernel owner
 * process (role `all`) keeps mounting it and serves all 35 routes through the kernelOwnerRules rows `admin/empi`, `partner/empi`, `me/identity`. The slot is flag-gated and
 * default OFF, so merging alters no running composition. Turning the flag ON is founder-only and needs the D-4 preconditions (U1 owner composition, U2 typed 503 at the edge,
 * `patient-identity` port remote); the U2 gap is pinned below as a failing test, never as a pass.
 * Module mounts are read from the marketplace root selection (the input of the served composition) plus excludedRootReferences (the platform's own walk of the Nest import graph), so
 * "not mounted" also covers a module imported by another selected root.
 */
const API = resolve(__dirname, '../..');
const REPO = resolve(API, '../..');
const SRC = resolve(__dirname, '..');
const BASELINE = resolve(API, 'boundaries/empi-reach-baseline.json');
const routeMap = JSON.parse(readFileSync(resolve(API, 'boundaries/service-route-map.json'), 'utf8')) as {
  kernelOwnerRules: Array<{ pattern: string; regex: string; dirs: string[] }>; marketplaceRules?: Array<{ regex: string }>; providerRules: Array<{ regex: string }>; unresolved?: string[];
};
const openapi = JSON.parse(readFileSync(resolve(API, 'openapi/kiorly-api.v1.openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
const DOCS_API = readFileSync(resolve(REPO, 'Docs/API.md'), 'utf8');
const SNIPPET = readFileSync(resolve(REPO, 'infra/kx-test-services/Caddyfile.services.snippet'), 'utf8');
const GEN = new URL(`file://${resolve(API, 'scripts/gen-service-route-map.mjs')}`).href;
const scan: Array<{ path: string[]; dir: string }> = JSON.parse(
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { routes } from ${JSON.stringify(GEN)}; process.stdout.write(JSON.stringify(routes().map(({ path, dir }) => ({ path, dir }))));`], { cwd: API, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }),
);
const env: Record<string, string | undefined> = { SEPARATION_PEER_PROVIDER_URL: 'http://provider.invalid', SEPARATION_PORT_SECRET: 'p'.repeat(40) }; // test fixture values only
const ON = { ...env, [EMPI_OWNER_FLAG]: 'true' };
const nameOf = (r: unknown): string => String((((r as { module?: unknown }).module ?? r) as { name?: unknown }).name);
const selected = (e: Record<string, string | undefined>) => selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', e));
/** true when the marketplace composition for this env mounts EmpiModule: as a selected root, or imported by any selected or dependency root */
const mountsEmpi = (e: Record<string, string | undefined>): boolean => { const s = selected(e); const roots = [...s.active, ...s.dependencyRoots]; return roots.includes(EmpiModule) || excludedRootReferences(roots, [EmpiModule]).length > 0; };

/** The 35 routes of EmpiModule (design Clinic PR 850 section 2.1 row M1: 24 admin/empi, 6 partner/empi, 5 me/identity), path parameters as `:`. */
const EMPI_ROUTES = [
  'POST admin/empi/masters', 'GET admin/empi/masters/:/assurance', 'GET admin/empi/sources', 'POST admin/empi/sources', 'POST admin/empi/sources/:/approve', 'POST admin/empi/sources/:/disable',
  'POST admin/empi/masters/:/evidence', 'POST admin/empi/evidence/:/revoke', 'POST admin/empi/masters/:/documents', 'POST admin/empi/mappings', 'POST admin/empi/mappings/:/revoke',
  'POST admin/empi/mappings/resolve', 'GET admin/empi/queue', 'POST admin/empi/mappings/:/suspend', 'POST admin/empi/mappings/:/reinstate', 'POST admin/empi/masters/:/suspend',
  'POST admin/empi/masters/:/reinstate', 'POST admin/empi/migration/dry-run', 'POST admin/empi/migration/apply', 'POST admin/empi/migration/:/rollback', 'GET admin/empi/proposals',
  'POST admin/empi/proposals', 'POST admin/empi/proposals/:/approve', 'POST admin/empi/proposals/:/reject',
  'POST partner/empi/link-requests', 'GET partner/empi/link-requests/:', 'POST partner/empi/mappings/resolve', 'GET partner/empi/mappings', 'POST partner/empi/mappings/suspend', 'POST partner/empi/mappings/revoke',
  'GET me/identity', 'GET me/identity/link-requests', 'POST me/identity/link-requests/:', 'GET me/identity/links', 'POST me/identity/links/:/revoke',
];
const pathOf = (r: string) => r.slice(r.indexOf(' ') + 1);
const concrete = (p: string) => `/api/v1/${p.split('/').map((s) => (s === ':' ? 'x' : s)).join('/')}`;
const EMPI_RULES = ['admin/empi', 'me/identity', 'partner/empi'];

/** The gateway plan of the route map, in Caddy order: marketplace carve-outs, kernel owner rules, provider rules and unresolved shapes, everything else marketplace. */
const sameShape = (a: string, b: string) => { const x = a.split('/'), y = b.split('/'); return x.length === y.length && x.every((s, i) => s === y[i] || s === ':' || y[i] === ':'); };
const gatewayOwner = (path: string): 'marketplace' | 'kernel-owner' | 'provider' => {
  const c = concrete(path);
  if ((routeMap.marketplaceRules ?? []).some((r) => new RegExp(r.regex).test(c))) return 'marketplace';
  if (routeMap.kernelOwnerRules.some((r) => new RegExp(r.regex).test(c))) return 'kernel-owner';
  if (routeMap.providerRules.some((r) => new RegExp(r.regex).test(c)) || (routeMap.unresolved ?? []).some((u) => sameShape(u, path))) return 'provider';
  return 'marketplace';
};

describe('P12-28-E E-1 EMPI S5: EmpiModule unmounted from the marketplace business role behind a default-OFF flag, served by the kernel owner', () => {
  beforeAll(() => { useAppModule(AppModule); });

  it('the goal state is real: EmpiModule is a SHARED AppModule root and its controllers declare exactly the 35 routes of the design, all under the three EMPI prefixes and no other module there', () => {
    expect(appRoots()).toContain(EmpiModule);
    expect(zoneOfRoot(EmpiModule)).toBe('SHARED');
    expect(EMPI_ROUTES).toHaveLength(35);
    expect(new Set(EMPI_ROUTES).size).toBe(35);
    const scanned = scan.filter((r) => r.dir === 'empi').map((r) => r.path.join('/')).sort();
    expect(scanned).toEqual(EMPI_ROUTES.map(pathOf).sort());
    const underPrefix = (p: string[]) => EMPI_RULES.some((k) => { const s = k.split('/'); return s.every((x, i) => p[i] === x); });
    expect(scan.filter((r) => r.dir !== 'empi' && underPrefix(r.path)).map((r) => `${r.dir}: ${r.path.join('/')}`)).toEqual([]);
  });

  describe('(1) flag OFF (default): routing and module graph unchanged', () => {
    it('the slot returns nothing, the exclusion list equals the one before E-1 for every flag set, and the served composition still mounts EmpiModule and its 35 routes', () => {
      expect(EMPI_OWNER_FLAG).toBe('SERVICE_EXCLUSIONS_EMPI_OWNER');
      expect(empiExclusions({})).toEqual([]);
      for (const v of ['false', '', '0', 'yes', 'on']) expect([v, empiExclusions({ [EMPI_OWNER_FLAG]: v })]).toEqual([v, []]);
      expect(serviceRootExclusions('marketplace', env)).toEqual([]);
      // the composition is a pure function of its exclusion list: with the EMPI flag OFF the list is the one the slots before E-1 give, whatever other slot flag is set
      const before = EXCLUSION_SLOTS.filter((s) => s.name !== 'empi');
      const otherFlags = ['SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER', 'SERVICE_EXCLUSIONS_HELP_STATUS_OWNER', 'SERVICE_EXCLUSIONS_POLICY_OWNER', 'SERVICE_EXCLUSIONS_QUALIFICATION_OWNER', 'SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER', 'SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER'];
      for (const set of [{}, ...otherFlags.map((f) => ({ [f]: 'true' })), Object.fromEntries(otherFlags.map((f) => [f, 'true']))]) {
        expect(excludeFromRole('marketplace', { ...env, ...set })).toEqual(excludeFromRole('marketplace', { ...env, ...set }, before));
      }
      expect(mountsEmpi(env)).toBe(true);
      expect(selected(env).active).toContain(EmpiModule);
      expect(selected(env).excluded).toEqual([]);
      const selBefore = selectRoots('marketplace', appRoots(), undefined, excludeFromRole('marketplace', env, before));
      expect(selected(env).active.map(nameOf)).toEqual(selBefore.active.map(nameOf));
      expect(selected(env).dependencyRoots.map(nameOf)).toEqual(selBefore.dependencyRoots.map(nameOf));
    });

    it('D-4 placement: no environment template or container list of this repository names the flag, and no infra file or workflow sets it (the owner reads the platform template; the split Marketplace env lives in the workspace repo)', () => {
      for (const f of ['apps/api/env/kx-test.env.template', 'apps/api/env/kx-test.containers.json', 'apps/api/.env.example']) expect([f, readFileSync(resolve(REPO, f), 'utf8').includes(EMPI_OWNER_FLAG)]).toEqual([f, false]);
      const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(d, e.name))) : [join(d, e.name)])) : []);
      const sets = new RegExp(`\\b${EMPI_OWNER_FLAG}["']?\\s*[=:]`);
      const carriers = [...walk(resolve(REPO, 'infra')), ...walk(resolve(REPO, '.github')), ...walk(resolve(API, 'env'))].filter((f) => sets.test(readFileSync(f, 'utf8')));
      expect(carriers).toEqual([]);
    });
  });

  describe('(2) flag ON (or declared view): EmpiModule not mounted on the marketplace role, all 35 routes owned by the kernel owner in the route table', () => {
    it('the one entry is returned, the marketplace composition does not import EmpiModule anywhere in its graph, the owner role still mounts it and refuses exclusions', () => {
      expect(empiExclusions(ON)).toEqual([EMPI_OWNER_EXCLUSION]);
      expect(empiExclusions({ [EMPI_OWNER_FLAG]: 'TRUE ' })).toEqual([EMPI_OWNER_EXCLUSION]);
      expect(empiExclusions({ [DECLARED_VIEW_ENV]: 'true' })).toEqual([EMPI_OWNER_EXCLUSION]);
      expect(EMPI_OWNER_EXCLUSION).toEqual({ module: 'EmpiModule', reason: expect.stringMatching(/^P12-28-E S5: /), servedBy: 'platform' });
      expect(Object.isFrozen(EMPI_OWNER_EXCLUSION)).toBe(true);
      expect(excludeFromRole('marketplace', ON)).toEqual([EMPI_OWNER_EXCLUSION]);
      expect(mountsEmpi(ON)).toBe(false);
      expect(mountsEmpi(declaredView(env))).toBe(false);
      expect(selectRoots('all').active).toContain(EmpiModule);
      expect(() => selectRoots('all', appRoots(), undefined, [EMPI_OWNER_EXCLUSION])).toThrow(/not allowed for role "all"/);
    });

    it('composition parity: the flag alone removes exactly EmpiModule from the selected roots; the declared view equals every slot flag ON', () => {
      const active = (e: Record<string, string | undefined>) => selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', e)).active.map(nameOf);
      const off = active(env);
      expect(off.filter((n) => !active(ON).includes(n))).toEqual(['EmpiModule']);
      expect(selectRoots('marketplace', appRoots(), undefined, serviceRootExclusions('marketplace', ON)).excluded).toEqual([EmpiModule]);
      const ALL = { ...ON, SERVICE_EXCLUSIONS_REFERENCE_CATALOGUE_OWNER: 'true', SERVICE_EXCLUSIONS_HELP_STATUS_OWNER: 'true', SERVICE_EXCLUSIONS_POLICY_OWNER: 'true', SERVICE_EXCLUSIONS_QUALIFICATION_OWNER: 'true', SERVICE_EXCLUSIONS_PROVIDERS_ADMIN_OWNER: 'true', SERVICE_EXCLUSIONS_WEBHOOKS_INBOX_ADMIN_OWNER: 'true' };
      expect(excludeFromRole('marketplace', declaredView(env))).toEqual(excludeFromRole('marketplace', ALL));
    });

    it('route table: each of the 35 routes resolves to the kernel owner through exactly one EMPI rule (dirs empi), the regexes are exact, the Caddy snippet carries them, no marketplace carve-out or provider rule competes', () => {
      for (const [pattern, regex] of [['admin/empi', '^/api/v1/admin/empi(/.*)?$'], ['me/identity', '^/api/v1/me/identity(/.*)?$'], ['partner/empi', '^/api/v1/partner/empi(/.*)?$']]) {
        expect(routeMap.kernelOwnerRules.filter((r) => r.pattern === pattern)).toEqual([{ pattern, regex, dirs: ['empi'] }]);
      }
      const owners = EMPI_ROUTES.map((r) => [r, gatewayOwner(pathOf(r))]);
      expect(owners.filter(([, o]) => o !== 'kernel-owner')).toEqual([]);
      for (const r of EMPI_ROUTES) {
        const hits = routeMap.kernelOwnerRules.filter((k) => new RegExp(k.regex).test(concrete(pathOf(r)))).map((k) => k.pattern);
        expect([r, hits.length === 1 && EMPI_RULES.includes(hits[0])]).toEqual([r, true]);
      }
      const kernelAlt = SNIPPET.match(/@kernel_owner_paths path_regexp kernel_owner \^\/api\/v1\/\(([^)]*)\)/)?.[1]?.split('|') ?? [];
      for (const p of EMPI_RULES) expect([p, kernelAlt.includes(p)]).toEqual([p, true]);
      // near misses stay with the marketplace business default
      for (const p of ['me/identityx', 'me', 'partner/empix', 'admin/empix', 'admin/internal/dashboards']) expect([p, gatewayOwner(p)]).toEqual([p, 'marketplace']);
    });

    it('the committed OpenAPI and Docs/API.md are the declared-view export: none of the 35 owner-served operations is listed as a marketplace route', () => {
      const empiPaths = Object.keys(openapi.paths).filter((p) => /^\/api\/v1\/(admin\/empi|partner\/empi|me\/identity)(\/|$)/.test(p));
      expect(empiPaths).toEqual([]);
      expect(Object.keys(openapi.paths).length).toBeGreaterThan(120);
      expect(/\/api\/v1\/(admin\/empi|partner\/empi|me\/identity)\b/.test(DOCS_API)).toBe(false);
    });
  });

  describe('(3) owner down: typed 503 (U2)', () => {
    // U2 (D-4 precondition, NOT MET): the generated edge snippet has no `handle_errors`, so with the flag ON a down kernel owner answers the proxy's untyped 502 for the 35 routes.
    // Pinned as a failing test (it passes while the gap exists); once the edge maps the error, this test fails and `.failing` must be removed in the same change.
    it.failing('the edge maps an unreachable kernel owner to a typed 503 for the EMPI paths', () => {
      const block = SNIPPET.slice(SNIPPET.indexOf('(kx_service_split)'));
      expect(block).toMatch(/handle_errors\s*\{[\s\S]*?\b503\b/);
    });

    it('the one Marketplace consumer that stays (surgical-care readiness through the patient-identity port) fails closed with the typed 503 OWNER_PORT_UNAVAILABLE, never a default', () => {
      const e = identityReadinessUnavailable('PORT_TIMEOUT');
      expect(e.getStatus()).toBe(503);
      expect(e.getResponse()).toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE', port: 'patient-identity', reason: 'PORT_TIMEOUT' });
    });
  });

  describe('(4) T7 static reach of the 11 EMPI tables (U3 ruled in D-5), baseline recorded by this test', () => {
    const platformSrc = [resolve(API, '../../node_modules/@kiorly/platform/src'), resolve(API, 'node_modules/@kiorly/platform/src')].find((p) => existsSync(join(p, 'empi/empi.module.ts')));
    const tableMap = JSON.parse(readFileSync(resolve(API, 'boundaries/table-database-map.json'), 'utf8')) as { unmanagedTables: { tables: string[] } };
    const TABLES = [...tableMap.unmanagedTables.tables].sort();
    /** U3: the shared port handler and the port fallback count as owner code; the only file they share with EmpiService is the readiness read below. */
    const U3_HANDLER = 'platform/service-ports/shared-port-handlers.ts';
    const U3_FALLBACK = 'marketplace/common/ports/identity-readiness-ops.ts';
    const U3_READ = 'platform/patient/identity-readiness-op.ts';
    const U3_FUNCS = /\b(?:identityDowngradedRead|identityDowngradedForSubject|assessWithRead)\b/;

    const sources = (): Array<{ rel: string; text: string }> => {
      if (!platformSrc) throw new Error('@kiorly/platform sources not found (run npm ci / bootstrap)');
      const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' || e.name === 'generated' ? [] : walk(join(d, e.name))) : [join(d, e.name)]));
      const keep = (abs: string) => abs.endsWith('.ts') && !abs.endsWith('.d.ts') && !abs.endsWith('.spec.ts');
      return [
        ...walk(platformSrc).filter(keep).map((abs) => ({ rel: `platform/${abs.slice(platformSrc.length + 1).split('\\').join('/')}`, text: readFileSync(abs, 'utf8') })),
        ...walk(SRC).filter(keep).map((abs) => ({ rel: `marketplace/${abs.slice(SRC.length + 1).split('\\').join('/')}`, text: readFileSync(abs, 'utf8') })),
      ];
    };
    /** Raw-SQL sites: each double-quoted SQL identifier naming one of the 11 tables, per file and table (the tables have no Prisma model, so no delegate exists). */
    const sitesOf = (files: Array<{ rel: string; text: string }>) => {
      const out: Record<string, Record<string, number>> = {};
      for (const { rel, text } of files) {
        for (const t of TABLES) {
          const n = text.split(`"${t}"`).length - 1;
          if (n) (out[rel] ??= {})[t] = n;
        }
      }
      return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)).map(([f, ts]) => [f, Object.fromEntries(Object.entries(ts).sort(([a], [b]) => a.localeCompare(b)))]));
    };
    /** Sites live in a composition: the readiness read only while EmpiModule is mounted (U3), an `empi` file only while EmpiModule is mounted, any other file while a root module of its directory is selected. */
    const reach = (sites: Record<string, Record<string, number>>, dirs: Set<string>, empiMounted: boolean) => {
      const perTable: Record<string, number> = {}; const files: Record<string, number> = {}; let total = 0;
      for (const [file, ts] of Object.entries(sites)) {
        const dir = file.split('/')[1] ?? '';
        const live = file === U3_READ || dir === 'empi' ? empiMounted : dirs.has(dir);
        if (!live) continue;
        for (const [t, n] of Object.entries(ts)) { perTable[t] = (perTable[t] ?? 0) + n; files[file] = (files[file] ?? 0) + n; total += n; }
      }
      return { total, files, perTable: Object.fromEntries(Object.entries(perTable).sort(([a], [b]) => a.localeCompare(b))) };
    };
    const dirsOf = (roots: unknown[]) => new Set(roots.map(nameOf).map((n) => ROOT_MODULE_ZONES[n]?.dir).filter((d): d is string => !!d));
    const marketplaceDirs = (e: Record<string, string | undefined>) => { const s = selected(e); return dirsOf([...s.active, ...s.dependencyRoots]); };

    it('U3 is not a blanket exemption: the readiness read is imported only through the patient facade, and its functions are used only by EmpiService, the shared port handler and the port fallback', () => {
      const files = sources();
      const importers = files.filter((f) => f.rel !== U3_READ && /['"]\.{1,2}\/(?:[\w-]+\/)*identity-readiness-op['"]/.test(f.text)).map((f) => f.rel);
      expect(importers).toEqual(['platform/patient/patient-public.ts']);
      const users = files.filter((f) => f.rel !== U3_READ && f.rel !== 'platform/patient/patient-public.ts' && U3_FUNCS.test(f.text)).map((f) => f.rel).sort();
      expect(users).toEqual(['marketplace/common/ports/identity-readiness-ops.ts', 'platform/empi/empi.service.ts', 'platform/service-ports/shared-port-handlers.ts'].sort());
      expect(users).toEqual(expect.arrayContaining([U3_HANDLER, U3_FALLBACK]));
    });

    it('reach per composition equals the recorded baseline (flag OFF, flag ON, declared view, owner role); flag ON leaves only the organization-registry EmpiMergeProposal count of D-5', () => {
      const files = sources();
      const sites = sitesOf(files);
      const pkg = JSON.parse(readFileSync(resolve(platformSrc as string, '../package.json'), 'utf8')) as { version: string };
      const all = Object.values(sites).flatMap((ts) => Object.values(ts)).reduce((a, b) => a + b, 0);
      const measured = {
        schema: 'p12-28-e-empi-reach-baseline/1',
        doc: 'RECORDED by apps/api/src/service-profile/empi-s5.unit.spec.ts (T7, ruling 20261228T0215Z D-5); never edited by hand. Re-record with EMPI_REACH_RECORD=1 outside CI and review the diff. Sites = double-quoted SQL identifiers naming one of the 11 unmanaged EMPI tables in non-spec TypeScript of @kiorly/platform src and apps/api/src. U3: the shared port handler and the port fallback count as owner code, so the readiness read they share with EmpiService is live only while EmpiModule is mounted. Lower bound: SQL built at run time, other quoting, compiled dist and other repositories are not seen.',
        platform: pkg.version,
        tables: TABLES,
        u3OwnerCode: { handler: U3_HANDLER, fallback: U3_FALLBACK, read: U3_READ },
        sites,
        reach: {
          marketplaceFlagOff: reach(sites, marketplaceDirs(env), mountsEmpi(env)),
          marketplaceFlagOn: reach(sites, marketplaceDirs(ON), mountsEmpi(ON)),
          marketplaceDeclared: reach(sites, marketplaceDirs(declaredView(env)), mountsEmpi(declaredView(env))),
          ownerAll: reach(sites, dirsOf(selectRoots('all').active), true),
        },
      };
      if (process.env.EMPI_REACH_RECORD === '1') {
        if (process.env.CI) throw new Error('EMPI_REACH_RECORD is refused in CI: the baseline is recorded locally and reviewed in the diff');
        writeFileSync(BASELINE, JSON.stringify(measured, null, 2) + '\n');
      }
      if (!existsSync(BASELINE)) throw new Error('boundaries/empi-reach-baseline.json is missing: record it with EMPI_REACH_RECORD=1 (never by hand)');
      expect(measured).toEqual(JSON.parse(readFileSync(BASELINE, 'utf8')));
      // invariants that hold whatever the recorded numbers are
      expect(Object.keys(measured.sites).length).toBeGreaterThan(0);
      expect(measured.reach.ownerAll.total).toBe(all);
      expect(measured.reach.marketplaceFlagOff.total).toBe(all);
      expect(measured.reach.marketplaceDeclared).toEqual(measured.reach.marketplaceFlagOn);
      expect(Object.keys(measured.reach.marketplaceFlagOn.files).filter((f) => f.split('/')[1] !== 'organization-registry')).toEqual([]);
    });
  });
});
