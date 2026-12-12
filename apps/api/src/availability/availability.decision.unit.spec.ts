import { decideAvailability, defaultMode, publicDecision, type DecisionInput } from './availability.decision';

const live: DecisionInput = { mode: 'LIVE', paused: false, marketLive: true, marketplaceEnabled: true, careTypeEnabled: true };

describe('single availability decision', () => {
  it('T01: a closed market never prints a count or promises a booking, and offers one local action', () => {
    const d = decideAvailability({ ...live, mode: defaultMode(false), marketLive: false });
    expect(d).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false, showProviderCount: false, publicNotice: 'prelaunch', cta: 'NOTIFY' });
    expect(d.reasons).toEqual(['MARKET_NOT_LIVE']);
  });
  it('T01: once the market (district) is enabled the same inputs open booking with a count and no notice', () => {
    expect(decideAvailability(live)).toMatchObject({ state: 'LIVE', bookingOpen: true, showProviderCount: true, publicNotice: null, cta: 'NONE', indexable: true });
  });
  it('the policy mode can keep a live market closed (prelaunch), but a live mode never opens a closed market', () => {
    expect(decideAvailability({ ...live, mode: 'PUBLIC_PRELAUNCH' }).bookingOpen).toBe(false);
    expect(decideAvailability({ ...live, mode: 'LIVE', marketLive: false }).bookingOpen).toBe(false);
  });
  it('an unreadable market is never read as open', () => {
    expect(decideAvailability({ ...live, marketLive: undefined })).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false, reasons: ['MARKET_UNKNOWN'] });
  });
  it('emergency pause stops new orders but never hides existing records', () => {
    const d = decideAvailability({ ...live, paused: true });
    expect(d).toMatchObject({ state: 'PAUSED', bookingOpen: false, showProviderCount: false, existingRecordsAccessible: true, publicNotice: 'paused' });
  });
  it('marketplace readiness is separate from market and product readiness', () => {
    expect(decideAvailability({ ...live, marketplaceEnabled: false })).toMatchObject({ bookingOpen: false, reasons: ['MARKETPLACE_OFF'] });
  });
  it('a disabled category and an uncovered district are distinct states with different actions', () => {
    expect(decideAvailability({ ...live, careTypeEnabled: false })).toMatchObject({ state: 'CATEGORY_UNAVAILABLE', cta: 'ALTERNATIVE' });
    expect(decideAvailability({ ...live, districtCovered: false })).toMatchObject({ state: 'UNSUPPORTED_AREA', cta: 'COVERAGE_REQUEST' });
  });
  it('unknown eligibility never silently enables a transaction, but browsing is unaffected', () => {
    expect(decideAvailability({ ...live, forTransaction: true }).bookingOpen).toBe(false);
    expect(decideAvailability({ ...live, forTransaction: true, userEligible: true }).bookingOpen).toBe(true);
    expect(decideAvailability({ ...live, forTransaction: true, userEligible: false }).state).toBe('NOT_ELIGIBLE');
    expect(decideAvailability(live).bookingOpen).toBe(true);
  });
  it('internal test and investor demo are labelled, never indexed, and not mixed with live supply', () => {
    expect(decideAvailability({ ...live, mode: 'INTERNAL_TEST' })).toMatchObject({ state: 'INTERNAL_TEST', label: 'TEST', indexable: false, publicNotice: 'test' });
    expect(decideAvailability({ ...live, mode: 'INVESTOR_DEMO', marketLive: false })).toMatchObject({ state: 'DEMO', label: 'DEMO', indexable: false, bookingOpen: true });
  });
  it('the public shape carries no internal reason codes', () => {
    expect(publicDecision(decideAvailability({ ...live, marketLive: false }))).not.toHaveProperty('reasons');
  });
  it('no live supply in the category, or a required payment that cannot be taken, closes booking with its own reason', () => {
    expect(decideAvailability({ ...live, inventoryAvailable: false })).toMatchObject({ state: 'CATEGORY_UNAVAILABLE', bookingOpen: false, reasons: ['NO_LIVE_SUPPLY'] });
    expect(decideAvailability({ ...live, paymentsReady: false })).toMatchObject({ bookingOpen: false, reasons: ['PAYMENT_NOT_READY'] });
    expect(decideAvailability({ ...live, inventoryAvailable: true, paymentsReady: true, districtCovered: true })).toMatchObject({ state: 'LIVE', bookingOpen: true });
  });
});
