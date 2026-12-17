import { BASELINE, runModel, validateParams } from './sensitivity-core';

describe('sensitivity model (s27)', () => {
  it('reproduces the illustrative forecast exactly: 2,340 provider-months, 87,750 activations, 17,550 opt-ins, labelled MODELED', () => {
    const r = runModel();
    expect(r.providerMonths).toBe(2340); // 30 x (12+11+...+1) = 30 x 78
    expect(r.registrations).toBe(234000); expect(r.uniqueRegistrants).toBe(175500);
    expect(r.modeledActivations).toBe(87750); expect(r.potentialOptIns).toBe(17550);
    expect(r.label).toBe('MODELED'); expect(r.observed).toBe(false); expect(r.reproducesFounderIllustration).toBe(true);
    expect(r.series[11].participatingProviders).toBe(360); expect(r.series[11].modeledActivationsCumulative).toBe(87750);
  });
  it('each extra assumption moves only its own line', () => {
    expect(runModel({ onboardingLagMonths: 1 }).providerMonths).toBe(30 * 66); // 11+10+...+1 = 66
    expect(runModel({ monthlyChurnRate: 0.1 }).providerMonths).toBeLessThan(2340);
    const unv = runModel({ unverifiedContactRate: 0.2 }); expect(unv.providerMonths).toBe(2340); expect(unv.modeledActivations).toBe(70200); // 175500 x 0.8 x 0.5
    const rep = runModel({ repeatInvitationWaves: 1, repeatWaveConversion: 0.2 }); expect(rep.effectiveActivationRate).toBe(0.6); expect(rep.modeledActivations).toBe(105300); // 175500 x 0.6
    const bk = runModel({ bookingConversionRate: 0.3 }); expect(bk.modeledFirstBookings).toBe(26325); expect(bk.modeledActivations).toBe(87750); // bookings reported separately
    expect(runModel({ onboardingLagMonths: 1 }).reproducesFounderIllustration).toBe(false);
  });
  it('edited parameters are validated, and the baseline is documented in code', () => {
    expect(validateParams({ activationRate: 1.5 })).toMatchObject({ ok: false });
    expect(validateParams({ months: 0 })).toMatchObject({ ok: false });
    expect(BASELINE).toMatchObject({ newProvidersPerMonth: 30, registrationsPerActiveProviderMonth: 100, duplicateRate: 0.25, activationRate: 0.5, optInRate: 0.2, months: 12 });
    expect(() => runModel({ optInRate: -1 })).toThrow();
  });
});
