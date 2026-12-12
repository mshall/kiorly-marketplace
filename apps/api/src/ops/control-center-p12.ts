/**
 * Control Center P1/P2 pure helpers (country ABAC shell, JIT elevation, commercial simulation).
 * Founder ask 12 Dec 2026: deliver P1 & P2 engineering depth without enabling live Pay/AI.
 */

export const PILOT_MARKETS = ['EG'] as const;
export type PilotMarket = (typeof PILOT_MARKETS)[number];

/** JIT may only add these product-super / ops roles (never patient or arbitrary strings). */
export const JIT_ALLOW_ROLES = [
  'marketplace_super_admin', 'business_super_admin', 'ops_admin', 'finance', 'support', 'growth_admin',
] as const;

export function allowedMarketsForRoles(
  _roles: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const raw = (env.CONTROL_CENTER_MARKETS ?? 'EG').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  return raw.length ? [...new Set(raw)] : ['EG'];
}

export function assertMarketAllowed(
  allowed: readonly string[],
  requested: string | undefined,
): { ok: true; market: string } | { ok: false; market: string; allowed: string[] } {
  const market = (requested ?? 'EG').trim().toUpperCase() || 'EG';
  if (!allowed.includes(market)) return { ok: false, market, allowed: [...allowed] };
  return { ok: true, market };
}

export function planJitRoles(requested: readonly string[]): { roles: string[] } | { invalid: string[] } {
  const roles = [...new Set(requested.map(String))];
  const invalid = roles.filter((r) => !(JIT_ALLOW_ROLES as readonly string[]).includes(r));
  if (invalid.length) return { invalid };
  if (!roles.length) return { invalid: ['(empty)'] };
  return { roles };
}

/** Dry-run commercial impact — never writes; labels are SIMULATED only. */
export function simulateCommercial(input: {
  currentMrrMinor?: number;
  proposedMrrMinor?: number;
  commissionBps?: number;
  bookingsPerMonth?: number;
}): {
  mode: 'SIMULATED';
  deltaMrrMinor: number;
  estimatedCommissionMinor: number;
  notes: string[];
} {
  const cur = Math.max(0, Number(input.currentMrrMinor ?? 0) || 0);
  const next = Math.max(0, Number(input.proposedMrrMinor ?? cur) || 0);
  const bps = Math.min(10_000, Math.max(0, Number(input.commissionBps ?? 0) || 0));
  const bookings = Math.max(0, Number(input.bookingsPerMonth ?? 0) || 0);
  const delta = next - cur;
  const est = Math.round((bookings * next * bps) / 10_000 / 100); // rough: bps of proposed MRR × volume factor
  return {
    mode: 'SIMULATED',
    deltaMrrMinor: delta,
    estimatedCommissionMinor: est,
    notes: [
      'SIMULATED only — no prices, commissions or tenants changed',
      'Not a live Pay path; Gate D remains separate',
    ],
  };
}
