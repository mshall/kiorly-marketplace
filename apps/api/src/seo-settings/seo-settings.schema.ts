/**
 * Marketing-editable SEO settings (founder request 3 Dec 2026). Pure: surfaces, sections, validation, defaults, merge and rendering helpers.
 *
 * SAFETY RULES (hold whatever is stored):
 *  - Settings can only NARROW indexing. A non-production environment is noindex whatever the settings say, and on production a page the
 *    thin-page guard, the lifecycle or the quality gate keeps out stays out: `indexable: true` means "default", never "force".
 *  - Robots additions only ADD Disallow lines; the base file (private prefixes, non-production Disallow: /) is never replaced.
 *  - Redirects are same-site paths only (no open redirect), no chains, no loops.
 *  - Titles and descriptions are plain text (no markup), with a closed list of placeholders.
 *  - Analytics IDs are format-checked placeholders for a consent-gated loader; no advertising pixel is supported on health pages.
 *  - ROBOTS and REDIRECTS are maker-checker (a different person approves); every other section is versioned and audited.
 */
import { canonicalJson } from '@kiorly/platform/canonical-json/canonical-json-public';
import { TEMPLATE_KEYS, TEMPLATE_PLACEHOLDERS } from '../growth/seo/seo-public';

export const SEO_SURFACES = ['kiorly-marketplace', 'kiorly-site'] as const;
export type SeoSurface = (typeof SEO_SURFACES)[number];
export const SEO_SECTIONS = ['META', 'INDEXING', 'ROBOTS', 'REDIRECTS', 'VERIFICATION', 'ANALYTICS'] as const;
export type SeoSection = (typeof SEO_SECTIONS)[number];
export const MAKER_CHECKER_SECTIONS: readonly SeoSection[] = ['ROBOTS', 'REDIRECTS'];
export const LOCALES = ['ar', 'en'] as const;
type Locale = (typeof LOCALES)[number];

/** Route keys per surface: the marketplace page types (same keys as the SEO growth templates), the Kiorly site's language pages. */
export const ROUTE_KEYS: Record<SeoSurface, readonly string[]> = { 'kiorly-marketplace': TEMPLATE_KEYS, 'kiorly-site': ['home'] };
export const PLACEHOLDERS: Record<SeoSurface, readonly string[]> = { 'kiorly-marketplace': TEMPLATE_PLACEHOLDERS, 'kiorly-site': ['brand'] };
/** Entity overrides (one provider, clinic, pharmacy, lab page): `type:slug`. Only the marketplace has entity pages. */
export const ENTITY_TYPES: Record<SeoSurface, readonly string[]> = { 'kiorly-marketplace': ['doctor', 'nurse', 'clinic', 'pharmacy', 'lab'], 'kiorly-site': [] };
/** Structured-data types a surface emits; a toggle can switch one OFF (absent or true = emitted as the code decides). */
export const SD_TYPES: Record<SeoSurface, readonly string[]> = {
  'kiorly-marketplace': ['Organization', 'WebSite', 'BreadcrumbList', 'CollectionPage', 'ItemList', 'Physician', 'Dentist', 'MedicalBusiness', 'MedicalClinic', 'Pharmacy', 'AggregateRating'],
  'kiorly-site': ['Organization', 'WebSite', 'WebPage', 'SoftwareApplication', 'FAQPage'],
};

export interface MetaText { title?: string; description?: string }
export interface MetaEntry { ar?: MetaText; en?: MetaText; ogImage?: string }
export interface MetaSettings { defaultOgImage?: string; routes: Record<string, MetaEntry>; entities: Record<string, MetaEntry> }
export interface IndexingSettings {
  routes: Record<string, { indexable?: boolean; sitemap?: boolean }>;
  noindexPaths: string[];
  canonicalOverrides: { path: string; canonical: string }[];
  structuredData: Record<string, boolean>;
}
export interface RobotsSettings { disallow: string[] }
export interface RedirectRule { from: string; to?: string; status: 301 | 410 }
export interface RedirectSettings { rules: RedirectRule[] }
export interface VerificationSettings { google?: string; bing?: string; yandex?: string }
export interface AnalyticsSettings { ga4?: string; gtm?: string }
export interface SeoSettings { meta: MetaSettings; indexing: IndexingSettings; robots: RobotsSettings; redirects: RedirectSettings; verification: VerificationSettings; analytics: AnalyticsSettings }
/** W2-CMS-1: reviewed French and Spanish meta text, present ONLY when KX_I18N_CMS_TRANSLATIONS is on and a translation is published, current and HUMAN_REVIEWED (SEO is indexable text). Keys are `routes:<route>` and `entities:<type:slug>`. */
export type SeoTranslations = Partial<Record<'fr' | 'es', Record<string, { title?: string; description?: string }>>>;
export interface EffectiveSeoSettings extends SeoSettings { surface: SeoSurface; contract: 'kiorly.seo-settings.v1'; versions: Record<SeoSection, number>; updatedAt: string | null; translations?: SeoTranslations }

