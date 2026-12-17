/**
 * PASSPORT_SCALE_01 s27: editable sensitivity model for the illustrative forecast. PURE. Always labelled MODELED; never observed growth.
 *
 * Baseline (immediate full-month participation, no attrition): 30 new providers each month for 12 months. A provider onboarded in month m takes part in months m..12,
 * so provider-months = 30 x (12 + 11 + ... + 1) = 30 x 78 = 2,340. Registrations = provider-months x 100. Unique after the 25% duplicate assumption = x 0.75.
 * Modeled activations = unique x 50% = 87,750. Potential opt-ins = activations x 20% = 17,550.
 * Onboarding lag, churn, repeated invitations, unverified contacts and booking conversion are separate inputs; each is 0 (or unused) in the baseline and moves only its own line.
 */
export interface ModelParams {
  newProvidersPerMonth: number; months: number; registrationsPerActiveProviderMonth: number; duplicateRate: number; activationRate: number; optInRate: number;
  /** Months between onboarding and the first full participating month. */
  onboardingLagMonths: number;
  /** Share of participating providers lost each month after they start. */
  monthlyChurnRate: number;
  /** Extra invitation waves sent to people who have not activated, and the share of the remainder each wave converts. */
  repeatInvitationWaves: number; repeatWaveConversion: number;
  /** Share of unique registrants whose contact is unverified and therefore cannot be activated or counted. */
  unverifiedContactRate: number;
  /** Share of modeled activations that make a first confirmed booking (reported separately; not part of the 87,750 line). */
  bookingConversionRate: number;
}
export const BASELINE: ModelParams = { newProvidersPerMonth: 30, months: 12, registrationsPerActiveProviderMonth: 100, duplicateRate: 0.25, activationRate: 0.5, optInRate: 0.2, onboardingLagMonths: 0, monthlyChurnRate: 0, repeatInvitationWaves: 0, repeatWaveConversion: 0, unverifiedContactRate: 0, bookingConversionRate: 0 };
export const MODEL_LABEL = 'MODELED' as const;

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
export interface ModelResult {
  label: typeof MODEL_LABEL; observed: false; params: ModelParams; providerMonths: number; registrations: number; uniqueRegistrants: number; verifiedUnique: number;
  effectiveActivationRate: number; modeledActivations: number; potentialOptIns: number; modeledFirstBookings: number;
  series: { month: number; participatingProviders: number; modeledActivationsCumulative: number }[]; reproducesFounderIllustration: boolean; notes: string[];
}

export function validateParams(p: Partial<ModelParams>): { ok: true; params: ModelParams } | { ok: false; errors: string[] } {
  const params = { ...BASELINE, ...p }; const errors: string[] = [];
  const rate = (k: keyof ModelParams) => { const v = params[k]; if (!(typeof v === 'number' && v >= 0 && v <= 1)) errors.push(`${k} must be between 0 and 1`); };
  const int = (k: keyof ModelParams, min: number, max: number) => { const v = params[k]; if (!(typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max)) errors.push(`${k} must be an integer from ${min} to ${max}`); };
  for (const k of ['duplicateRate', 'activationRate', 'optInRate', 'monthlyChurnRate', 'repeatWaveConversion', 'unverifiedContactRate', 'bookingConversionRate'] as const) rate(k);
  int('months', 1, 60); int('onboardingLagMonths', 0, 24); int('repeatInvitationWaves', 0, 10);
  for (const k of ['newProvidersPerMonth', 'registrationsPerActiveProviderMonth'] as const) { const v = params[k]; if (!(typeof v === 'number' && v >= 0 && v <= 1_000_000)) errors.push(`${k} must be a non-negative number`); }
  return errors.length ? { ok: false, errors } : { ok: true, params };
}

export function runModel(input: Partial<ModelParams> = {}): ModelResult {
  const v = validateParams(input);
  if (!v.ok) throw new Error(v.errors.join('; '));
  const p = v.params;
  let providerMonths = 0; const series: ModelResult['series'] = [];
  for (let month = 1; month <= p.months; month += 1) {
    let participating = 0;
    for (let m = 1; m <= month; m += 1) { const age = month - (m + p.onboardingLagMonths); if (age >= 0) participating += p.newProvidersPerMonth * Math.pow(1 - p.monthlyChurnRate, age); }
    providerMonths += participating;
    series.push({ month, participatingProviders: r6(participating), modeledActivationsCumulative: 0 });
  }
  providerMonths = r6(providerMonths);
  const registrations = r6(providerMonths * p.registrationsPerActiveProviderMonth);
  const unique = r6(registrations * (1 - p.duplicateRate));
  const verifiedUnique = r6(unique * (1 - p.unverifiedContactRate));
  const eff = p.activationRate + (1 - p.activationRate) * (1 - Math.pow(1 - p.repeatWaveConversion, p.repeatInvitationWaves));
  const activations = r6(verifiedUnique * eff);
  let cum = 0;
  for (const s of series) { cum += r6(s.participatingProviders * p.registrationsPerActiveProviderMonth * (1 - p.duplicateRate) * (1 - p.unverifiedContactRate) * eff); s.modeledActivationsCumulative = r6(cum); }
  const optIns = r6(activations * p.optInRate);
  const reproduces = Math.round(providerMonths) === 2340 && Math.round(activations) === 87750 && Math.round(optIns) === 17550;
  return {
    label: MODEL_LABEL, observed: false, params: p, providerMonths, registrations, uniqueRegistrants: unique, verifiedUnique, effectiveActivationRate: r6(eff),
    modeledActivations: activations, potentialOptIns: optIns, modeledFirstBookings: r6(activations * p.bookingConversionRate), series,
    reproducesFounderIllustration: reproduces && JSON.stringify(p) === JSON.stringify(BASELINE),
    notes: ['MODELED illustration, not observed growth.', 'Baseline assumes immediate full-month participation and no attrition.', 'Onboarding lag, churn, repeated invitations, unverified contacts and booking conversion are separate inputs.'],
  };
}
