import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { API_SRC, MOVED_PATHS, PLATFORM_PREFIX, PLATFORM_ROOT, PLATFORM_SRC, walkVirtual } from '../test/platform-src';

/**
 * Consumer-side guard of the package @kiorly/platform ("moved, not copied"): the SHARED zone of this API lives in the package, pinned by version and by the marketplace commit
 * it was extracted from (vendor manifest moved.json). Three rules bind this repository:
 *  1. nothing that moved may reappear here (same path, or a byte-identical file);
 *  2. every `@kiorly/platform/...` import resolves to a built file of the installed package (the public API surface actually used);
 *  3. the installed package is the pinned one (name, version, extraction commit, size of the moved set).
 * The rules the package's own code is held to (naming, hosts, flags, boundaries, ...) are enforced by the sibling drift guards, which scan the package sources too.
 */
const PINNED = { version: '0.94.0', moved: 943 }; // 0.94.0: DRAFT verification pin, BC PR 177 head 5844b681 (W566 P5 contract step renumbered onto main 0.92.0 and Q-397 0.93.0: the vertical booking delegate leaves the MARKETPLACE ownership lists; not merged, merge needs BC 177 merged squash + P5 gate); 0.86.0: P12-30-F1 / Q-040 MERGED pin = backend-components PR 238 merge commit e2ef7bbd47a84cef9762b240bf61bb89b971d598 (signed owner read port audit-chain-reader.latest on top of main 0.85.0 pay-admin-owner + 0.84.0 dashboardRead; default OFF); 0.81.0: P12-30-C consumer pin = merged backend-components PR 232 (2b30d90f64a5159136009215b6288ea1f5e566e4): P12-30-B owner-only AuditChainAdminModule + audit-drain producer port (0.81.0) on top of P12-30-A owner-resident audit chain (0.80.0, BC PR 230) and PrismaModule.configure (0.79.0, BC PR 231); 0.77.0: AH-C2 V22.5 CP-16b product-key-owner port productSecret (BC PR 228 merged at d2f0f975886f5e9452b37eb1107f40d98a2ee075, W768 residual; 52-test spec + owner projection; requires 0.77.0 because 0.76.0 predates the entry); before: 0.76.0 CP-15 P3 jit-grant-owner reader cut-over (BC PR 229, ac1874168859d71aa7788048619ca4a177fe4a05), 0.75.0 CP-14 identityDowngraded (PR 227), 0.66.0 ProvidersAdminModule + WebhooksInboxAdminModule split (P12-31, BC PR 217, 4a16de9c); `moved` is the size of the moved set in moved.json
const ROOT = resolve(__dirname, '..', '..', '..');
const pkg = JSON.parse(readFileSync(join(PLATFORM_ROOT, 'package.json'), 'utf8')) as { name: string; version: string };
const manifest = JSON.parse(readFileSync(join(PLATFORM_ROOT, 'moved.json'), 'utf8')) as { source: { repo: string; sha: string }; moved: string[] };
const sha = (p: string) => createHash('sha1').update(readFileSync(p)).digest('hex');

describe('@kiorly/platform package pin', () => {
  it('is the pinned package and records the commit it was extracted from', () => {
    expect(pkg.name).toBe('@kiorly/platform');
    expect(pkg.version).toBe(PINNED.version);
    expect(manifest.source.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.source.repo).toContain('kiorly-marketplace');
    expect(manifest.moved.length).toBeGreaterThanOrEqual(PINNED.moved); // the moved set may grow, never silently shrink
    expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies['@kiorly/platform']).toBe('file:vendor/kiorly-platform');
  });

  it('ships the sources the drift guards scan', () => {
    expect(existsSync(PLATFORM_SRC)).toBe(true);
    expect(walkVirtual('').filter((f) => f.zone === 'package').length).toBeGreaterThan(500);
  });
});

