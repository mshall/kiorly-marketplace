import { describe, expect, it } from '@jest/globals';
import {
  allowedMarketsForRoles,
  assertMarketAllowed,
  conflictingMarketHeaders,
  deploymentSupportedMarkets,
  planJitRoles,
  shouldEnforceCountryScope,
  simulateCommercial,
} from './control-center-p12';

describe('Control Center P1/P2 helpers', () => {
  it('country ABAC: deployment env ≠ seat authorization (ops stays EG-only)', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };
    expect(deploymentSupportedMarkets(env)).toEqual(['EG', 'SA', 'AE']);
    expect(allowedMarketsForRoles([], env)).toEqual(['EG']);
    expect(allowedMarketsForRoles(['ops_admin'], env)).toEqual(['EG']);
    expect(allowedMarketsForRoles(['marketplace_super_admin', 'finance'], env)).toEqual(['EG']);
    expect(allowedMarketsForRoles(['platform_owner'], env)).toEqual(['EG', 'SA', 'AE']);
    expect(allowedMarketsForRoles(['super_admin'], env)).toEqual(['EG', 'SA', 'AE']);
    expect(assertMarketAllowed(['EG'], 'EG')).toEqual({ ok: true, market: 'EG' });
    expect(assertMarketAllowed(['EG'], 'SA').ok).toBe(false);
    expect(assertMarketAllowed(['EG'], undefined).ok).toBe(true);
  });

  it('conflicting market headers are detected', () => {
    expect(conflictingMarketHeaders('EG', 'SA')).toBe(true);
    expect(conflictingMarketHeaders('eg', 'EG')).toBe(false);
    expect(conflictingMarketHeaders('EG', undefined)).toBe(false);
  });

  it('country scope runs on admin surfaces even without a market header', () => {
    expect(shouldEnforceCountryScope({ marketHeader: undefined, administrative: true })).toBe(true);
    expect(shouldEnforceCountryScope({ marketHeader: '', administrative: true })).toBe(true);
    expect(shouldEnforceCountryScope({ marketHeader: undefined, administrative: false })).toBe(false);
    expect(shouldEnforceCountryScope({ marketHeader: 'SA', administrative: false })).toBe(true);
  });

  it('JIT only allows the elevation allow-list', () => {
    expect(planJitRoles(['ops_admin'])).toEqual({ roles: ['ops_admin'] });
    expect(planJitRoles(['patient'])).toHaveProperty('invalid');
    expect(planJitRoles([])).toHaveProperty('invalid');
  });

  it('commercial simulation never claims live money', () => {
    const r = simulateCommercial({ currentMrrMinor: 1000, proposedMrrMinor: 1500, commissionBps: 500, bookingsPerMonth: 10 });
    expect(r.mode).toBe('SIMULATED');
    expect(r.deltaMrrMinor).toBe(500);
    expect(r.notes.some((n) => n.includes('SIMULATED'))).toBe(true);
  });
});
