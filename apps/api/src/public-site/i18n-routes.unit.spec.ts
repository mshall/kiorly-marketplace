import { composeDocument, OG_LOCALE } from './head';
import { aliasRedirectTarget, looseRedirectTarget } from './loose-path';
import { aliasKey, PLACE_BY_ALIAS, SPECIALTY_BY_ALIAS } from './loose-aliases';
import { parseLocaleList } from './site.config';
import { parseShardName, shardName } from './sitemap.xml';
import { SiteRenderer } from './ssr-renderer';
import {
  BASE_LOCALES, buildPath, hreflangAlternates, I18N_CACHE_VERSION, isBaseLocale, LOCALES, negotiateLocale, pageCacheKey, parsePublicPath, pathOfCacheKey, PUBLIC_PREFIX, switchLocale,
} from './url-policy';

/**
 * KIORLY_I18N_FR_ES W2-MP-ROUTES: fr and es routes follow the ar and en conventions. Language is the FIRST path segment, the country the second (`/es/` is never Spain).
 * Deterministic: no clock, no network, no database.
 */
const ok = (p: string) => { const r = parsePublicPath(p); if (r.kind !== 'match') throw new Error(`${p}: ${r.kind}`); return r.value; };

describe('four-language route table', () => {
  it('serves the four contract languages in registry order and keeps ar and en as the base', () => {
    expect([...LOCALES]).toEqual(['ar', 'en', 'fr', 'es']);
    expect([...BASE_LOCALES]).toEqual(['ar', 'en']);
    expect(isBaseLocale('ar')).toBe(true);
    expect(isBaseLocale('fr')).toBe(false);
  });

  it('parses /fr and /es with the same route shapes as /ar and /en', () => {
    expect(ok('/fr/eg')).toMatchObject({ type: 'home', locale: 'fr', cc: 'eg', rest: '' });
    expect(ok('/es/eg')).toMatchObject({ type: 'home', locale: 'es', cc: 'eg', rest: '' });
    expect(ok('/fr/eg/doctors/cardiology/cairo')).toMatchObject({ type: 'city', locale: 'fr', params: { specialty: 'cardiology', city: 'cairo' } });
    expect(ok('/es/eg/doctor/sara-hassan')).toMatchObject({ type: 'doctor', locale: 'es', params: { slug: 'sara-hassan' } });
    expect(ok('/es/eg/home-nursing/cairo/maadi')).toMatchObject({ type: 'care-district', locale: 'es' });
    expect(ok('/fr/eg/locations/cairo')).toMatchObject({ type: 'city-hub', locale: 'fr' });
    expect(parsePublicPath('/fr/eg/preferences')).toEqual({ kind: 'spa', page: 'preferences' });
    expect(parsePublicPath('/es/eg/invite/abc123')).toEqual({ kind: 'spa', page: 'invite/:code' });
  });

  it('keeps the old ar and en links, normalisation redirects and unknown languages exactly as before', () => {
    expect(ok('/ar/eg/doctors/cardiology')).toMatchObject({ locale: 'ar', type: 'hub' });
    expect(ok('/en/eg/clinic/nile-clinic')).toMatchObject({ locale: 'en', type: 'clinic' });
    expect(parsePublicPath('/EN/eg/Doctor/Sara-Hassan')).toEqual({ kind: 'redirect', to: '/en/eg/doctor/sara-hassan', reason: 'case' });
    expect(parsePublicPath('/ES/EG/Doctor/Sara-Hassan')).toEqual({ kind: 'redirect', to: '/es/eg/doctor/sara-hassan', reason: 'case' });
    expect(parsePublicPath('/fr/eg/')).toEqual({ kind: 'redirect', to: '/fr/eg', reason: 'trailing-slash' });
    for (const p of ['/de/eg', '/pt/eg', '/zh/eg', '/fra/eg', '/f/eg', '/search', '/']) expect(parsePublicPath(p).kind).toBe('none');
  });

  it('/es/ is never read as the country Spain: language is segment one, the market segment two', () => {
    for (const p of ['/es', '/es/', '/es/doctors/cardiology', '/fr', '/fr/doctors']) expect(parsePublicPath(p).kind).toBe('none');
    expect(ok('/es/es')).toMatchObject({ locale: 'es', cc: 'es' }); // Spanish language in a market coded "es": still language first
    expect(ok('/fr/fr')).toMatchObject({ locale: 'fr', cc: 'fr' });
    expect(ok('/es/eg')).toMatchObject({ locale: 'es', cc: 'eg' });
    expect(PUBLIC_PREFIX.exec('/es/eg/doctors/x')?.slice(1, 3)).toEqual(['es', 'eg']);
    expect(buildPath('es', 'EG', 'home')).toBe('/es/eg');
    expect(buildPath('fr', 'EG', 'hub', { specialty: 'cardiology' })).toBe('/fr/eg/doctors/cardiology');
    expect(switchLocale('/ar/eg/doctors/cardiology', 'fr')).toBe('/fr/eg/doctors/cardiology');
    expect(switchLocale('/es/eg/doctor/es-doc', 'en')).toBe('/en/eg/doctor/es-doc'); // only the first segment moves
  });
});

