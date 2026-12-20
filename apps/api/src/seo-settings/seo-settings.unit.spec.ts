import { canWrite, canRead } from './seo-access';
import {
  canonicalOverride, entityMeta, filterJsonLd, ogImageFor, pathNoindexed, redirectFor, routeIndexable, routeInSitemap, SECTION_DEFAULTS, templatesOf, validateSection, type SeoSettings,
} from './seo-settings.schema';
import { signSeoBody, verifySeoBody, SeoSettingsService } from './seo-settings.service';
import { buildRobots } from '../public-site/robots';
import { contentSecurityPolicy } from '../public-site/headers';
import { composeDocument } from '../public-site/head';
import { mergeTemplates } from '../public-site/render.controller';

const codes = (i: { code: string }[]) => i.map((x) => x.code);
const withS = (p: Partial<SeoSettings>): SeoSettings => ({ ...SECTION_DEFAULTS(), ...p });

describe('SEO settings: validation', () => {
  it('META: route templates with known placeholders pass; unknown placeholders, markup, unknown routes and SVG share images fail', () => {
    expect(validateSection('kiorly-marketplace', 'META', { routes: { doctor: { en: { title: '{name}, {specialty} in {city}' } } }, defaultOgImage: '/og/default.png' })).toEqual([]);
    expect(codes(validateSection('kiorly-marketplace', 'META', { routes: { doctor: { en: { title: '{nme}' } } } }))).toContain('PLACEHOLDER');
    expect(codes(validateSection('kiorly-marketplace', 'META', { routes: { doctor: { ar: { description: '<b>x</b>' } } } }))).toContain('MARKUP');
    expect(codes(validateSection('kiorly-marketplace', 'META', { routes: { admin: {} } }))).toContain('ROUTE');
    expect(codes(validateSection('kiorly-marketplace', 'META', { defaultOgImage: 'https://x.example/a.svg' }))).toContain('IMAGE');
    expect(codes(validateSection('kiorly-marketplace', 'META', { routes: {}, foo: 1 }))).toContain('UNKNOWN_KEY');
  });
  it('META: entity overrides are type:slug on the marketplace, literal text (no placeholders), and absent on the Kiorly site', () => {
    expect(validateSection('kiorly-marketplace', 'META', { entities: { 'clinic:pyramids-heart': { en: { title: 'Pyramids Heart Care' } } } })).toEqual([]);
    expect(codes(validateSection('kiorly-marketplace', 'META', { entities: { 'clinic:x': { en: { title: '{name}' } } } }))).toContain('PLACEHOLDER');
    expect(codes(validateSection('kiorly-marketplace', 'META', { entities: { 'patient:x': {} } }))).toContain('ENTITY');
    expect(codes(validateSection('kiorly-site', 'META', { entities: { 'clinic:x': {} } }))).toContain('ENTITY');
    expect(validateSection('kiorly-site', 'META', { routes: { home: { ar: { title: 'كيورلي {brand}' } } } })).toEqual([]);
  });
  it('INDEXING: booleans per route, path lists, same-site canonicals only, known structured-data types', () => {
    expect(validateSection('kiorly-marketplace', 'INDEXING', { routes: { district: { indexable: false } }, noindexPaths: ['/en/eg/doctors/cardiology'], canonicalOverrides: [{ path: '/en/eg/a', canonical: '/en/eg/b' }], structuredData: { AggregateRating: false } })).toEqual([]);
    expect(codes(validateSection('kiorly-marketplace', 'INDEXING', { canonicalOverrides: [{ path: '/a', canonical: 'https://evil.example/a' }] }, 'https://kiorex.com'))).toContain('CROSS_SITE');
    expect(validateSection('kiorly-marketplace', 'INDEXING', { canonicalOverrides: [{ path: '/a', canonical: 'https://kiorex.com/b' }] }, 'https://kiorex.com')).toEqual([]);
    expect(codes(validateSection('kiorly-site', 'INDEXING', { structuredData: { Physician: false } }))).toContain('SD_TYPE');
    expect(codes(validateSection('kiorly-marketplace', 'INDEXING', { noindexPaths: ['/'] }))).toContain('PATH');
  });
  it('REDIRECTS: same-site 301 or 410 only; no external target, no loop, no chain, no duplicate', () => {
    expect(validateSection('kiorly-marketplace', 'REDIRECTS', { rules: [{ from: '/en/eg/old', to: '/en/eg/new', status: 301 }, { from: '/en/eg/gone', status: 410 }] })).toEqual([]);
    expect(codes(validateSection('kiorly-marketplace', 'REDIRECTS', { rules: [{ from: '/a', to: 'https://evil.example', status: 301 }] }))).toContain('PATH');
    expect(codes(validateSection('kiorly-marketplace', 'REDIRECTS', { rules: [{ from: '/a', to: '/a', status: 301 }] }))).toContain('LOOP');
    expect(codes(validateSection('kiorly-marketplace', 'REDIRECTS', { rules: [{ from: '/a', to: '/b', status: 301 }, { from: '/b', to: '/c', status: 301 }] }))).toContain('CHAIN');
    expect(codes(validateSection('kiorly-marketplace', 'REDIRECTS', { rules: [{ from: '/a', status: 410 }, { from: '/a', status: 410 }] }))).toContain('DUPLICATE');
    expect(codes(validateSection('kiorly-marketplace', 'REDIRECTS', { rules: [{ from: '/a', to: '/b', status: 302 }] }))).toContain('STATUS');
  });
  it('ROBOTS, VERIFICATION and ANALYTICS are format-checked', () => {
    expect(validateSection('kiorly-site', 'ROBOTS', { disallow: ['/drafts/'] })).toEqual([]);
    expect(codes(validateSection('kiorly-site', 'ROBOTS', { disallow: ['*'] }))).toContain('PATH');
    expect(validateSection('kiorly-site', 'VERIFICATION', { google: 'abcDEF123_-xyz', yandex: '0123456789abcdef' })).toEqual([]);
    expect(codes(validateSection('kiorly-site', 'VERIFICATION', { bing: '"><script>' }))).toContain('TOKEN');
    expect(validateSection('kiorly-marketplace', 'ANALYTICS', { ga4: 'G-TEST0000', gtm: 'GTM-TEST00' })).toEqual([]);
    expect(codes(validateSection('kiorly-marketplace', 'ANALYTICS', { ga4: 'UA-1-1' }))).toContain('ID');
    expect(codes(validateSection('kiorly-marketplace', 'ANALYTICS', { fbPixel: '123' }))).toContain('UNKNOWN_KEY');
  });
});

