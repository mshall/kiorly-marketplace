/**
 * SEC-03 regression: Customer Success must not derive markets from flat
 * legacy role→market helpers (Cartesian / independent scope unions).
 * Markets come from assignment-preserving helpers with product=business.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { assignmentsFromLegacyRoles } from '../auth/assignments-public';
import { allowedMarketsForAssignmentsEnv } from './ops-public';

describe('SEC-03 customer success assignment-preserving markets', () => {
  it('service source imports assignment markets, not legacy role-market helper', () => {
    const src = readFileSync(
      join(__dirname, 'control-center-customer-success.service.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/from ['\"]\.\/control-center-p12['\"]/);
    expect(src).not.toMatch(
      /import\s*\{[^}]*\ballowedMarketsForRoles\b[^}]*\}\s*from/,
    );
    expect(src).toMatch(/allowedMarketsForAssignmentsEnv/);
    expect(src).toMatch(/product:\s*['\"]business['\"]/);
  });

  it('assignment markets for EG-only business seat stay EG (no SA via flat-role expansion)', () => {
    const seats = assignmentsFromLegacyRoles(['kiorly_support'], {
      defaultCountry: 'EG',
      deploymentMarkets: ['EG', 'SA', 'AE'],
    });
    const markets = allowedMarketsForAssignmentsEnv(seats, { product: 'business' });
    expect(markets).toEqual(['EG']);
    expect(markets).not.toContain('SA');
  });

  it('without product filter, governance seats may span deployment markets', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };
    const seats = assignmentsFromLegacyRoles(['platform_owner'], {
      deploymentMarkets: ['EG', 'SA', 'AE'],
    });
    const markets = allowedMarketsForAssignmentsEnv(seats, { env });
    expect(markets).toEqual(expect.arrayContaining(['EG', 'SA', 'AE']));
  });
});
