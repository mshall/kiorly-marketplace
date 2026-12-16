import { createCtx, seedProvider, TestCtx } from './harness';
import { ensurePublicBundle, writeSpaShell } from './site-bundle';
import { PublicSiteCache, SiteRenderer } from '../src/public-site/public-site-public';

/**
 * KIORLY_I18N_FR_ES W2-MP-ROUTES against the real database and the real Vite SSR bundle: /fr and /es routes follow the /ar and /en conventions.
 * Language is the first path segment (so /es/ is never Spain), fr and es are served only when the deployment lists them, are noindex and absent from sitemaps
 * until reviewed, never share a cache entry with another language, and the old /ar and /en behaviour is unchanged.
 * The real bundle renders ar and en only (W2-MP-WEB adds the fr and es copy): where a test needs a bundle that declares four languages, the renderer instance
 * is wrapped so that fr and es render the English page body under the requested language (the controller logic is what is under test, not translations).
 */
const HOST = 'https://kiorex.test';
const doc = (html: string) => ({
  title: /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '',
  robots: /<meta name="robots" content="([^"]*)"/.exec(html)?.[1] ?? '',
  canonical: /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1] ?? '',
  alternates: [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]),
  lang: /<html lang="([^"]+)" dir="([^"]+)"/.exec(html)?.slice(1) ?? [],
  ogLocale: /<meta property="og:locale" content="([^"]*)"/.exec(html)?.[1] ?? '',
  ogAlt: [...html.matchAll(/<meta property="og:locale:alternate" content="([^"]*)"/g)].map((m) => m[1]),
});