describe('SEO settings: consumer helpers only narrow', () => {
  const s = withS({
    meta: { defaultOgImage: '/og/default.png', routes: { doctor: { en: { title: 'T {name}' }, ogImage: '/og/doctor.png' } }, entities: { 'doctor:mona': { en: { title: 'Dr Mona' }, ogImage: 'https://cdn.example/mona.jpg' } } },
    indexing: { routes: { district: { indexable: false }, city: { sitemap: false } }, noindexPaths: ['/en/eg/locations'], canonicalOverrides: [{ path: '/en/eg/x', canonical: '/en/eg/y' }], structuredData: { AggregateRating: false, BreadcrumbList: false } },
    redirects: { rules: [{ from: '/en/eg/old', to: '/en/eg/new', status: 301 }] },
  });
  it('indexing, sitemap and paths', () => {
    expect(routeIndexable(s, 'district')).toBe(false); expect(routeIndexable(s, 'doctor')).toBe(true);
    expect(routeInSitemap(s, 'city')).toBe(false); expect(routeInSitemap(s, 'district')).toBe(false); expect(routeInSitemap(s, 'hub')).toBe(true);
    expect(pathNoindexed(s, '/en/eg/locations/cairo')).toBe(true); expect(pathNoindexed(s, '/en/eg/locationsx')).toBe(false);
    expect(canonicalOverride(s, '/en/eg/x', 'https://kiorex.com/')).toBe('https://kiorex.com/en/eg/y');
    expect(redirectFor(s, '/en/eg/old/')?.to).toBe('/en/eg/new');
  });
  it('meta: entity text, route templates, image precedence', () => {
    expect(entityMeta(s, 'doctor:mona', 'en').title).toBe('Dr Mona');
    expect(ogImageFor(s, 'doctor', 'doctor:mona')).toBe('https://cdn.example/mona.jpg');
    expect(ogImageFor(s, 'doctor', 'doctor:other')).toBe('/og/doctor.png');
    expect(ogImageFor(s, 'hub')).toBe('/og/default.png');
    expect(templatesOf(s).en.doctor).toEqual({ title: 'T {name}' });
    expect(mergeTemplates({ en: { doctor: { title: 'a', description: 'b' } } }, templatesOf(s)).en!.doctor).toEqual({ title: 'T {name}', description: 'b' });
  });
  it('structured data: switched-off types and aggregateRating are removed, @graph too', () => {
    const out = filterJsonLd([{ '@type': 'Physician', name: 'x', aggregateRating: { '@type': 'AggregateRating' } }, { '@type': 'BreadcrumbList' }, { '@graph': [{ '@type': 'BreadcrumbList' }, { '@type': 'Organization' }] }], s);
    expect(out).toEqual([{ '@type': 'Physician', name: 'x' }, { '@graph': [{ '@type': 'Organization' }] }]);
  });
  it('robots additions appear only on an indexable environment', () => {
    expect(buildRobots({ indexable: true, canonicalHost: 'https://kiorex.com', locales: ['ar', 'en'], extraDisallow: ['/en/eg/promo/'] })).toContain('Disallow: /en/eg/promo/');
    expect(buildRobots({ indexable: false, canonicalHost: 'https://kiorex.com', locales: ['ar', 'en'], extraDisallow: ['/x/'] })).toBe('# Non-production environment: not for indexing.\nUser-agent: *\nDisallow: /\n');
  });
  it('analytics: CSP opens the Google tag origins only when configured; the head carries inert JSON, never a script src', () => {
    expect(contentSecurityPolicy({ styleHashes: [] })).not.toContain('googletagmanager');
    expect(contentSecurityPolicy({ styleHashes: [], analytics: true })).toContain("script-src 'self' https://www.googletagmanager.com");
    const doc = composeDocument({ locale: 'en', cc: 'eg', canonical: 'https://kiorex.com/en/eg', alternates: [], indexable: true, title: 't', description: 'd', ogImage: 'https://kiorex.com/og.png', siteName: 'Kiorly', jsonLd: [], bodyHtml: '', state: { locale: 'en', cc: 'eg', type: 'home', path: '/en/eg', query: { page: 1, sort: null }, data: { kind: 'not-found', reason: 'x' } as never }, assets: { css: '', script: null, modulePreloads: [], fontPreloads: [] }, analytics: { ga4: 'G-TEST0000' }, verification: { yandex: 'abcdef0123456789' } }).html;
    expect(doc).toContain('<script type="application/json" id="kx-analytics">');
    expect(doc).toContain('<meta name="yandex-verification" content="abcdef0123456789">');
    expect(doc).not.toContain('googletagmanager.com/gtag');
  });
});

