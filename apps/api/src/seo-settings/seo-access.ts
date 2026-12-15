import type { SeoSurface } from './seo-settings.schema';

/**
 * Who may read, change and approve the SEO settings of each surface. Role names agreed with the internal-roles work (3 Dec 2026):
 * `marketing` is Kiorly marketing, `kiorly_marketing` is Kiorly marketing; `ops_admin` reads; `super_admin` does everything.
 * Approving a ROBOTS or REDIRECTS version needs write rights on the surface AND a different person from its maker (checked in the service).
 */
export const SEO_ACCESS: Record<SeoSurface, { read: readonly string[]; write: readonly string[] }> = {
  'kiorex-marketplace': { read: ['super_admin', 'ops_admin', 'marketing'], write: ['super_admin', 'marketing'] },
  'kiorly-site': { read: ['super_admin', 'ops_admin', 'kiorly_marketing'], write: ['super_admin', 'kiorly_marketing'] },
};
/** Every role that may open the SEO area at all (the controller guard); the per-surface check is `canRead` / `canWrite`. */
export const SEO_ROLES = ['super_admin', 'ops_admin', 'marketing', 'kiorly_marketing'] as const;
export const canRead = (roles: readonly string[], s: SeoSurface): boolean => roles.some((r) => SEO_ACCESS[s].read.includes(r));
export const canWrite = (roles: readonly string[], s: SeoSurface): boolean => roles.some((r) => SEO_ACCESS[s].write.includes(r));