/** Safe defaults: nothing overridden, nothing added. The products' own code decides everything until Marketing changes a section. */
export const SECTION_DEFAULTS = (): SeoSettings => ({
  meta: { routes: {}, entities: {} },
  indexing: { routes: {}, noindexPaths: [], canonicalOverrides: [], structuredData: {} },
  robots: { disallow: [] },
  redirects: { rules: [] },
  verification: {},
  analytics: {},
});
export const SECTION_KEY: Record<SeoSection, keyof SeoSettings> = { META: 'meta', INDEXING: 'indexing', ROBOTS: 'robots', REDIRECTS: 'redirects', VERIFICATION: 'verification', ANALYTICS: 'analytics' };

export const isSurface = (s: unknown): s is SeoSurface => typeof s === 'string' && (SEO_SURFACES as readonly string[]).includes(s);
export const isSection = (s: unknown): s is SeoSection => typeof s === 'string' && (SEO_SECTIONS as readonly string[]).includes(s);

// ── validation ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Issue { path: string; code: string; message: string }
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const PATH = /^\/[A-Za-z0-9\-._~/%]*$/;
const TOKEN = /^[A-Za-z0-9_-]{8,128}$/;
const MARKUP = /[<>]/;
const LIMITS = { title: 120, description: 320, entities: 2000, noindexPaths: 200, canonicalOverrides: 500, robots: 100, redirects: 2000 };

