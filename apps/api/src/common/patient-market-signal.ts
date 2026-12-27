import type { PatientProfileReads } from './patient-profile-reads';
import { PATIENT_MARKET_SIGNAL_VAR, asMarketCode, defaultPatientIdentityMarket, isPatientMarketSignalOff } from '@kiorly/platform/service-ports/service-ports-public';

export { PATIENT_MARKET_SIGNAL_VAR, asMarketCode };

/**
 * W542 (25 Dec 2026), AH-C2 F2 residual (provider-services PR 169, `PROVIDER_PATIENT_MARKET_STRICT`, default strict). The Marketplace is the identity owner: it states the
 * patient's market in the signed booking hold input (`patientMarket`, fourth argument of `createIntent`, the owner input) so a patient with no local provider profile can still book
 * on the provider's own database. The value is the owner's profile market only: never a request body field, never a default (an unknown market is NOT stated, the provider refuses).
 * Reversible: `KIORLY_BOOKING_SEND_PATIENT_MARKET=false` states nothing (identical to the previous call). An older provider ignores the extra argument.
 */
export async function patientMarketSignal(profiles: Pick<PatientProfileReads, 'marketOf'>, sub: string, env: Record<string, string | undefined> = process.env): Promise<{ patientMarket?: string }> {
  if (isPatientMarketSignalOff(env)) return {};
  try {
    const market = await profiles.marketOf(sub); // ZoneReads (P12-11a): the owner allow-list read, `market` only
    const m = await defaultPatientIdentityMarket({ sub, market }, env); // the one shared rule (switch + exact two-letter code), @kiorly/platform
    return m ? { patientMarket: m } : {};
  } catch {
    return {}; // a failing lookup never blocks the booking path; the provider decides from what it knows
  }
}
