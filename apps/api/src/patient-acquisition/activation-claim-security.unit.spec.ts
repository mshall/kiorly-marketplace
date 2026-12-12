import { describe, expect, it } from '@jest/globals';
import { patientMarketplaceAcquisition as pma } from '@kiorly/engines';

/** Wave B + final-closure W1 security fixtures for ADR-110 activation claims (no HTTP; pure crypto). */
describe('activation claim security (ADR-110)', () => {
  const secret = 'security-unit-activation-secret!';

  it('rejects forged signatures and truncated tokens', () => {
    const token = pma.mintActivationClaim(secret, {
      jti: 'jti_sec_1',
      exp: Math.floor(Date.now() / 1000) + 120,
      providerDisplayName: 'Safe Clinic',
      vertical: 'CLINIC',
      marketCode: 'EG',
      orgRef: 'org_hash',
    });
    expect(pma.verifyActivationClaim(secret, token).ok).toBe(true);
    const forged = token.replace(/\.[0-9a-f]+$/i, `.${"0".repeat(64)}`);
    expect(pma.verifyActivationClaim(secret, forged).ok).toBe(false);
    expect(pma.verifyActivationClaim(secret, `${token}x`).ok).toBe(false);
    expect(pma.verifyActivationClaim(secret, 'kxpa1.e30.00').ok).toBe(false);
    expect(pma.verifyActivationClaim('other-secret-not-the-same!!', token).ok).toBe(false);
  });

  it('refuses clinical payload at mint time', () => {
    expect(() =>
      pma.mintActivationClaim(secret, {
        jti: 'jti_sec_2',
        exp: Math.floor(Date.now() / 1000) + 120,
        providerDisplayName: 'Your lab result is ready',
        vertical: 'CLINIC',
        marketCode: 'EG',
        orgRef: 'org_hash',
      }),
    ).toThrow(/invitation_payload_unsafe/);
  });
});
