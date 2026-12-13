import { describe, expect, it } from '@jest/globals';
import { resolveRoleAssignments } from '../auth/assignments-public';
import {
  RESOURCE_PRODUCT,
  SCOPE_NONE,
  assertRowMarketInScope,
  filterRowsByMarkets,
  marketScopeWhere,
  resolveResourceMarkets,
  resourceFamilyAllowedByRoles,
  resourceScopeFor,
} from './control-center-resource-scope';

describe('Control Center resource-level ABAC (MP-P0-02)', () => {
  const multi = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };

  it('EG-only admin cannot resolve SA markets for list/count', () => {
    expect(resolveResourceMarkets({ roles: ['ops_admin'], env: multi })).toEqual(['EG']);
    expect(resolveResourceMarkets({ roles: ['marketplace_super_admin'], requestedMarket: 'SA', env: multi })).toEqual([]);
    expect(resolveResourceMarkets({ roles: ['ops_admin'], requestedMarket: 'EG', env: multi })).toEqual(['EG']);
    expect(assertRowMarketInScope(['EG'], 'SA')).toBe(false);
    expect(assertRowMarketInScope(['EG'], 'EG')).toBe(true);
    expect(assertRowMarketInScope([], 'EG')).toBe(false);
  });

  it('R-06: prefers assignments over flat roles and stays product-bound', () => {
    const assignments = resolveRoleAssignments({
      kxRoles: ['ops_admin', 'kiorly_finance'],
      kxRoleAssignments: [
        { role: 'ops_admin', product: 'marketplace', countries: ['EG'], vertical: '*' },
        { role: 'kiorly_finance', productScope: 'business', countries: ['AE'], verticals: ['*'] },
      ],
      deploymentMarkets: ['EG', 'SA', 'AE'],
    });
    expect(resolveResourceMarkets({
      roles: ['ops_admin', 'kiorly_finance'],
      assignments,
      product: RESOURCE_PRODUCT.bookings,
      env: multi,
    })).toEqual(['EG']);
    expect(resolveResourceMarkets({
      roles: ['ops_admin', 'kiorly_finance'],
      assignments,
      product: RESOURCE_PRODUCT.providers,
      env: multi,
    })).toEqual(['AE']);
    expect(resolveResourceMarkets({
      roles: ['ops_admin', 'kiorly_finance'],
      assignments,
      product: RESOURCE_PRODUCT.bookings,
      requestedMarket: 'SA',
      env: multi,
    })).toEqual([]);
    // Legacy flat (no assignments) unchanged.
    expect(resolveResourceMarkets({ roles: ['ops_admin'], env: multi })).toEqual(['EG']);
  });

  it('missing/invalid country does not expand access (fail closed empty)', () => {
    expect(resolveResourceMarkets({ roles: ['ops_admin'], requestedMarket: 'XX', env: multi })).toEqual([]);
    expect(resolveResourceMarkets({ roles: ['ops_admin'], requestedMarket: '  ', env: multi })).toEqual(['EG']);
    expect(marketScopeWhere([]).market.in).toEqual([SCOPE_NONE]);
    expect(marketScopeWhere(['EG']).market.in).toEqual(['EG']);
  });

  it('platform_owner may list deployment markets; filters drop out-of-scope rows', () => {
    expect(resolveResourceMarkets({ roles: ['platform_owner'], env: multi })).toEqual(['EG', 'SA', 'AE']);
    const rows = [
      { id: 'eg', market: 'EG' },
      { id: 'sa', market: 'SA' },
      { id: 'bad', market: null },
    ];
    expect(filterRowsByMarkets(['EG'], rows).map((r) => r.id)).toEqual(['eg']);
    expect(filterRowsByMarkets([], rows)).toEqual([]);
  });

  it('Marketplace ops cannot see Business-only resource families; Business cannot see Marketplace bookings', () => {
    expect(RESOURCE_PRODUCT.bookings).toBe('marketplace');
    expect(RESOURCE_PRODUCT.providers).toBe('business');
    expect(RESOURCE_PRODUCT.partner_connections).toBe('business');

    expect(resourceFamilyAllowedByRoles(['marketplace_super_admin'], 'bookings', { legacyBroadEnabled: false })).toBe(true);
    expect(resourceFamilyAllowedByRoles(['marketplace_super_admin'], 'providers', { legacyBroadEnabled: false })).toBe(false);
    expect(resourceFamilyAllowedByRoles(['marketplace_super_admin'], 'partner_connections', { legacyBroadEnabled: false })).toBe(false);
    expect(resourceFamilyAllowedByRoles(['marketplace_super_admin'], 'leads', { legacyBroadEnabled: false })).toBe(false);

    expect(resourceFamilyAllowedByRoles(['business_super_admin'], 'providers', { legacyBroadEnabled: false })).toBe(true);
    expect(resourceFamilyAllowedByRoles(['business_super_admin'], 'bookings', { legacyBroadEnabled: false })).toBe(false);
    expect(resourceFamilyAllowedByRoles(['business_super_admin'], 'liquidity', { legacyBroadEnabled: false })).toBe(false);
  });

  it('resourceScopeFor reuses allowedMarketsForRoles when assignments omitted', () => {
    expect(resourceScopeFor(['marketplace_super_admin'], multi).markets).toEqual(['EG']);
    expect(resourceScopeFor(['platform_owner'], multi).markets).toEqual(['EG', 'SA', 'AE']);
  });
});
