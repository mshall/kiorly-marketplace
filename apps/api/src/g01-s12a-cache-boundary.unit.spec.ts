/**
 * G01 S12 R025 (lane s12a), marketplace part: every cache in the marketplace API is registered with what it holds and what it is keyed by, and none holds a
 * person or organisation record without a tenant check on read. Synthetic, no database. A new in-memory cache, or a new shared-cache HTTP header, fails here until
 * it is reviewed and added to the register (a reviewed boundary change); a changed key expression fails too.
 *
 * Scope classes:
 *  - CONFIG: operator configuration of one market or one kind (no patient, provider or organisation records);
 *  - PUBLIC_CONTENT: content that is public by design (rendered public pages, sitemaps), keyed by language/path/market;
 *  - PUBLIC_DIRECTORY: last-known-good answers of the public provider directory, keyed by the whole query plus the launch-gate epoch;
 *  - TENANT_CHECKED_ENGINE: a process-internal store of workflow executions of several tenants; every read path passes the tenant (rt.all(tenant), rt.get(id, tenant)).
 * The Clinic and provider-service parts live in their own repositories.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = __dirname;
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
const files = (): Array<{ file: string; raw: string; text: string }> => {
  const out: Array<{ file: string; raw: string; text: string }> = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int)\.spec\.ts$/.test(n)) { const raw = readFileSync(p, 'utf8'); out.push({ file: relative(SRC, p), raw, text: strip(raw) }); } } };
  walk(SRC);
  return out;
};
/** Class fields that are a cache: a Map, DegradedCache or TtlCache whose field name says cache (the two bare-named stores, `map` and `m`, are the page cache and the directory cache body). */
export const cacheFields = (text: string): string[] =>
  [...text.matchAll(/\b(?:private|protected|public)\s+(?:readonly\s+)?(\w*(?:[cC]ache)\w*|map|m)\s*=\s*new\s+(?:Map|DegradedCache|TtlCache)\b/g)].map((m) => m[1]).sort();

type Entry = { file: string; fields: string[]; scope: 'CONFIG' | 'PUBLIC_CONTENT' | 'PUBLIC_DIRECTORY' | 'TENANT_CHECKED_ENGINE'; holds: string; keyProof: string[] };
export const CACHE_REGISTER: readonly Entry[] = [
  { file: 'growth/config/growth-config.service.ts', fields: ['cache'], scope: 'CONFIG', holds: 'resolved growth configuration', keyProof: ["`${kind}|${o.market ?? ''}`"] },
  { file: 'growth/fraud/fraud-config.service.ts', fields: ['cache'], scope: 'CONFIG', holds: 'fraud rule configuration of a market', keyProof: ['this.cache.get(market)'] },
  { file: 'growth/seo-automation/landing-edit.service.ts', fields: ['cache'], scope: 'PUBLIC_CONTENT', holds: 'landing page copy edits', keyProof: ['`${market}|${pageKey}|${locale}`'] },
  { file: 'growth/seo-automation/seo-automation.service.ts', fields: ['cfgCache', 'labelCache', 'lCache', 'qCache'], scope: 'CONFIG', holds: 'SEO automation configuration, link edges and labels of a market', keyProof: ['this.cfgCache.get(market)', 'this.qCache.get(market)', 'this.lCache.get(market)', 'this.labelCache.get(market)'] },
  { file: 'public-site/seo-config.service.ts', fields: ['cache'], scope: 'CONFIG', holds: 'public SEO configuration of a market', keyProof: ['this.cache.get(market)'] },
  { file: 'public-site/site-index.service.ts', fields: ['cache'], scope: 'PUBLIC_CONTENT', holds: 'public site index of a market', keyProof: ['this.cache.get(market)'] },
  { file: 'public-site/page-cache.ts', fields: ['map'], scope: 'PUBLIC_CONTENT', holds: 'rendered public pages', keyProof: ['get(key: string)', 'set(key: string, value: CachedResponse)'] },
  { file: 'seo-settings/seo-settings.service.ts', fields: ['cache'], scope: 'CONFIG', holds: 'effective SEO settings per surface', keyProof: ['this.cache.get(surface)'] },
  { file: 'marketplace-search/marketplace-search.service.ts', fields: ['cache'], scope: 'PUBLIC_DIRECTORY', holds: 'last-known-good public directory answers', keyProof: ["JSON.stringify([...Object.entries(query).sort(), ['epoch', epoch]])"] },
  { file: 'marketplace-search/degraded-cache.ts', fields: ['m'], scope: 'PUBLIC_DIRECTORY', holds: 'bounded in-memory store behind the directory cache (max 200, 6 h)', keyProof: ['constructor(private readonly max = 200'] },
  { file: 'workflow-automation/execution-store.ts', fields: ['cache'], scope: 'TENANT_CHECKED_ENGINE', holds: 'workflow executions of several tenants, engine internal', keyProof: ['get(id: string)'] },
];
/** Files that may send a shared-cache (public) Cache-Control: public or CDN-cacheable content only. */
export const PUBLIC_CACHE_HEADER_FILES: readonly string[] = [
  'leads/leads.controller.ts', 'public-site/cms-public.controller.ts', 'public-site/headers.ts', 'public-site/render.controller.ts', 'public-site/robots.controller.ts',
  'public-site/site-mounter.ts', 'public-site/sitemap.controller.ts', 'seo-settings/seo-settings.controller.ts',
];
const PUBLIC_HEADER = /cache-control[^\n]{0,80}(?:public|s-maxage)|(?:public, ?max-age|s-maxage)/i;
/** Record-shaped identity in a cache key expression. */
const PERSON_KEY = /\b(?:sub|userId|patientId|patientSub|ownerSub|actorSub|organisationId|organizationId|orgId|providerId|clinicId|phone|email)\b/;

