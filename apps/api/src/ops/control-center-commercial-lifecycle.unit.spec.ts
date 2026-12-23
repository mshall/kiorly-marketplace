import {
  checkoutAuthorityNote,
  clinicPausePatch,
  evaluateEligibility,
  lifecycleCatalogue,
  parseLifecycleProduct,
  parsePackageVerb,
  residualUnavailable,
  stripClientPriceAuthority,
  verticalDoors,
} from '@kiorly/platform/ops/control-center-commercial-lifecycle';
import { bestOffer, type PublicOffer } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';

describe('R11-14..17 commercial lifecycle helpers', () => {
  it('lists six verticals and never invents Radiology / Nursing / Dental amounts', () => {
    const doors = verticalDoors();
    expect(doors.map((d) => d.product)).toEqual(['CLINIC', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY', 'NURSE']);
    expect(doors.find((d) => d.product === 'RADIOLOGY')).toMatchObject({ plansRead: 'RESIDUAL', priceLifecycle: 'RESIDUAL' });
    expect(doors.find((d) => d.product === 'NURSE')?.residual).toMatch(/never invent/i);
    expect(doors.find((d) => d.product === 'DENTAL')?.residual).toMatch(/NO_ACTIVE_PRICE/);
    expect(JSON.stringify(doors).toLowerCase()).not.toMatch(/\d+\s*egp/);
  });

  it('marks Clinic create/clone/entitlements real and hide/pause real; pause does not interrupt subscribers', () => {
    const cat = lifecycleCatalogue();
    expect(cat.competingCatalogue).toBe(false);
    expect(cat.pauseDoesNotInterruptSubscribers).toBe(true);
    expect(cat.frontendPriceAuthority).toBe(false);
    const by = Object.fromEntries(cat.packageVerbs.map((v) => [v.verb, v.support]));
    expect(by.create).toBe('REAL');
    expect(by.clone).toBe('REAL');
    expect(by.configureEntitlements).toBe('REAL');
    expect(cat.packageVerbs.find((v) => v.verb === 'create')?.residual).toMatch(/DOMAIN_COMMAND_UNAVAILABLE/);
    expect(by.edit).toBe('REAL');
    expect(by.pauseNewSales).toBe('REAL');
    expect(by.approve).toBe('REAL');
    expect(clinicPausePatch('pauseNewSales')).toEqual({ isPublic: false });
    expect(cat.offerVerbs.find((v) => v.verb === 'pause')?.domain).toMatch(/rollback/);
  });

  it('rejects invalid product/verb and strips client price authority', () => {
    expect(parseLifecycleProduct('WIDGET').ok).toBe(false);
    expect(parsePackageVerb('explode').ok).toBe(false);
    expect(parsePackageVerb('pauseNewSales')).toEqual({ ok: true, verb: 'pauseNewSales' });
    const clean = stripClientPriceAuthority({ amount: '1.00', selection: { plan: 'lite', amountMinor: 100, catalogRevision: 'a'.repeat(16) } });
    expect(clean.amount).toBeUndefined();
    expect((clean.selection as { amountMinor?: number }).amountMinor).toBeUndefined();
    expect((clean.selection as { plan: string }).plan).toBe('lite');
  });

  it('eligibility is deterministic: no stacking, market+product scope, caps residual', () => {
    const offer = (id: string, value: number, sectors: string[]): PublicOffer => ({
      id, kind: 'PERCENT_OFF', value, currency: null,
      label: { en: 't', ar: 'ت' },
      scope: { countries: ['EG'], currencies: [], sectors, channels: [], plans: [], periods: [] },
      effectiveFrom: '2020-01-01T00:00:00Z', effectiveTo: null, appliesTo: 'NEW_SUBSCRIPTIONS',
    });
    const live = [offer('ofr_bbbbbb', 500, ['clinic']), offer('ofr_aaaaaa', 1500, ['clinic']), offer('ofr_cccccc', 2000, ['lab'])];
    const r = evaluateEligibility(live, {
      market: 'EG', product: 'clinic', plan: 'lite', period: 'monthly', currency: 'EGP', amountMinor: 100_000,
    }, { bestOffer: (offers, ctx, amountMinor) => bestOffer(offers as PublicOffer[], ctx, amountMinor) });
    expect(r.stacking).toBe('NONE');
    expect(r.applied).toMatchObject({ id: 'ofr_aaaaaa', savingMinor: 15_000 });
    expect(r.eligibleOfferIds).toEqual(['ofr_aaaaaa', 'ofr_bbbbbb']);
    expect(r.caps.support).toBe('RESIDUAL');
    expect(r.appliesTo).toBe('NEW_SUBSCRIPTIONS');
  });

  it('checkout authority states grandfathering and residual helper stays fail-closed', () => {
    expect(checkoutAuthorityNote().frontendPriceAuthority).toBe(false);
    expect(checkoutAuthorityNote().grandfathering).toMatch(/PlanPrice version/);
    expect(residualUnavailable('RADIOLOGY', 'create', 'no door')).toMatchObject({ code: 'UNAVAILABLE', faked: false });
  });
});
