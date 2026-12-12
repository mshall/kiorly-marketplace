import { describe, expect, it } from '@jest/globals';
import { allowedMarketsForRoles, assertMarketAllowed, planJitRoles, simulateCommercial } from './control-center-p12';

describe('Control Center P1/P2 helpers', () => {
  it('country ABAC defaults to EG and denies others', () => {
    expect(allowedMarketsForRoles([])).toEqual(['EG']);
    expect(assertMarketAllowed(['EG'], 'EG')).toEqual({ ok: true, market: 'EG' });
    expect(assertMarketAllowed(['EG'], 'SA').ok).toBe(false);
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