describe('how the package gets here', () => {
  const lock = JSON.parse(readFileSync(join(ROOT, 'libs.lock.json'), 'utf8')) as { platform: { repo: string; ref: string; version: string }; prismaClient: { schema: string } };
  it('is pinned by commit in libs.lock.json, built by scripts/bootstrap.mjs, never committed', () => {
    expect(lock.platform.ref).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.platform.version).toBe(pkg.version);
    expect(lock.platform.repo).toContain('kiorly-backend-components');
    expect(existsSync(join(ROOT, 'scripts', 'bootstrap.mjs'))).toBe(true);
    expect(existsSync(join(ROOT, lock.prismaClient.schema))).toBe(true);
    const stamp = join(ROOT, 'vendor', '.built.json');
    if (existsSync(stamp)) expect((JSON.parse(readFileSync(stamp, 'utf8')) as { platform?: string }).platform).toBe(lock.platform.ref); // the installed build is the pinned one
  });

  it('provides the three consumer inputs the package reads (derived from this repository; freshness is checked by data-split and gen-service-module-zones --check)', () => {
    const dir = join(API_SRC, '..', 'boundaries', 'generated');
    const models = JSON.parse(readFileSync(join(dir, 'model-databases.json'), 'utf8')) as Record<string, string>;
    const zones = JSON.parse(readFileSync(join(dir, 'module-zones.json'), 'utf8')) as Record<string, { dir: string; zone: string }>;
    const deps = JSON.parse(readFileSync(join(dir, 'service-dependencies.json'), 'utf8')) as Record<string, Array<{ module: string; reason: string }>>;
    expect(Object.keys(models).length).toBeGreaterThan(400);
    for (const v of Object.values(models)) expect(['MARKETPLACE', 'PROVIDER', 'PLATFORM', 'ALL']).toContain(v);
    expect(Object.keys(zones).length).toBeGreaterThan(80); // the provider zone left this repository, so the root count dropped from 134 to 98
    for (const z of Object.values(zones)) expect(['MARKETPLACE', 'PROVIDER', 'SHARED', 'UNCLASSIFIED']).toContain(z.zone);
    expect(Object.keys(deps).sort()).toEqual(['marketplace', 'provider']);
  });
});

describe('moved, not copied', () => {
  it('no file that moved into the package exists under apps/api/src (same path)', () => {
    const back = [...MOVED_PATHS].filter((rel) => existsSync(join(API_SRC, rel)));
    expect(back).toEqual([]);
  });

  it('no file under apps/api/src is byte-identical to a package source file', () => {
    const pkgHashes = new Map(walkVirtual('').filter((f) => f.zone === 'package').map((f) => [sha(f.abs), f.rel]));
    const dup: string[] = [];
    for (const f of walkVirtual('').filter((x) => x.zone === 'consumer' && /\.(ts|json)$/.test(x.rel))) {
      const other = pkgHashes.get(sha(f.abs));
      if (other) dup.push(`${f.rel} == @kiorly/platform ${other}`);
    }
    expect(dup).toEqual([]);
  });
});

describe('API surface used from the package', () => {
  it('every @kiorly/platform/<path> import in this repository resolves to a built file of the installed package', () => {
    const files = [
      ...walkVirtual('', (r) => /\.ts$/.test(r)).filter((f) => f.zone === 'consumer').map((f) => f.abs),
    ];
    const missing = new Set<string>();
    for (const abs of files) {
      for (const m of readFileSync(abs, 'utf8').matchAll(/['"]@kiorly\/platform\/([^'"]+)['"]/g)) {
        const p = m[1]!;
        if (['core', 'pay', 'comms', 'identity', 'package.json'].includes(p) || p.startsWith('tools/')) continue;
        const ex = (JSON.parse(readFileSync(join(PLATFORM_ROOT, 'package.json'), 'utf8')).exports ?? {}) as Record<string, { default?: string } | string>;
        const mapped = ex[`./${p}`];
        const rel = typeof mapped === 'string' ? mapped : mapped?.default;
        const target = rel ? join(PLATFORM_ROOT, rel.replace(/^\.\//, '')) : p.endsWith('.json') ? join(PLATFORM_ROOT, 'dist', p) : join(PLATFORM_ROOT, 'dist', `${p}.js`);
        if (!existsSync(target)) missing.add(`${PLATFORM_PREFIX}${p}`);
      }
    }
    expect([...missing]).toEqual([]);
  });
});