describe('hreflang with x-default', () => {
  it('the default (production) set is exactly what it was before: ar, en, x-default', () => {
    expect(hreflangAlternates('https://kiorly.test', 'EG', 'doctor/sara-hassan')).toEqual([
      { hreflang: 'ar', href: 'https://kiorly.test/ar/eg/doctor/sara-hassan' },
      { hreflang: 'en', href: 'https://kiorly.test/en/eg/doctor/sara-hassan' },
      { hreflang: 'x-default', href: 'https://kiorly.test/ar/eg/doctor/sara-hassan' },
    ]);
  });
  it('a noindex fr page names itself in addition to the indexable set; indexable pages never offer it', () => {
    const fr = hreflangAlternates('https://kiorly.test', 'EG', 'doctor/sara-hassan', { self: 'fr' });
    expect(fr.map((a) => a.hreflang)).toEqual(['ar', 'en', 'fr', 'x-default']);
    expect(fr.find((a) => a.hreflang === 'fr')?.href).toBe('https://kiorly.test/fr/eg/doctor/sara-hassan');
    expect(hreflangAlternates('https://kiorly.test', 'EG', 'doctor/sara-hassan', { self: 'ar' }).map((a) => a.hreflang)).toEqual(['ar', 'en', 'x-default']);
  });
  it('once reviewed, all four are offered, fully qualified and self-referencing, with one x-default', () => {
    const all = hreflangAlternates('https://kiorly.test/', 'eg', 'locations/cairo', { locales: LOCALES });
    expect(all.map((a) => a.hreflang)).toEqual(['ar', 'en', 'fr', 'es', 'x-default']);
    for (const a of all.filter((x) => x.hreflang !== 'x-default')) expect(a.href).toBe(`https://kiorly.test/${a.hreflang}/eg/locations/cairo`);
    expect(all.at(-1)).toEqual({ hreflang: 'x-default', href: 'https://kiorly.test/ar/eg/locations/cairo' });
    expect(hreflangAlternates('https://kiorly.test', 'eg', '', { locales: LOCALES, rootSelector: true }).at(-1)?.href).toBe('https://kiorly.test/');
  });
});

