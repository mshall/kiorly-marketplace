import { normalizeArabic } from '../growth/seo/seo-public';
import { SPECIALTY_LABELS } from '@kiorly/platform/safety/safety-public';
import { slugifyPlace } from './geo';
import { aliasKey, PLACE_BY_ALIAS, SPECIALTY_BY_ALIAS } from './loose-aliases';
import { buildPath, parsePublicPath, PUBLIC_PREFIX } from './url-policy';

/**
 * Loose URL resolution (GRW-P1-F, "Arabic search normalization for slug resolution"). A visitor, a link written by hand or a crawler may reach
 * `/ar/eg/doctors/%D8%A7%D9%84%D9%82%D9%84%D8%A8/القاهرة`, `/en/eg/doctors/Internal_Medicine` or `/ar/eg/doctor/سارة-حسن`. None of these is a page: each answers ONE 301 to the
 * clean canonical URL when every segment can be resolved to a canonical one, otherwise it stays a 404. Only the shape is decided here; the target page
 * still applies its own 200/301/404 rules (slug history, thin-page guard), so this can never create a second URL for a page.
 */
const SEGMENT = /^[a-z0-9-]{2,60}$/;

const SPECIALTY_BY_ARABIC: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [code, label] of Object.entries(SPECIALTY_LABELS)) {
    const seg = code.replace(/_/g, '-');
    const n = normalizeArabic(label.ar);
    m.set(n, seg); m.set(n.replace(/^ال/, ''), seg); m.set(normalizeArabic(label.en), seg);
  }
  return m;
})();

function toSegment(raw: string): string | null {
  // French and Spanish spellings (accents, "le caire", "el cairo", "cardiologie", "cardiología"): inbound aliases of the language-neutral canonical segments
  const key = aliasKey(raw);
  const alias = SPECIALTY_BY_ALIAS.get(key) ?? PLACE_BY_ALIAS.get(key);
  if (alias) return alias;
  if (SEGMENT.test(raw)) return raw;
  const lower = raw.toLowerCase().replace(/_/g, '-').replace(/\s+/g, '-');
  if (SEGMENT.test(lower)) return lower;
  const folded = key.replace(/ /g, '-');
  if (SEGMENT.test(folded)) return folded; // "Hôpital-Saint-Joseph" and "Niño-Jesús" reach the accent-free slug the slug rules produce
  const bySpec = SPECIALTY_BY_ARABIC.get(normalizeArabic(raw)) ?? SPECIALTY_BY_ARABIC.get(normalizeArabic(raw).replace(/^ال/, ''));
  if (bySpec) return bySpec;
  const place = slugifyPlace(raw.replace(/-/g, ' '));
  return place && SEGMENT.test(place) ? place : null;
}

/**
 * A clean-looking listing URL whose specialty or place segment is a French or Spanish spelling (`/fr/eg/doctors/cardiologie/le-caire`) is a valid route SHAPE, so the route table matches it and
 * only the data layer would answer 404. This answers ONE 301 to the canonical segments instead. Only the specialty and place parameters of listing routes are mapped: an entity slug (a doctor, a
 * clinic, a pharmacy) is never aliased, and a canonical segment is never an alias key, so there is no redirect loop.
 */
export function aliasRedirectTarget(pathname: string): string | null {
  const r = parsePublicPath(pathname);
  if (r.kind !== 'match') return null;
  const { type, params, locale, cc } = r.value;
  if (!['hub', 'city', 'district', 'care-district', 'city-hub', 'district-hub', 'same-day', 'telemedicine'].includes(type)) return null;
  const next: Record<string, string> = { ...params };
  let changed = false;
  for (const [k, v] of Object.entries(params)) {
    const to = k === 'specialty' ? SPECIALTY_BY_ALIAS.get(aliasKey(v)) : k === 'city' || k === 'district' ? PLACE_BY_ALIAS.get(aliasKey(v)) : undefined;
    if (to && to !== v) { next[k] = to; changed = true; }
  }
  if (!changed) return null;
  const target = buildPath(locale, cc, type, next);
  return parsePublicPath(target).kind === 'match' ? target : null;
}

export function looseRedirectTarget(pathname: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const m = PUBLIC_PREFIX.exec(decoded);
  if (!m) return null;
  const segs = (m[3] ?? '').split('/').filter(Boolean);
  if (!segs.length || segs.length > 4) return null;
  const out: string[] = [];
  for (const [i, s] of segs.entries()) {
    // the first segment is a route keyword (doctors, doctor, clinic, locations ...): never transliterate it
    const t = i === 0 ? s.toLowerCase() : toSegment(s);
    if (!t) return null;
    out.push(t);
  }
  const target = `/${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}/${out.join('/')}`;
  if (target === pathname) return null;
  return parsePublicPath(target).kind === 'match' ? target : null;
}
