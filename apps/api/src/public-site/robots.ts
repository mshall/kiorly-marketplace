import { PRIVATE_PATH_PREFIXES } from './url-policy';

/**
 * robots.txt generation (ARCH 4.1 rule 7). Per environment: production allows the public namespaces and references the sitemap index;
 * every other environment blocks everything. Robots is NOT a privacy control: private routes also send X-Robots-Tag noindex and need auth.
 */
export interface RobotsOpts { indexable: boolean; canonicalHost: string; locales: readonly string[]; /** Marketing additions (Disallow lines only, maker-checker); ignored when not indexable */ extraDisallow?: readonly string[] }

export function buildRobots(o: RobotsOpts): string {
  if (!o.indexable) return ['# Non-production environment: not for indexing.', 'User-agent: *', 'Disallow: /', ''].join('\n');
  const lines = ['User-agent: *'];
  for (const l of o.locales) lines.push(`Allow: /${l}/`);
  lines.push('Allow: /_p/', 'Allow: /.well-known/');
  for (const p of PRIVATE_PATH_PREFIXES) lines.push(`Disallow: ${p}`);
  for (const p of o.extraDisallow ?? []) if (/^\/[A-Za-z0-9\-._~/%]*$/.test(p)) lines.push(`Disallow: ${p}`);
  const host = o.canonicalHost.replace(/\/+$/, '');
  // the patient information pages are static files written by the web build (apps/web/scripts/info-shells.mjs)
  lines.push('', `Sitemap: ${host}/sitemap.xml`, `Sitemap: ${host}/sitemap-info.xml`, '');
  return lines.join('\n');
}