describe('locale negotiation never serves one locale to another', () => {
  const served = ['ar', 'en', 'fr'] as const;
  it('only a SERVED language can win; q-values, regions and the wildcard follow the contract', () => {
    expect(negotiateLocale({ acceptLanguage: 'fr-CA,fr;q=0.9,en;q=0.5', served })).toBe('fr');
    expect(negotiateLocale({ acceptLanguage: 'es-MX,es;q=0.9,en;q=0.4', served })).toBe('en'); // es not served: next best
    expect(negotiateLocale({ acceptLanguage: 'es-419', served })).toBe('ar'); // nothing served matches: the default
    expect(negotiateLocale({ acceptLanguage: 'fr', served: ['ar', 'en'] })).toBe('ar');
    expect(negotiateLocale({ acceptLanguage: 'fr' })).toBe('ar'); // default served set is ar and en
    expect(negotiateLocale({ acceptLanguage: '*', served })).toBe('ar');
    expect(negotiateLocale({ acceptLanguage: 'fr;q=0, en;q=0.1', served })).toBe('en'); // q=0 is "not acceptable"
  });
  it('the kx-lang cookie wins when it names a served language and is ignored otherwise', () => {
    expect(negotiateLocale({ cookie: 'a=1; kx-lang=fr', acceptLanguage: 'en', served })).toBe('fr');
    expect(negotiateLocale({ cookie: 'kx-lang=es', acceptLanguage: 'en', served })).toBe('en');
    expect(negotiateLocale({ cookie: 'kx-lang=frx', served })).toBe('ar');
    expect(negotiateLocale({ cookie: 'kx-lang=en' })).toBe('en');
  });
  it('hostile or oversized headers resolve to the default and never throw', () => {
    expect(negotiateLocale({ acceptLanguage: '__proto__;q=1,' + 'x'.repeat(5000), served })).toBe('ar');
    expect(negotiateLocale({ acceptLanguage: '../../etc/passwd', cookie: 'kx-lang=../x', served })).toBe('ar');
    expect(negotiateLocale({ acceptLanguage: null, cookie: null })).toBe('ar');
  });
});

describe('page cache key includes language and version', () => {
  it('differs per language even for the same path, carries the version, and reduces to the public path for a CDN purge', () => {
    const k = pageCacheKey('fr', '/fr/eg/doctors/cardiology', { page: 2, sort: 'fee' });
    expect(k).toBe(`${I18N_CACHE_VERSION}|fr|/fr/eg/doctors/cardiology?page=2&sort=fee`);
    expect(pageCacheKey('es', '/x', { page: 1, sort: null })).not.toBe(pageCacheKey('fr', '/x', { page: 1, sort: null }));
    expect(pathOfCacheKey(k)).toBe('/fr/eg/doctors/cardiology');
    expect(pathOfCacheKey(`${k}|x:exp1:b`)).toBe('/fr/eg/doctors/cardiology');
    expect(pathOfCacheKey('/en/eg?page=3')).toBe('/en/eg'); // an unversioned key keeps working
  });
});

describe('served and indexable language switches', () => {
  it('default to ar and en; fr and es are added only by an explicit allowlisted value; ar and en can never be switched off', () => {
    expect([...parseLocaleList(undefined)]).toEqual(['ar', 'en']);
    expect([...parseLocaleList('')]).toEqual(['ar', 'en']);
    expect([...parseLocaleList('fr')]).toEqual(['ar', 'en', 'fr']);
    expect([...parseLocaleList(' es , FR ')]).toEqual(['ar', 'en', 'fr', 'es']);
    expect([...parseLocaleList('de,pt,__proto__,../x,fr;q=1')]).toEqual(['ar', 'en']);
    expect([...parseLocaleList('fr', ['ar', 'en'])]).toEqual(['ar', 'en']); // indexable can never exceed served
  });
  it('the base renderer answers ar and en only: a bundle must declare fr and es before they are rendered', () => {
    class Fake extends SiteRenderer { available() { return true; } async render() { return { html: '', meta: { title: '', description: '' }, jsonLd: [] }; } assets() { return { css: '', script: null, modulePreloads: [], fontPreloads: [] }; } spaShell() { return null; } }
    expect([...new Fake().locales()]).toEqual(['ar', 'en']);
  });
});