describe('SEO settings: access and signature', () => {
  it('Kiorly marketplace marketing edits the marketplace, Kiorly marketing edits the Kiorly site, ops reads both', () => {
    expect(canWrite(['ops_admin', 'marketing'], 'kiorly-marketplace')).toBe(true);
    expect(canWrite(['ops_admin', 'marketing'], 'kiorly-site')).toBe(false);
    expect(canWrite(['kiorly_marketing'], 'kiorly-site')).toBe(true);
    expect(canRead(['ops_admin'], 'kiorly-site')).toBe(true); expect(canWrite(['ops_admin'], 'kiorly-site')).toBe(false);
    expect(canRead(['finance'], 'kiorly-marketplace')).toBe(false);
  });
  it('the signature covers the exact body', () => {
    const key = 'k'.repeat(32); const body = '{"a":1}';
    expect(verifySeoBody(body, signSeoBody(body, key), key)).toBe(true);
    expect(verifySeoBody('{"a":2}', signSeoBody(body, key), key)).toBe(false);
    expect(verifySeoBody(body, undefined, key)).toBe(false);
  });
});

/** In-memory Prisma for the version lifecycle (direct sections, maker-checker, rollback, read errors). */
function fakePrisma() {
  const rows: Record<string, unknown>[] = []; const audits: Record<string, unknown>[] = []; let n = 0;
  const match = (r: Record<string, unknown>, w: Record<string, unknown> = {}) => Object.entries(w).every(([k, v]) => r[k] === v);
  const t = {
    seoSettingVersion: {
      findMany: async ({ where, orderBy }: { where: Record<string, unknown>; orderBy?: unknown }) => rows.filter((r) => match(r, where)).sort((a, b) => (Array.isArray(orderBy) ? 0 : (b.version as number) - (a.version as number))),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.filter((r) => match(r, where)).sort((a, b) => (b.version as number) - (a.version as number))[0] ?? null,
      findUnique: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id)!,
      count: async ({ where }: { where: Record<string, unknown> }) => rows.filter((r) => match(r, where)).length,
      create: async ({ data }: { data: Record<string, unknown> }) => { const r = { id: `v${++n}`, createdAt: new Date(), decidedBy: null, decidedAt: null, reason: null, decisionNote: null, ...data }; rows.push(r); return r; },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(rows.find((r) => r.id === where.id)!, data),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => { const m = rows.filter((r) => match(r, where)); m.forEach((r) => Object.assign(r, data)); return { count: m.length }; },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; } },
  };
  return { prisma: { ...t, $transaction: async (fn: (tx: typeof t) => Promise<unknown>) => fn(t) }, rows, audits };
}
const maker = { sub: 'm1', roles: ['ops_admin', 'marketing'] };
const checker = { sub: 'm2', roles: ['ops_admin', 'marketing'] };

