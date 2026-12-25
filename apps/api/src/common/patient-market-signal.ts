import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * W542 (25 Dec 2026), AH-C2 F2 residual (provider-services PR 169, `PROVIDER_PATIENT_MARKET_STRICT`, default strict). The Marketplace is the identity owner: it states the
 * patient's market in the signed booking hold input (`patientMarket`, fourth argument of `createIntent`, the owner input) so a patient with no local provider profile can still book
 * on the provider's own database. The value is the owner's profile market only: never a request body field, never a default (an unknown market is NOT stated, the provider refuses).
 * Reversible: `KIORLY_BOOKING_SEND_PATIENT_MARKET=false` states nothing (identical to the previous call). An older provider ignores the extra argument.
 */
export const PATIENT_MARKET_SIGNAL_VAR = 'KIORLY_BOOKING_SEND_PATIENT_MARKET';
const OFF = new Set(['false', '0', 'off', 'no']);

export const asMarketCode = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const c = v.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : undefined;
};

export async function patientMarketSignal(prisma: Pick<PrismaService, 'patientProfile'>, sub: string, env: Record<string, string | undefined> = process.env): Promise<{ patientMarket?: string }> {
  if (OFF.has((env[PATIENT_MARKET_SIGNAL_VAR] ?? '').trim().toLowerCase())) return {};
  try {
    const m = asMarketCode((await prisma.patientProfile.findUnique({ where: { sub }, select: { market: true } }))?.market);
    return m ? { patientMarket: m } : {};
  } catch {
    return {}; // a failing lookup never blocks the booking path; the provider decides from what it knows
  }
}