function unknownKeys(v: Obj, allowed: readonly string[], at: string, out: Issue[]): void {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) out.push({ path: `${at}.${k}`, code: 'UNKNOWN_KEY', message: `${k} is not a setting here` });
}
function text(v: unknown, at: string, max: number, placeholders: readonly string[], out: Issue[]): void {
  if (v === undefined) return;
  if (typeof v !== 'string' || !v.trim()) { out.push({ path: at, code: 'TEXT', message: 'must be non-empty text' }); return; }
  if (v.length > max) out.push({ path: at, code: 'TOO_LONG', message: `at most ${max} characters` });
  if (MARKUP.test(v)) out.push({ path: at, code: 'MARKUP', message: 'no < or > (plain text only)' });
  for (const m of v.matchAll(/\{([^}]*)\}/g)) if (!placeholders.includes(m[1]!)) out.push({ path: at, code: 'PLACEHOLDER', message: `unknown placeholder {${m[1]}}; allowed: ${placeholders.map((p) => `{${p}}`).join(' ')}` });
}
/** An image for link previews: https URL or a site path, a common raster type (social cards do not render SVG). */
function image(v: unknown, at: string, out: Issue[]): void {
  if (v === undefined) return;
  if (typeof v !== 'string' || !(/^https:\/\/[^\s<>"']+$/.test(v) || PATH.test(v)) || !/\.(png|jpe?g|webp)(\?[^\s]*)?$/i.test(v)) out.push({ path: at, code: 'IMAGE', message: 'https URL or /path of a .png, .jpg or .webp image (1200x630 recommended)' });
}
function metaEntry(v: unknown, at: string, ph: readonly string[], out: Issue[], allowPlaceholders = true): void {
  if (!isObj(v)) { out.push({ path: at, code: 'TYPE', message: 'must be an object' }); return; }
  unknownKeys(v, ['ar', 'en', 'ogImage'], at, out);
  for (const l of LOCALES) {
    const t = v[l]; if (t === undefined) continue;
    if (!isObj(t)) { out.push({ path: `${at}.${l}`, code: 'TYPE', message: 'must be an object' }); continue; }
    unknownKeys(t, ['title', 'description'], `${at}.${l}`, out);
    text(t.title, `${at}.${l}.title`, LIMITS.title, allowPlaceholders ? ph : [], out);
    text(t.description, `${at}.${l}.description`, LIMITS.description, allowPlaceholders ? ph : [], out);
  }
  image(v.ogImage, `${at}.ogImage`, out);
}
function pathList(v: unknown, at: string, max: number, out: Issue[]): void {
  if (!Array.isArray(v)) { out.push({ path: at, code: 'TYPE', message: 'must be a list' }); return; }
  if (v.length > max) out.push({ path: at, code: 'TOO_MANY', message: `at most ${max} entries` });
  v.forEach((p, i) => { if (typeof p !== 'string' || !PATH.test(p) || p === '/') out.push({ path: `${at}[${i}]`, code: 'PATH', message: 'a site path starting with / (not / itself), no query string' }); });
  if (new Set(v).size !== v.length) out.push({ path: at, code: 'DUPLICATE', message: 'duplicate entries' });
}

export function validateSection(surface: SeoSurface, section: SeoSection, payload: unknown, canonicalHost?: string): Issue[] {
  const out: Issue[] = [];
  if (!isObj(payload)) return [{ path: '$', code: 'TYPE', message: 'the payload must be an object' }];
  const routes = ROUTE_KEYS[surface]; const ph = PLACEHOLDERS[surface];
  switch (section) {
    case 'META': {
      unknownKeys(payload, ['defaultOgImage', 'routes', 'entities'], '$', out);
      image(payload.defaultOgImage, '$.defaultOgImage', out);
      const r = payload.routes ?? {}; const e = payload.entities ?? {};
      if (!isObj(r)) out.push({ path: '$.routes', code: 'TYPE', message: 'must be an object' }); else for (const [k, v] of Object.entries(r)) { if (!routes.includes(k)) out.push({ path: `$.routes.${k}`, code: 'ROUTE', message: `unknown route; allowed: ${routes.join(', ')}` }); else metaEntry(v, `$.routes.${k}`, ph, out); }
      if (!isObj(e)) out.push({ path: '$.entities', code: 'TYPE', message: 'must be an object' });
      else {
        if (Object.keys(e).length > LIMITS.entities) out.push({ path: '$.entities', code: 'TOO_MANY', message: `at most ${LIMITS.entities} entity overrides` });
        for (const [k, v] of Object.entries(e)) {
          const m = /^([a-z]+):([a-z0-9-]{1,120})$/.exec(k);
          if (!m || !ENTITY_TYPES[surface].includes(m[1]!)) out.push({ path: `$.entities.${k}`, code: 'ENTITY', message: ENTITY_TYPES[surface].length ? `key is type:slug with type one of ${ENTITY_TYPES[surface].join(', ')}` : 'this surface has no entity pages' });
          else metaEntry(v, `$.entities.${k}`, ph, out, false); // an entity override is literal text: it names one page
        }
      }
      break;
    }
    case 'INDEXING': {
      unknownKeys(payload, ['routes', 'noindexPaths', 'canonicalOverrides', 'structuredData'], '$', out);
      const r = payload.routes ?? {};
      if (!isObj(r)) out.push({ path: '$.routes', code: 'TYPE', message: 'must be an object' });
      else for (const [k, v] of Object.entries(r)) {
        if (!routes.includes(k)) { out.push({ path: `$.routes.${k}`, code: 'ROUTE', message: `unknown route; allowed: ${routes.join(', ')}` }); continue; }
        if (!isObj(v)) { out.push({ path: `$.routes.${k}`, code: 'TYPE', message: 'must be an object' }); continue; }
        unknownKeys(v, ['indexable', 'sitemap'], `$.routes.${k}`, out);
        for (const f of ['indexable', 'sitemap'] as const) if (v[f] !== undefined && typeof v[f] !== 'boolean') out.push({ path: `$.routes.${k}.${f}`, code: 'TYPE', message: 'true or false' });
      }
      if (payload.noindexPaths !== undefined) pathList(payload.noindexPaths, '$.noindexPaths', LIMITS.noindexPaths, out);
      const co = payload.canonicalOverrides ?? [];
      if (!Array.isArray(co)) out.push({ path: '$.canonicalOverrides', code: 'TYPE', message: 'must be a list' });
      else {
        if (co.length > LIMITS.canonicalOverrides) out.push({ path: '$.canonicalOverrides', code: 'TOO_MANY', message: `at most ${LIMITS.canonicalOverrides}` });
        const seen = new Set<string>();
        co.forEach((c, i) => {
          const at = `$.canonicalOverrides[${i}]`;
          if (!isObj(c) || typeof c.path !== 'string' || !PATH.test(c.path) || typeof c.canonical !== 'string') { out.push({ path: at, code: 'TYPE', message: '{ path: "/...", canonical: "/..." or "https://<this site>/..." }' }); return; }
          unknownKeys(c, ['path', 'canonical'], at, out);
          const sameSite = PATH.test(c.canonical) || (!!canonicalHost && c.canonical.startsWith(canonicalHost.replace(/\/+$/, '') + '/') && PATH.test(c.canonical.slice(canonicalHost.replace(/\/+$/, '').length)));
          if (!sameSite) out.push({ path: `${at}.canonical`, code: 'CROSS_SITE', message: 'the canonical must be a path or a URL on this site' });
          if (seen.has(c.path)) out.push({ path: at, code: 'DUPLICATE', message: 'duplicate path' }); seen.add(c.path);
        });
      }
      const sd = payload.structuredData ?? {};
      if (!isObj(sd)) out.push({ path: '$.structuredData', code: 'TYPE', message: 'must be an object' });
      else for (const [k, v] of Object.entries(sd)) {
        if (!SD_TYPES[surface].includes(k)) out.push({ path: `$.structuredData.${k}`, code: 'SD_TYPE', message: `allowed: ${SD_TYPES[surface].join(', ')}` });
        else if (typeof v !== 'boolean') out.push({ path: `$.structuredData.${k}`, code: 'TYPE', message: 'true or false' });
      }
      break;
    }
    case 'ROBOTS':
      unknownKeys(payload, ['disallow'], '$', out);
      pathList(payload.disallow ?? [], '$.disallow', LIMITS.robots, out);
      break;
    case 'REDIRECTS': {
      unknownKeys(payload, ['rules'], '$', out);
      const rules = payload.rules ?? [];
      if (!Array.isArray(rules)) { out.push({ path: '$.rules', code: 'TYPE', message: 'must be a list' }); break; }
      if (rules.length > LIMITS.redirects) out.push({ path: '$.rules', code: 'TOO_MANY', message: `at most ${LIMITS.redirects} rules` });
      const froms = new Set<string>();
      rules.forEach((r, i) => {
        const at = `$.rules[${i}]`;
        if (!isObj(r)) { out.push({ path: at, code: 'TYPE', message: 'must be an object' }); return; }
        unknownKeys(r, ['from', 'to', 'status'], at, out);
        if (typeof r.from !== 'string' || !PATH.test(r.from) || r.from === '/') out.push({ path: `${at}.from`, code: 'PATH', message: 'a site path starting with / (not / itself), no query string' });
        else { if (froms.has(r.from)) out.push({ path: `${at}.from`, code: 'DUPLICATE', message: 'another rule has the same from' }); froms.add(r.from); }
        if (r.status !== 301 && r.status !== 410) out.push({ path: `${at}.status`, code: 'STATUS', message: '301 (moved) or 410 (gone)' });
        if (r.status === 301 && (typeof r.to !== 'string' || !PATH.test(r.to))) out.push({ path: `${at}.to`, code: 'PATH', message: 'a 301 needs a target path on this site (no external URL)' });
        if (r.status === 410 && r.to !== undefined) out.push({ path: `${at}.to`, code: 'TYPE', message: 'a 410 has no target' });
        if (r.status === 301 && r.to === r.from) out.push({ path: at, code: 'LOOP', message: 'redirects to itself' });
      });
      for (const [i, r] of rules.entries()) if (isObj(r) && r.status === 301 && typeof r.to === 'string' && froms.has(r.to)) out.push({ path: `$.rules[${i}].to`, code: 'CHAIN', message: 'the target is itself redirected: point straight at the final URL' });
      break;
    }
    case 'VERIFICATION':
      unknownKeys(payload, ['google', 'bing', 'yandex'], '$', out);
      for (const k of ['google', 'bing', 'yandex'] as const) if (payload[k] !== undefined && (typeof payload[k] !== 'string' || !TOKEN.test(payload[k] as string))) out.push({ path: `$.${k}`, code: 'TOKEN', message: 'the content value of the verification meta tag only (8 to 128 letters, digits, - or _)' });
      break;
    case 'ANALYTICS':
      unknownKeys(payload, ['ga4', 'gtm'], '$', out);
      if (payload.ga4 !== undefined && (typeof payload.ga4 !== 'string' || !/^G-[A-Z0-9]{4,16}$/.test(payload.ga4))) out.push({ path: '$.ga4', code: 'ID', message: 'a GA4 measurement id like G-XXXXXXX' });
      if (payload.gtm !== undefined && (typeof payload.gtm !== 'string' || !/^GTM-[A-Z0-9]{4,12}$/.test(payload.gtm))) out.push({ path: '$.gtm', code: 'ID', message: 'a Tag Manager container id like GTM-XXXXXX' });
      break;
  }
  return out;
}

/** Normalise a valid payload into the section shape (fills the empty collections). Call only after validateSection returned no issues. */
export function normalizeSection<S extends SeoSection>(section: S, payload: Obj): SeoSettings[(typeof SECTION_KEY)[S]] {
  const d = SECTION_DEFAULTS()[SECTION_KEY[section]];
  return { ...d, ...payload } as SeoSettings[(typeof SECTION_KEY)[S]];
}

// ── consumers' helpers (pure; the marketplace renderer and the Kiorly site build use the same functions) ─────────────
/** Render a template with the page's values; an empty placeholder value collapses its surrounding spaces and separators. */
export function renderTemplate(t: string, vars: Record<string, string | number | null | undefined>): string {
  return t.replace(/\{([a-z]+)\}/g, (_, k: string) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k]))).replace(/\s+([,|:·-])\s*(?=$|[,|:·-])/g, '').replace(/\s{2,}/g, ' ').replace(/^[\s,|:·-]+|[\s,|:·-]+$/g, '').trim();
}
export function redirectFor(s: SeoSettings, path: string): RedirectRule | null {
  return s.redirects.rules.find((r) => r.from === path || r.from === path.replace(/\/+$/, '')) ?? null;
}
export function pathNoindexed(s: SeoSettings, path: string): boolean {
  return s.indexing.noindexPaths.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));
}
export function routeIndexable(s: SeoSettings, route: string): boolean { return s.indexing.routes[route]?.indexable !== false; }
export function routeInSitemap(s: SeoSettings, route: string): boolean { return routeIndexable(s, route) && s.indexing.routes[route]?.sitemap !== false; }
export function canonicalOverride(s: SeoSettings, path: string, host: string): string | null {
  const c = s.indexing.canonicalOverrides.find((x) => x.path === path)?.canonical;
  if (!c) return null;
  return c.startsWith('/') ? `${host.replace(/\/+$/, '')}${c}` : c;
}
/** Drop JSON-LD nodes (and aggregateRating properties) whose type Marketing switched off. Works on single nodes and @graph documents. */
export function filterJsonLd<T>(docs: T[], s: SeoSettings): T[] {
  const off = new Set(Object.entries(s.indexing.structuredData).filter(([, v]) => v === false).map(([k]) => k));
  if (!off.size) return docs;
  const keep = (n: unknown): unknown => {
    if (!isObj(n)) return n;
    const types = Array.isArray(n['@type']) ? (n['@type'] as string[]) : [n['@type'] as string];
    if (types.some((t) => off.has(t))) return null;
    const c: Obj = { ...n };
    if (off.has('AggregateRating')) delete c.aggregateRating;
    if (Array.isArray(c['@graph'])) c['@graph'] = (c['@graph'] as unknown[]).map(keep).filter(Boolean);
    return c;
  };
  return docs.map(keep).filter(Boolean) as T[];
}
/** Literal title and description of ONE page (entity override), else null fields. */
export function entityMeta(s: SeoSettings, entity: string, locale: Locale): MetaText { return { ...(s.meta.entities[entity]?.[locale] ?? {}) }; }
/** Route templates (with placeholders) for one page type and language. */
export function routeMeta(s: SeoSettings, route: string, locale: Locale): MetaText { return { ...(s.meta.routes[route]?.[locale] ?? {}) }; }
/** Link-preview image: entity, then route, then the surface default; null = the product's own image. */
export function ogImageFor(s: SeoSettings, route: string, entity?: string): string | null { return (entity ? s.meta.entities[entity]?.ogImage : undefined) ?? s.meta.routes[route]?.ogImage ?? s.meta.defaultOgImage ?? null; }
/** The route templates as the marketplace renderer's `templates` shape ({ locale: { route: { title, description } } }). */
export function templatesOf(s: SeoSettings): Record<Locale, Record<string, MetaText>> {
  const out = { ar: {}, en: {} } as Record<Locale, Record<string, MetaText>>;
  for (const [route, e] of Object.entries(s.meta.routes)) for (const l of LOCALES) if (e[l]?.title || e[l]?.description) out[l][route] = { ...e[l] };
  return out;
}
/** Robots additions appended to a base file; never on a non-indexable environment (that file stays Disallow: /). */
export function robotsAdditions(s: SeoSettings): string[] { return s.robots.disallow.map((p) => `Disallow: ${p}`); }

/** Stable JSON (sorted keys) for checksums and signatures: the shared `canonicalJson` (one copy, @kiorly/platform 0.34.0); non-finite numbers stay `null` as before. */
export const stableJson = (v: unknown): string => canonicalJson(v, { nonFinite: 'null' });