describe('SEO settings: version lifecycle', () => {
  it('a direct section is live at once and supersedes the previous version; every write is audited', async () => {
    const f = fakePrisma(); const svc = new SeoSettingsService(f.prisma as never);
    await svc.propose(maker as never, 'kiorly-marketplace', 'verification', { payload: { google: 'abcdefgh1234' }, reason: 'GSC property' });
    await svc.propose(maker as never, 'kiorly-marketplace', 'VERIFICATION', { payload: { google: 'zzzzzzzz9999' }, reason: 'new token' });
    expect(f.rows.map((r) => r.status)).toEqual(['SUPERSEDED', 'ACTIVE']);
    expect((await svc.effective('kiorly-marketplace')).verification.google).toBe('zzzzzzzz9999');
    expect(f.audits.map((a) => a.action)).toEqual(['seo.settings.activated', 'seo.settings.activated']);
  });
  it('redirects wait for a different person; the maker cannot approve; one pending at a time; rollback re-enters approval', async () => {
    const f = fakePrisma(); const svc = new SeoSettingsService(f.prisma as never);
    const p = await svc.propose(maker as never, 'kiorly-marketplace', 'REDIRECTS', { payload: { rules: [{ from: '/en/eg/a', to: '/en/eg/b', status: 301 }] }, reason: 'renamed page' });
    expect(p.status).toBe('PENDING_APPROVAL');
    expect((await svc.effective('kiorly-marketplace')).redirects.rules).toEqual([]);
    await expect(svc.approve(maker as never, p.id)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'MAKER_CANNOT_DECIDE' }) });
    await expect(svc.propose(checker as never, 'kiorly-marketplace', 'REDIRECTS', { payload: { rules: [] }, reason: 'other' })).rejects.toMatchObject({ response: expect.objectContaining({ code: 'PENDING_EXISTS' }) });
    await svc.approve(checker as never, p.id, 'ok');
    expect((await svc.effective('kiorly-marketplace')).redirects.rules).toHaveLength(1);
    const rb = await svc.rollback(checker as never, 'kiorly-marketplace', 'REDIRECTS', { version: 1, reason: 'again' });
    expect(rb.status).toBe('PENDING_APPROVAL');
  });
  it('the Kiorly marketplace marketing role cannot touch the Kiorly site; invalid payloads and missing reasons are refused', async () => {
    const f = fakePrisma(); const svc = new SeoSettingsService(f.prisma as never);
    await expect(svc.propose(maker as never, 'kiorly-site', 'META', { payload: { routes: {} }, reason: 'x y z' })).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SEO_FORBIDDEN' }) });
    await expect(svc.propose(maker as never, 'kiorly-marketplace', 'META', { payload: { routes: { doctor: { en: { title: '{x}' } } } }, reason: 'x y z' })).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SEO_SETTINGS_INVALID' }) });
    await expect(svc.propose(maker as never, 'kiorly-marketplace', 'META', { payload: { routes: {} } })).rejects.toMatchObject({ response: expect.objectContaining({ code: 'REASON_REQUIRED' }) });
  });
  it('a read failure serves the safe defaults, never an error', async () => {
    const svc = new SeoSettingsService({ seoSettingVersion: { findMany: async () => { throw new Error('db down'); } } } as never);
    const e = await svc.effective('kiorly-site');
    expect(e.indexing.routes).toEqual({}); expect(e.redirects.rules).toEqual([]); expect(e.contract).toBe('kiorex.seo-settings.v1');
  });
});
