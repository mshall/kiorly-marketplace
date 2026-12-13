import { describe, expect, it } from '@jest/globals';
import {
  assertTicketInScope,
  parseTicketProductScope,
  supportTicketFreeTextBlocked,
  supportTicketFreeTextWarnings,
  ticketProductScopesForRoles,
  ticketScopeFor,
  ticketScopeWhere,
} from './control-center-tickets';

describe('Control Center support ticket isolation', () => {
  it('maps roles to product scopes without Cartesian expansion', () => {
    expect(ticketProductScopesForRoles(['platform_owner'])).toEqual(['marketplace', 'business', 'global']);
    expect(ticketProductScopesForRoles(['support', 'ops_admin'])).toEqual(['marketplace']);
    expect(ticketProductScopesForRoles(['marketplace_super_admin'])).toEqual(['marketplace']);
    expect(ticketProductScopesForRoles(['business_super_admin'])).toEqual(['business']);
    expect(ticketProductScopesForRoles(['kiorly_support'])).toEqual(['business']);
    expect(ticketProductScopesForRoles(['finance'])).toEqual(['global']);
  });

  it('fails closed for roles without a ticket scope', () => {
    expect(ticketProductScopesForRoles([])).toEqual([]);
    expect(ticketProductScopesForRoles(['patient'])).toEqual([]);
    expect(ticketScopeWhere(ticketScopeFor(['patient'])).productScope.in).toEqual(['__none__']);
  });

  it('builds where clauses from role-derived scope (EG-only for non-owners)', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };
    const mx = ticketScopeFor(['support'], env);
    expect(mx.markets).toEqual(['EG']);
    expect(mx.productScopes).toEqual(['marketplace']);
    expect(ticketScopeWhere(mx)).toEqual({
      productScope: { in: ['marketplace'] },
      market: { in: ['EG'] },
    });
    const owner = ticketScopeFor(['platform_owner'], env);
    expect(owner.markets).toEqual(['EG', 'SA', 'AE']);
  });

  it('rejects out-of-scope rows and unauthorized productScope filters', () => {
    const scope = ticketScopeFor(['support']);
    expect(assertTicketInScope(scope, { productScope: 'marketplace', market: 'EG' })).toBe(true);
    expect(assertTicketInScope(scope, { productScope: 'business', market: 'EG' })).toBe(false);
    expect(assertTicketInScope(scope, { productScope: 'marketplace', market: 'SA' })).toBe(false);
    expect(parseTicketProductScope('business', scope.productScopes)).toBeNull();
    expect(parseTicketProductScope('marketplace', scope.productScopes)).toBe('marketplace');
  });

  it('emits free-text findings and hard-blocks sensitive paste (not PHI detection)', () => {
    const w = supportTicketFreeTextWarnings('Call +201012345678 about prescription', 'email me at a@b.com');
    expect(w.some((x) => /phone/i.test(x))).toBe(true);
    expect(w.some((x) => /email/i.test(x))).toBe(true);
    expect(w.some((x) => /clinical/i.test(x))).toBe(true);
    expect(supportTicketFreeTextBlocked('Call +201012345678 about prescription', 'email me at a@b.com')).toBe(true);
    expect(supportTicketFreeTextWarnings('Payment failed for booking', null)).toEqual([]);
    expect(supportTicketFreeTextBlocked('Payment failed for booking', null)).toBe(false);
  });
});
