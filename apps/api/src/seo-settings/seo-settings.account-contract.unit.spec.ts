/**
 * Golden contract between this producer (`GET /api/v1/public/seo-settings/kiorly-site`) and its only consumer, the Kiorly site reader
 * (mshall/kiorly-account `apps/kiorly-site/src/seo-settings.ts`, `toSiteSeo`). The two sides were once renamed on different days and each
 * suite only checked its own literal, so the drift went unseen. This spec pins the exact contract id and the field paths the reader reads.
 * If the reader changes, change CONTRACT_ID / readerView here in the same rollout (merge order of the two repos does not matter).
 */
import { SeoSettingsService } from './seo-settings.service';

const CONTRACT_ID = 'kiorly.seo-settings.v1';
const SURFACE = 'kiorly-site';

const row = (section: string, version: number, payload: unknown) => ({ id: `${section}-${version}`, surface: SURFACE, section, version, status: 'ACTIVE', payload, checksum: 'x', createdBy: 'u', createdAt: new Date('2026-12-01T00:00:00Z'), decidedBy: null, decidedAt: null, reason: null, decisionNote: null });
const ROWS = [
  row('META', 3, { defaultOgImage: '/og/default.png', routes: { home: { en: { title: '{brand} care', description: 'Care with {brand}' }, ar: { title: 'كيورلي', description: 'رعاية' }, ogImage: '/og/home.webp' } }, entities: {} }),
  row('INDEXING', 2, { routes: { home: { indexable: true, sitemap: true } }, noindexPaths: ['/en/draft'], canonicalOverrides: [{ path: '/en/a', canonical: '/en/b' }], structuredData: { FAQPage: false } }),
  row('ROBOTS', 1, { disallow: ['/private-area'] }),
  row('REDIRECTS', 4, { rules: [{ from: '/old', to: '/new', status: 301 }, { from: '/gone', status: 410 }] }),
  row('VERIFICATION', 1, { google: 'abcdefgh12345678' }),
];

/** Exactly the paths the account reader looks at, as a plain projection (no logic: if the reader reads a new path, add it here). */
const readerView = (d: Record<string, any>) => ({
  contract: d.contract, surface: d.surface,
  homeEn: d.meta?.routes?.home?.en, homeAr: d.meta?.routes?.home?.ar, homeOg: d.meta?.routes?.home?.ogImage, defaultOg: d.meta?.defaultOgImage,
  homeIndexing: d.indexing?.routes?.home, noindexPaths: d.indexing?.noindexPaths, canonicalOverrides: d.indexing?.canonicalOverrides, structuredData: d.indexing?.structuredData,
  robotsDisallow: d.robots?.disallow, verification: d.verification, redirectRules: d.redirects?.rules, versions: d.versions,
});

describe('SEO settings: golden contract with the Kiorly site reader', () => {
  it('pins the contract id the reader requires', async () => {
    const svc = new SeoSettingsService({ seoSettingVersion: { findMany: async () => [] } } as never);
    expect(CONTRACT_ID).toBe('kiorly.seo-settings.v1');
    const e = await svc.effective(SURFACE);
    expect(e.contract).toBe(CONTRACT_ID);
    expect(e.surface).toBe(SURFACE);
    expect(JSON.parse((await svc.publicBody(SURFACE)).body).contract).toBe(CONTRACT_ID);
  });

  it('serves the exact field paths and shapes the reader validates (golden)', async () => {
    const svc = new SeoSettingsService({ seoSettingVersion: { findMany: async () => ROWS } } as never);
    const doc = JSON.parse((await svc.publicBody(SURFACE)).body);
    expect(readerView(doc)).toEqual({
      contract: 'kiorly.seo-settings.v1', surface: 'kiorly-site',
      homeEn: { title: '{brand} care', description: 'Care with {brand}' }, homeAr: { title: 'كيورلي', description: 'رعاية' }, homeOg: '/og/home.webp', defaultOg: '/og/default.png',
      homeIndexing: { indexable: true, sitemap: true }, noindexPaths: ['/en/draft'], canonicalOverrides: [{ path: '/en/a', canonical: '/en/b' }], structuredData: { FAQPage: false },
      robotsDisallow: ['/private-area'], verification: { google: 'abcdefgh12345678' },
      redirectRules: [{ from: '/old', to: '/new', status: 301 }, { from: '/gone', status: 410 }],
      versions: { META: 3, INDEXING: 2, ROBOTS: 1, REDIRECTS: 4, VERIFICATION: 1, ANALYTICS: 0 },
    });
    for (const k of ['contract', 'surface', 'meta', 'indexing', 'robots', 'redirects', 'verification', 'versions']) expect(doc).toHaveProperty(k);
  });
});
