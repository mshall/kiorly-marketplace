/**
 * R11-02 — Provider Acquisition CRM resource ABAC pure helpers.
 */
import { describe, expect, it } from '@jest/globals';
import type { RoleAssignment } from '@kiorly/platform/auth/assignments-public';
import {
  assertPacResourceAccess,
  pacProspectScopeWhere,
  pacScopeFor,
  resolvePacMarkets,
} from './provider-acquisition-scope';

const env = { CONTROL_CENTER_MARKETS: 'EG,SA,AE' };

const seat = (over: Partial<RoleAssignment> = {}): RoleAssignment => ({
  role: 'kiorly_sales',
  productScope: 'business',
  countries: ['EG'],
  verticals: ['*'],
  status: 'ACTIVE',
  source: 'claim',
  ...over,
});

describe('R11-02 Provider Acquisition CRM resource ABAC', () => {
  it('list markets fail closed for out-of-scope filter; SA seat denied on EG write', () => {
    const principal = {
      roles: ['kiorly_sales'],
      assignments: [seat({ countries: ['SA'] })],
    };
    expect(resolvePacMarkets({ principal, env })).toEqual(['SA']);
    expect(resolvePacMarkets({ principal, requestedMarket: 'EG', env })).toEqual([]);
    expect(assertPacResourceAccess({ principal, action: 'write', market: 'EG', vertical: 'clinic', env }).ok).toBe(false);
    expect(assertPacResourceAccess({ principal, action: 'write', market: 'SA', vertical: 'clinic', env }).ok).toBe(true);
  });

  it('empty covering seats yield empty prospect where', () => {
    const principal = {
      roles: ['kiorly_sales'],
      assignments: [seat({ productScope: 'marketplace' })],
    };
    const scope = pacScopeFor(principal, { action: 'read', env });
    expect(scope.tuples).toEqual([]);
    expect(pacProspectScopeWhere(scope)).toEqual({ id: '__none__' });
  });
});