describe('S12 R025 every in-memory cache is registered, and none is keyed by or holds a person or organisation record', () => {
  const all = files();
  it('the set of cache fields in the source equals the register: a new cache fails until it is reviewed', () => {
    const found = all.map((f) => ({ file: f.file, fields: cacheFields(f.text) })).filter((f) => f.fields.length);
    const expected = CACHE_REGISTER.map((e) => ({ file: e.file, fields: [...e.fields].sort() }));
    expect(found.sort((a, b) => a.file.localeCompare(b.file))).toEqual(expected.sort((a, b) => a.file.localeCompare(b.file)));
  });
  it('each registered key expression is still in the source (a changed key is reviewed)', () => {
    for (const e of CACHE_REGISTER) {
      const f = all.find((x) => x.file === e.file)!;
      expect(f).toBeDefined();
      for (const k of e.keyProof) expect(f.raw).toContain(k);
    }
  });
  it('no key expression names a person, organisation, provider or contact identity', () => {
    for (const e of CACHE_REGISTER) for (const k of e.keyProof) expect({ file: e.file, key: k, hit: PERSON_KEY.test(k) }).toEqual({ file: e.file, key: k, hit: false });
  });
  it('the directory cache key includes the launch-gate epoch, so a pause drops every remembered answer', () => {
    const s = all.find((f) => f.file === 'marketplace-search/marketplace-search.service.ts')!.raw;
    expect(s).toContain("['epoch', epoch]");
  });
  it('the multi-tenant execution cache is only read through tenant-checked paths', () => {
    const svc = all.find((f) => f.file === 'workflow-automation/workflow-automation.service.ts')!.text;
    expect(svc).toContain('this.rt.all(tenant)');
    expect(svc).toContain('this.rt.get(id, tenant)');
    expect(svc).toContain('this.rt.approve(id, tenant');
  });
  it('the scan is not vacuous: at least 12 cache fields and 500 source files', () => {
    expect(all.length).toBeGreaterThan(500);
    expect(CACHE_REGISTER.reduce((n, e) => n + e.fields.length, 0)).toBeGreaterThanOrEqual(12);
  });
});

describe('S12 R025 shared-cache HTTP headers are limited to public content', () => {
  const all = files();
  it('only the registered public-content files send a public or s-maxage Cache-Control', () => {
    const found = all.filter((f) => PUBLIC_HEADER.test(f.text)).map((f) => f.file).sort();
    expect(found).toEqual([...PUBLIC_CACHE_HEADER_FILES].sort());
  });
  it('none of those files is an authenticated patient, provider or admin controller (public content by design)', () => {
    for (const f of PUBLIC_CACHE_HEADER_FILES) expect(f).not.toMatch(/continuity|passport|booking|family|care|patient|admin|provider-|ops/);
  });
});

describe('S12 red-first: the scanners fail on synthetic violations', () => {
  it('finds a new cache field, a person-keyed expression and a public header', () => {
    expect(cacheFields('class A { private readonly sessionCache = new Map<string, Foo>(); }')).toEqual(['sessionCache']);
    expect(cacheFields('class A { private m = new DegradedCache<unknown>(); private map = new Map<string, X>(); }')).toEqual(['m', 'map']);
    expect(cacheFields('const x = new Map<string, number>();')).toEqual([]);
    expect(cacheFields('function f() { const map = new Map<string, number>(); }')).toEqual([]); // a local variable is not a cache field
    expect(PERSON_KEY.test('`${patientId}|${locale}`')).toBe(true);
    expect(PERSON_KEY.test('`${market}|${pageKey}|${locale}`')).toBe(false);
    expect(PUBLIC_HEADER.test("res.setHeader('Cache-Control', 'public, max-age=60')")).toBe(true);
    expect(PUBLIC_HEADER.test("res.setHeader('Cache-Control', 'no-store')")).toBe(false);
  });
});