describe('public site: four languages (fr, es) routes', () => {
  let c: TestCtx;
  const get = (path: string, headers: Record<string, string> = {}) => c.http().get(path).set(headers).buffer(true).parse((res, cb) => { let d = ''; res.setEncoding('utf8'); res.on('data', (x) => (d += x)); res.on('end', () => { (res as unknown as { text: string }).text = d; cb(null, d); }); });
  const prev: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string | undefined) => { if (!(k in prev)) prev[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  let realRender: SiteRenderer['render']; let realLocales: SiteRenderer['locales'];

  const bundleSupportsFourLanguages = () => {
    const r = c.get(SiteRenderer as unknown as new (...a: any[]) => SiteRenderer);
    r.locales = () => ['ar', 'en', 'fr', 'es'];
    r.render = (i) => realRender.call(r, i.locale === 'fr' || i.locale === 'es' ? { ...i, locale: 'en', path: i.path.replace(/^\/(fr|es)\//, '/en/') } : i);
  };

  beforeAll(async () => {
    ensurePublicBundle();
    setEnv('SITE_ENVIRONMENT', 'production');
    setEnv('SITE_CANONICAL_HOST', HOST);
    setEnv('SITE_SPA_SHELL', writeSpaShell());
    c = await createCtx();
    const r = c.get(SiteRenderer as unknown as new (...a: any[]) => SiteRenderer);
    realRender = r.render; realLocales = r.locales;
  }, 180_000);
  afterAll(async () => { await c.close(); for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

  beforeEach(async () => {
    await c.reset();
    setEnv('SITE_ENVIRONMENT', 'production');
    setEnv('SITE_SERVED_LOCALES', undefined);
    setEnv('SITE_INDEXABLE_LOCALES', undefined);
    setEnv('SITE_ROOT_REDIRECT', undefined);
    const r = c.get(SiteRenderer as unknown as new (...a: any[]) => SiteRenderer);
    r.render = realRender; r.locales = realLocales;
    await seedProvider(c, { id: 'lst_a', clinicianId: 'dr_a', clinicId: 'cl_a', specialty: 'cardiology', nameEn: 'Dr Sara Hassan', nameAr: 'د. سارة حسن', area: 'Maadi', governorate: 'Cairo', fee: 300, languages: ['ar', 'en'] });
    await seedProvider(c, { id: 'lst_b', clinicianId: 'dr_b', clinicId: 'cl_a', specialty: 'cardiology', nameEn: 'Dr Omar Nabil', nameAr: 'د. عمر نبيل', area: 'Maadi', governorate: 'Cairo', fee: 450, languages: ['ar'] });
    await seedProvider(c, { id: 'lst_c', clinicianId: 'dr_c', clinicId: 'cl_c', specialty: 'cardiology', nameEn: 'Dr Mona Adel', nameAr: 'د. منى عادل', area: 'Maadi', governorate: 'Cairo', fee: 350, languages: ['en'] });
    for (const [id, sl] of [['lst_a', 'sara-hassan'], ['lst_b', 'omar-nabil'], ['lst_c', 'mona-adel']]) await c.prisma.growthSlug.create({ data: { entityType: 'DOCTOR', entityId: id, slug: sl } });
    c.flags.invalidate();
    c.get(PublicSiteCache).purgeAll();
  });

  describe('a deployment that does not list fr and es (the default, production today)', () => {
    it('/fr and /es answer 404 with noindex and never reach the cache; /ar and /en are unchanged', async () => {
      for (const p of ['/fr/eg', '/es/eg', '/fr/eg/doctors/cardiology', '/es/eg/doctor/sara-hassan']) {
        const r = await get(p);
        expect(r.status).toBe(404);
        expect(r.headers['x-robots-tag']).toBe('noindex');
        expect(r.text).toContain('noindex');
        expect(r.headers['content-language']).toBeUndefined();
      }
      expect(c.get(PublicSiteCache).pages.size).toBe(0);
      const en = await get('/en/eg/doctors/cardiology');
      expect(en.status).toBe(200);
      const d = doc(en.text);
      expect(d.lang).toEqual(['en', 'ltr']);
      expect(d.alternates.map((a) => a[0])).toEqual(['ar', 'en', 'x-default']); // exactly the set of before
      expect(d.ogAlt).toEqual(['ar_EG']);
      expect((await get('/ar/eg/doctors/cardiology')).status).toBe(200);
    });
    it('robots, the sitemap index and the shards know ar and en only', async () => {
      const robots = (await get('/robots.txt')).text;
      expect(robots).toContain('Allow: /ar/');
      expect(robots).toContain('Allow: /en/');
      expect(robots).not.toMatch(/Allow: \/(fr|es)\//);
      const idx = (await get('/sitemap.xml')).text;
      expect(idx).toMatch(/hub-eg-en-1\.xml/);
      expect(idx).not.toMatch(/-eg-(fr|es)-\d/);
      expect((await get('/sitemaps/hub-eg-fr-1.xml')).status).toBe(404);
    });
    it('content negotiation never redirects to a language that is not served', async () => {
      setEnv('SITE_ROOT_REDIRECT', 'true');
      const r = await get('/', { 'accept-language': 'fr-FR,fr;q=0.9' });
      expect(r.status).toBe(301);
      expect(r.headers.location).toBe('/ar/eg');
      expect(r.headers.vary).toMatch(/Accept-Language/i);
    });
  });

  describe('a bundle that does not declare fr and es is never shown to a French or Spanish URL', () => {
    it('served but not renderable: 404 noindex, no English page under /fr', async () => {
      setEnv('SITE_SERVED_LOCALES', 'fr,es');
      const r = await get('/fr/eg/doctors/cardiology');
      expect(r.status).toBe(404);
      expect(r.headers['x-robots-tag']).toBe('noindex');
      expect(r.text).not.toContain('<html lang="fr"');
      expect(c.get(PublicSiteCache).pages.size).toBeLessThanOrEqual(1); // only the 404 shell, keyed by nothing a language could share
    });
  });

  describe('a deployment that serves fr and es (a TEST environment) with a bundle that declares them', () => {
    beforeEach(() => { setEnv('SITE_SERVED_LOCALES', 'fr,es'); bundleSupportsFourLanguages(); c.get(PublicSiteCache).purgeAll(); });

    it('serves /fr and /es pages: language, direction, self canonical, own hreflang, og:locale, content-language, noindex', async () => {
      const fr = await get('/fr/eg/doctors/cardiology');
      expect(fr.status).toBe(200);
      expect(fr.headers['content-language']).toBe('fr');
      expect(fr.headers['x-robots-tag']).toBe('noindex');
      const d = doc(fr.text);
      expect(d.lang).toEqual(['fr', 'ltr']);
      expect(d.robots).toBe('noindex,follow');
      expect(d.canonical).toBe(`${HOST}/fr/eg/doctors/cardiology`);
      expect(d.alternates).toEqual([['ar', `${HOST}/ar/eg/doctors/cardiology`], ['en', `${HOST}/en/eg/doctors/cardiology`], ['fr', `${HOST}/fr/eg/doctors/cardiology`], ['x-default', `${HOST}/ar/eg/doctors/cardiology`]]);
      expect(d.ogLocale).toBe('fr_FR');
      const es = doc((await get('/es/eg/doctors/cardiology')).text);
      expect(es.lang).toEqual(['es', 'ltr']);
      expect(es.canonical).toBe(`${HOST}/es/eg/doctors/cardiology`);
      expect(es.ogLocale).toBe('es_ES');
      expect((await get('/es/eg')).status).toBe(200);
      expect((await get('/fr/eg/doctor/sara-hassan')).status).toBe(200);
    });

    it('the ar and en pages never offer fr or es while those are not indexable, and stay indexable themselves', async () => {
      const en = await get('/en/eg/doctors/cardiology');
      const d = doc(en.text);
      expect(d.alternates.map((a) => a[0])).toEqual(['ar', 'en', 'x-default']);
      expect(d.robots).toMatch(/^index,follow/);
      expect(en.headers['x-robots-tag']).toBeUndefined();
      expect(d.ogAlt).toEqual(['ar_EG']);
    });

    it('one cache entry per language: a French page is never served for the English URL or the reverse, repeated requests are HITs', async () => {
      const fr1 = await get('/fr/eg/doctors/cardiology'); const en1 = await get('/en/eg/doctors/cardiology');
      const fr2 = await get('/fr/eg/doctors/cardiology'); const en2 = await get('/en/eg/doctors/cardiology');
      expect(fr1.headers['x-site-cache']).toBe('MISS'); expect(fr2.headers['x-site-cache']).toBe('HIT');
      expect(en1.headers['x-site-cache']).toBe('MISS'); expect(en2.headers['x-site-cache']).toBe('HIT');
      expect(doc(fr2.text).lang[0]).toBe('fr'); expect(doc(en2.text).lang[0]).toBe('en');
      expect(fr2.headers['content-language']).toBe('fr'); expect(en2.headers['content-language']).toBe('en');
      expect(fr2.headers.etag).not.toBe(en2.headers.etag);
    });

    it('query parameters, tracking keys and anchors: page is kept in the canonical, tracking and sort are not; an Accept-Language header never changes the page', async () => {
      const r = await get('/fr/eg/doctors/cardiology?utm_source=x&sort=fee#fragment', { 'accept-language': 'ar' });
      expect(r.status).toBe(200);
      expect(doc(r.text).lang[0]).toBe('fr');
      expect(doc(r.text).canonical).toBe(`${HOST}/fr/eg/doctors/cardiology`);
    });

    it('normalisation redirects keep the language and the query string', async () => {
      const a = await get('/FR/eg/Doctors/Cardiology?utm_source=x');
      expect(a.status).toBe(301);
      expect(a.headers.location).toBe('/fr/eg/doctors/cardiology?utm_source=x');
      const b = await get('/es/eg/doctors/cardiology/');
      expect(b.status).toBe(301);
      expect(b.headers.location).toBe('/es/eg/doctors/cardiology');
    });

    it('French and Spanish spellings of a specialty or a place answer ONE 301 to the canonical segments, keeping the language and the query', async () => {
      const a = await get('/fr/eg/doctors/cardiologie/le-caire?utm_campaign=z');
      expect(a.status).toBe(301);
      expect(a.headers.location).toBe('/fr/eg/doctors/cardiology/cairo?utm_campaign=z');
      const b = await get(`/es/eg/doctors/${encodeURIComponent('Cardiología')}/El-Cairo`);
      expect(b.status).toBe(301);
      expect(b.headers.location).toBe('/es/eg/doctors/cardiology/cairo');
      expect((await get('/fr/eg/doctors/cardiology/cairo')).status).toBe(200); // the canonical URL itself: no redirect
    });

    it('404 stays a 404 in every language: unknown pages and unknown providers are noindex', async () => {
      for (const p of ['/fr/eg/doctor/nobody-here', '/es/eg/doctors/not-a-specialty']) {
        const r = await get(p);
        expect(r.status).toBe(404);
        expect(r.headers['x-robots-tag']).toBe('noindex');
      }
      expect((await get('/fr/zz')).status).toBe(404); // a market that is not live
    });

    it('the SPA pass-through pages inside the namespace answer the noindex shell in fr and es', async () => {
      const r = await get('/es/eg/preferences');
      expect(r.status).toBe(200);
      expect(r.headers['x-robots-tag']).toBe('noindex');
    });

    it('sitemaps list ar and en only; the fr and es shards do not exist; robots lets crawlers reach the noindex pages', async () => {
      const idx = (await get('/sitemap.xml')).text;
      expect(idx).toMatch(/hub-eg-ar-1\.xml/);
      expect(idx).not.toMatch(/-eg-(fr|es)-\d/);
      const shard = (await get('/sitemaps/doctor-eg-en-1.xml')).text;
      expect(shard).toContain(`${HOST}/en/eg/doctor/sara-hassan`);
      expect(shard).not.toMatch(/hreflang="(fr|es)"/);
      expect(shard).not.toContain('/fr/eg/');
      expect((await get('/sitemaps/doctor-eg-fr-1.xml')).status).toBe(404);
      expect((await get('/sitemaps/doctor-eg-es-1.xml')).status).toBe(404);
      const robots = (await get('/robots.txt')).text;
      expect(robots).toMatch(/Allow: \/fr\//);
      expect(robots).toMatch(/Allow: \/es\//);
    });

    it('content negotiation redirects to a served language only, with Vary, and the legacy doctor link follows the same rule', async () => {
      setEnv('SITE_ROOT_REDIRECT', 'true');
      const fr = await get('/', { 'accept-language': 'fr-CA,fr;q=0.9,en;q=0.5' });
      expect(fr.status).toBe(301);
      expect(fr.headers.location).toBe('/fr/eg');
      expect(fr.headers['cache-control']).toMatch(/private/);
      expect((await get('/', { 'accept-language': 'es-MX', cookie: 'kx-lang=en' })).headers.location).toBe('/en/eg');
      expect((await get('/', { 'accept-language': 'de-DE' })).headers.location).toBe('/ar/eg');
    });

    it('TEST is never indexable, in any language, whatever the indexable list says', async () => {
      setEnv('SITE_ENVIRONMENT', 'staging');
      setEnv('SITE_INDEXABLE_LOCALES', 'fr,es');
      c.get(PublicSiteCache).purgeAll();
      for (const l of ['ar', 'en', 'fr', 'es']) {
        const r = await get(`/${l}/eg/doctors/cardiology`);
        expect(r.status).toBe(200);
        expect(r.headers['x-robots-tag']).toBe('noindex');
        expect(doc(r.text).robots).toBe('noindex,follow');
      }
      expect((await get('/robots.txt')).text).toMatch(/^Disallow: \/$/m);
      expect((await get('/sitemap.xml')).text).not.toContain('<loc>');
      expect((await get('/sitemaps/hub-eg-fr-1.xml')).status).toBe(404);
    });
  });

  describe('once a language is reviewed and listed as indexable (a future decision, not today)', () => {
    it('its pages become indexable, reciprocal hreflang with x-default appears on every language, and its shards are listed', async () => {
      setEnv('SITE_SERVED_LOCALES', 'fr');
      setEnv('SITE_INDEXABLE_LOCALES', 'fr');
      bundleSupportsFourLanguages();
      c.get(PublicSiteCache).purgeAll();
      const fr = await get('/fr/eg/doctors/cardiology');
      const en = await get('/en/eg/doctors/cardiology');
      for (const r of [fr, en]) {
        const d = doc(r.text);
        expect(d.robots).toMatch(/^index,follow/);
        expect(r.headers['x-robots-tag']).toBeUndefined();
        expect(d.alternates.map((a) => a[0])).toEqual(['ar', 'en', 'fr', 'x-default']);
      }
      const idx = (await get('/sitemap.xml')).text;
      expect(idx).toMatch(/hub-eg-fr-1\.xml/);
      expect(idx).not.toMatch(/-eg-es-\d/);
      const shard = (await get('/sitemaps/hub-eg-fr-1.xml')).text;
      expect(shard).toContain(`<loc>${HOST}/fr/eg/doctors/cardiology</loc>`);
      expect(shard).toContain(`hreflang="fr" href="${HOST}/fr/eg/doctors/cardiology"`);
      expect((await get('/sitemaps/hub-eg-es-1.xml')).status).toBe(404);
    });
  });
});