describe('head tags for fr and es', () => {
  const base = { cc: 'eg', ogImage: 'https://kiorly.test/og.png', siteName: 'Kiorly', jsonLd: [], bodyHtml: '<h1>x</h1>', assets: { css: '', script: null, modulePreloads: [], fontPreloads: [] } };
  const state = (locale: 'ar' | 'en' | 'fr' | 'es') => ({ locale, cc: 'eg', type: 'home', path: `/${locale}/eg`, query: { page: 1, sort: null }, data: { kind: 'not-found' as const, reason: 'x' } });
  it('fr: lang, ltr, self canonical, og:locale fr_FR, alternates only from the offered set, noindex while not indexable', () => {
    const alt = hreflangAlternates('https://kiorly.test', 'EG', '', { self: 'fr' });
    const { html } = composeDocument({ ...base, locale: 'fr', canonical: 'https://kiorly.test/fr/eg', alternates: alt, indexable: false, title: 'Accueil', description: 'Description', state: state('fr') });
    expect(html).toContain('<html lang="fr" dir="ltr">');
    expect(html).toContain('<link rel="canonical" href="https://kiorly.test/fr/eg">');
    expect(html).toContain('<link rel="alternate" hreflang="fr" href="https://kiorly.test/fr/eg">');
    expect(html).toContain('<link rel="alternate" hreflang="x-default" href="https://kiorly.test/ar/eg">');
    expect(html).toContain('<meta property="og:locale" content="fr_FR">');
    expect(html).toContain('<meta property="og:locale:alternate" content="ar_EG"><meta property="og:locale:alternate" content="en_US">');
    expect(html).not.toContain('es_ES');
    expect(html).toContain('<meta name="robots" content="noindex,follow">');
  });
  it('es and the unchanged ar and en tags', () => {
    expect(composeDocument({ ...base, locale: 'es', canonical: 'https://kiorly.test/es/eg', alternates: [], indexable: false, title: 'Inicio', description: 'D', state: state('es') }).html).toContain('<html lang="es" dir="ltr"><head>');
    expect(OG_LOCALE).toEqual({ ar: 'ar_EG', en: 'en_US', fr: 'fr_FR', es: 'es_ES' });
    const ar = composeDocument({ ...base, locale: 'ar', canonical: 'https://kiorly.test/ar/eg', alternates: [], indexable: true, title: 'T', description: 'D', state: state('ar') }).html;
    expect(ar).toContain('<html lang="ar" dir="rtl">');
    expect(ar).toContain('<meta property="og:locale" content="ar_EG"><meta property="og:locale:alternate" content="en_US">');
  });
});

describe('sitemap shard names for four languages', () => {
  it('round-trip for every language and reject anything outside the contract list', () => {
    for (const l of LOCALES) expect(parseShardName(shardName('hub', 'EG', l, 1))).toEqual({ type: 'hub', cc: 'eg', locale: l, n: 1 });
    expect(parseShardName('same-day-eg-es-3.xml')).toEqual({ type: 'same-day', cc: 'eg', locale: 'es', n: 3 });
    for (const bad of ['doctor-eg-pt-1.xml', 'doctor-eg-de-1.xml', 'doctor-eg-fr-1.xml.gz', '../doctor-eg-fr-1.xml', 'doctor-eg-FR-1.xml']) expect(parseShardName(bad)).toBeNull();
  });
});

