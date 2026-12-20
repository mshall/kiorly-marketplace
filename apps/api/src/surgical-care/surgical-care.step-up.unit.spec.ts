import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { SurgicalPolicyGuard } from './surgical-care.policy';

/** V4.3 item 74: auth_time must be a recent past instant in seconds, from an MFA sign-in. */
describe('surgical step-up freshness', () => {
  const guard = new SurgicalPolicyGuard({ get: () => 'scope.grant' } as unknown as Reflector);
  const run = (claims: Record<string, unknown>) => {
    const user = { sub: 'u', roles: ['ops_admin'], acr: 'urn:kiorly:acr:mfa', amr: ['otp', 'totp', 'mfa'], ...claims };
    return () => guard.canActivate({ getHandler: () => null, switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext);
  };
  const now = () => Math.floor(Date.now() / 1000);

  it.each([
    ['missing', undefined], ['not a number', '1'], ['NaN', NaN], ['infinite', Infinity], ['zero', 0],
    ['expired', now() - 301], ['in the future', now() + 120], ['milliseconds', now() * 1000],
  ])('refuses an auth_time that is %s', (_n, authTime) => expect(run({ authTime })).toThrow(/step-up/));

  it('refuses another acr or a sign-in without MFA', () => {
    expect(run({ authTime: now(), acr: 'urn:kiorly:acr:basic' })).toThrow(/step-up/);
    expect(run({ authTime: now(), amr: ['otp'] })).toThrow(/step-up/);
    expect(run({ authTime: now(), amr: undefined })).toThrow(/step-up/);
  });

  it('accepts a fresh sign-in, with clock skew', () => {
    expect(run({ authTime: now() })()).toBe(true);
    expect(run({ authTime: now() + 30 })()).toBe(true);
    expect(run({ authTime: now() - 290 })()).toBe(true);
  });
});
