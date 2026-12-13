import { describe, expect, it } from '@jest/globals';
import {
  resolveRoleAssignments,
  unauthorizedCartesianMixes,
} from '../auth/assignments-public';
import {
  assertTicketInScope,
  ownershipIdsFromAssignments,
  parseTicketProductScope,
  supportTicketFreeTextBlocked,
  supportTicketFreeTextWarnings,
  ticketProductScopesForRoles,
  ticketScopeFor,
  ticketScopeWhere,
} from './control-center-tickets';
import type { AuthRoleAssignment } from '../common/auth';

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
    expect((ticketScopeWhere(ticketScopeFor(['patient'])).productScope as { in: string[] }).in).toEqual(['__none__']);
  });

  it('builds where clauses from role-derived scope (EG-only for non-owners)', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };
    const mx = ticketScopeFor(['support'], env);
    expect(mx.markets).toEqual(['EG']);
    expect(mx.productScopes).toEqual(['marketplace']);
    expect(mx.organizationIds).toBeUndefined();
    expect(mx.tenantIds).toBeUndefined();
    expect(ticketScopeWhere(mx)).toEqual({
      productScope: { in: ['marketplace'] },
      market: { in: ['EG'] },
    });
    const owner = ticketScopeFor(['platform_owner'], env);
    expect(owner.markets).toEqual(['EG', 'SA', 'AE']);
  });

  it('R-06: synthetic kx_role_assignments deny SA; legacy flat token still EG-only', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };
    const claim = resolveRoleAssignments({
      kxRoles: ['support', 'platform_owner'],
      kxRoleAssignments: [{
        role: 'support', productScope: 'marketplace', countries: ['EG'], verticals: ['*'], status: 'ACTIVE',
      }],
      deploymentMarkets: ['EG', 'SA', 'AE'],
    });
    const scoped = ticketScopeFor(['support', 'platform_owner'], env, claim);
    expect(scoped.markets).toEqual(['EG']);
    expect(assertTicketInScope(scoped, { productScope: 'marketplace', market: 'SA' })).toBe(false);
    expect(assertTicketInScope(scoped, { productScope: 'marketplace', market: 'EG' })).toBe(true);

    // Legacy flat (no assignments arg) keeps today's EG pilot for department seats.
    const legacy = ticketScopeFor(['support'], env);
    expect(legacy.markets).toEqual(['EG']);
    expect(assertTicketInScope(legacy, { productScope: 'marketplace', market: 'SA' })).toBe(false);
  });

  it('R-06: assignments do not form a cross-product Cartesian market union for tickets', () => {
    const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };
    const assignments = resolveRoleAssignments({
      kxRoles: ['ops_admin', 'kiorly_finance'],
      kxRoleAssignments: [
        { role: 'ops_admin', product: 'marketplace', countries: ['EG'], vertical: 'pharmacy' },
        { role: 'kiorly_finance', productScope: 'business', countries: ['AE'], verticals: ['clinic'] },
      ],
      deploymentMarkets: ['EG', 'SA', 'AE'],
    });
    // ticketScopeFor uses the flat assignment-market union (no product filter) — still no SA invented.
    const scope = ticketScopeFor(['ops_admin', 'kiorly_finance'], env, assignments);
    expect(scope.markets.sort()).toEqual(['AE', 'EG']);
    expect(scope.markets).not.toContain('SA');
    expect(unauthorizedCartesianMixes(assignments).map((m) => m.label)).toEqual(expect.arrayContaining([
      'ops_admin @ marketplace/AE/pharmacy',
      'kiorly_finance @ business/EG/clinic',
    ]));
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

  describe('R-10 organization / tenant ownership', () => {
    const orgSeat: AuthRoleAssignment = {
      role: 'support',
      productScope: 'marketplace',
      countries: ['EG'],
      verticals: ['*'],
      organizations: ['org_a'],
      status: 'ACTIVE',
    };
    const tenantSeat: AuthRoleAssignment = {
      role: 'kiorly_support',
      productScope: 'business',
      countries: ['EG'],
      verticals: ['*'],
      tenants: ['tn_a'],
      status: 'ACTIVE',
    };

    it('derives organizationIds/tenantIds from structured assignments on AuthUser', () => {
      const scope = ticketScopeFor({
        roles: ['support'],
        roleAssignments: [orgSeat],
      });
      expect(scope.organizationIds).toEqual(['org_a']);
      expect(scope.tenantIds).toBeUndefined();
      expect(ticketScopeWhere(scope)).toEqual({
        productScope: { in: ['marketplace'] },
        market: { in: ['EG'] },
        organizationId: { in: ['org_a'] },
      });
      expect(assertTicketInScope(scope, {
        productScope: 'marketplace', market: 'EG', organizationId: 'org_a',
      })).toBe(true);
      expect(assertTicketInScope(scope, {
        productScope: 'marketplace', market: 'EG', organizationId: 'org_other',
      })).toBe(false);
      expect(assertTicketInScope(scope, {
        productScope: 'marketplace', market: 'EG', organizationId: null,
      })).toBe(false);
    });

    it('derives tenantIds and asserts tenant-restricted seats', () => {
      const scope = ticketScopeFor({
        roles: ['kiorly_support'],
        roleAssignments: [tenantSeat],
      });
      expect(scope.tenantIds).toEqual(['tn_a']);
      expect(ticketScopeWhere(scope).tenantId).toEqual({ in: ['tn_a'] });
      expect(assertTicketInScope(scope, {
        productScope: 'business', market: 'EG', tenantId: 'tn_a',
      })).toBe(true);
      expect(assertTicketInScope(scope, {
        productScope: 'business', market: 'EG', tenantId: 'tn_other',
      })).toBe(false);
    });

    it('keeps legacy flat roles unrestricted (empty org/tenant lists via resolveRoleAssignments fallback)', () => {
      const flat = ticketScopeFor(['support', 'ops_admin']);
      expect(flat.organizationIds).toBeUndefined();
      expect(flat.tenantIds).toBeUndefined();
      expect(ticketScopeWhere(flat)).toEqual({
        productScope: { in: ['marketplace'] },
        market: { in: ['EG'] },
      });
      expect(assertTicketInScope(flat, {
        productScope: 'marketplace', market: 'EG', organizationId: 'any_org', tenantId: 'any_tn',
      })).toBe(true);
      const fromFallback = ownershipIdsFromAssignments([]);
      expect(fromFallback).toEqual({ organizationIds: [], tenantIds: [] });
    });

    it('treats wildcard / missing org lists as unrestricted even when claim is present', () => {
      const wild: AuthRoleAssignment = {
        role: 'support',
        productScope: 'marketplace',
        countries: ['EG'],
        verticals: ['*'],
        organizations: ['*'],
        status: 'ACTIVE',
      };
      expect(ticketScopeFor({ roles: ['support'], roleAssignments: [wild] }).organizationIds).toBeUndefined();
      const mixed: AuthRoleAssignment[] = [
        orgSeat,
        {
          role: 'ops_admin',
          productScope: 'marketplace',
          countries: ['EG'],
          verticals: ['*'],
          status: 'ACTIVE',
        },
      ];
      // One unrestricted assignment ⇒ seat stays unrestricted for org ownership.
      expect(ticketScopeFor({ roles: ['support', 'ops_admin'], roleAssignments: mixed }).organizationIds).toBeUndefined();
    });
  });
});