describe('loose URLs in French and Spanish', () => {
  const enc = encodeURIComponent;
  it('resolve accented and translated names to the language-neutral canonical segments, keeping the language of the link', () => {
    expect(looseRedirectTarget('/fr/eg/doctors/Cardiologie')).toBe('/fr/eg/doctors/cardiology');
    expect(looseRedirectTarget(`/es/eg/doctors/${enc('Cardiología')}`)).toBe('/es/eg/doctors/cardiology');
    expect(looseRedirectTarget(`/fr/eg/doctors/${enc('Médecine interne')}/Le-Caire`)).toBe('/fr/eg/doctors/internal-medicine/cairo');
    expect(looseRedirectTarget(`/es/eg/locations/${enc('El Cairo')}`)).toBe('/es/eg/locations/cairo');
    expect(looseRedirectTarget('/fr/eg/locations/Alexandrie')).toBe('/fr/eg/locations/alexandria');
    expect(looseRedirectTarget(`/es/eg/locations/${enc('Alejandría')}`)).toBe('/es/eg/locations/alexandria');
    expect(looseRedirectTarget(`/fr/eg/doctors/${enc('Pédiatrie')}`)).toBe('/fr/eg/doctors/paediatrics');
    expect(looseRedirectTarget(`/es/eg/doctors/cardiology/${enc('Guiza')}`)).toBe('/es/eg/doctors/cardiology/giza');
    expect(looseRedirectTarget(`/fr/eg/doctor/${enc('Hôpital-Saint-Joseph')}`)).toBe('/fr/eg/doctor/hopital-saint-joseph');
    expect(looseRedirectTarget(`/es/eg/doctor/${enc('Niño-Jesús')}`)).toBe('/es/eg/doctor/nino-jesus');
  });
  it('keeps the Arabic and English behaviour and leaves clean, unknown and unsupported-language URLs alone', () => {
    expect(looseRedirectTarget(`/ar/eg/doctors/${enc('القلب')}`)).toBe('/ar/eg/doctors/cardiology');
    expect(looseRedirectTarget('/en/eg/doctors/Internal_Medicine')).toBe('/en/eg/doctors/internal-medicine');
    expect(looseRedirectTarget('/fr/eg/doctors/cardiology')).toBeNull();
    expect(looseRedirectTarget('/es/eg')).toBeNull();
    expect(looseRedirectTarget(`/es/eg/doctors/${enc('???')}`)).toBeNull();
    expect(looseRedirectTarget('/es')).toBeNull();
    expect(looseRedirectTarget('/de/eg/doctors/Cardiologie')).toBeNull();
  });
  it('a well-formed listing URL with a French or Spanish spelling answers one redirect to the canonical segments; entity slugs and canonical URLs never move', () => {
    expect(aliasRedirectTarget('/fr/eg/doctors/cardiologie')).toBe('/fr/eg/doctors/cardiology');
    expect(aliasRedirectTarget('/fr/eg/doctors/cardiologie/le-caire')).toBe('/fr/eg/doctors/cardiology/cairo');
    expect(aliasRedirectTarget('/es/eg/doctors/cardiologia/el-cairo/ciudad-nasr')).toBe('/es/eg/doctors/cardiology/cairo/nasr-city');
    expect(aliasRedirectTarget('/es/eg/locations/alejandria')).toBe('/es/eg/locations/alexandria');
    expect(aliasRedirectTarget('/fr/eg/same-day/pediatrie')).toBe('/fr/eg/same-day/paediatrics');
    expect(aliasRedirectTarget('/fr/eg/doctors/cardiology/cairo')).toBeNull();
    expect(aliasRedirectTarget('/ar/eg/doctors/cardiology')).toBeNull();
    expect(aliasRedirectTarget('/fr/eg/doctor/dentiste')).toBeNull(); // a doctor slug is an entity, never aliased
    expect(aliasRedirectTarget('/fr/eg/clinic/le-caire')).toBeNull();
    expect(aliasRedirectTarget('/fr/eg')).toBeNull();
    expect(aliasRedirectTarget('/de/eg/doctors/cardiologie')).toBeNull();
  });
  it('aliases are unambiguous: no alias key points at two segments, and every alias resolves to a real route segment', () => {
    const seen = new Map<string, string>();
    for (const [k, v] of [...SPECIALTY_BY_ALIAS, ...PLACE_BY_ALIAS]) { expect(seen.get(k) ?? v).toBe(v); seen.set(k, v); expect(v).toMatch(/^[a-z0-9-]{2,60}$/); }
    const canonical = new Set([...SPECIALTY_BY_ALIAS.values(), ...PLACE_BY_ALIAS.values()]);
    for (const c of canonical) expect(SPECIALTY_BY_ALIAS.has(c) || PLACE_BY_ALIAS.has(c)).toBe(false); // a canonical segment is never an alias key: no redirect loop
    expect(aliasKey("L'Hôpital  Saint-Joseph")).toBe('lhopital saint joseph');
    expect(aliasKey('Œuvre ß')).toBe('oeuvre ss');
  });
});
