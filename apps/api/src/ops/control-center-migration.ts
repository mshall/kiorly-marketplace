/**
 * Control Center account migration helpers (dry-run). Pure functions — no Nest/Prisma.
 * Passport role grants remain the system of record; this only proposes mappings for founder review.
 */

const CONTROL_SUPERS = new Set(['super_admin', 'platform_owner', 'marketplace_super_admin', 'business_super_admin']);

/** Dry-run only: propose Control Center role mapping without mutating Passport or staff rows. */
export function proposeControlCenterRoles(roles: readonly string[]): { current: string[]; proposed: string[]; notes: string[] } {
  const current = [...roles];
  const notes: string[] = [];
  const proposed = new Set<string>();
  for (const r of current) {
    if (r === 'super_admin') {
      proposed.add('platform_owner');
      notes.push('legacy super_admin → platform_owner (break-glass; confirm holders with founder)');
      continue;
    }
    proposed.add(r);
  }
  if (current.includes('ops_admin') && !current.some((r) => CONTROL_SUPERS.has(r))) {
    notes.push('ops_admin stays marketplace operations; do not auto-promote to marketplace_super_admin');
  }
  if (current.some((r) => r.startsWith('kiorly_')) && !current.includes('business_super_admin')) {
    notes.push('Business department roles stay; business_super_admin is founder-granted only');
  }
  return { current, proposed: [...proposed], notes };
}

export const isControlCenterBreakGlass = (roles: readonly string[]): boolean =>
  roles.some((r) => r === 'super_admin' || r === 'platform_owner');
