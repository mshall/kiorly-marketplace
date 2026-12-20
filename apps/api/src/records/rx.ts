import { RX_AUDIENCE_ANY, buildRxToken, legacyRxToken as coreLegacyRxToken, parseRxToken, rxTokenValid as coreRxTokenValid, type ParsedRxToken, type RxPurpose, type RxTokenClaims } from '@kiorly/erx-core';
import { cfg } from '@kiorly/platform/common/config';
import { unavailable } from '@kiorly/platform/common/errors';
import { rxSecretProblem } from '@kiorly/platform/common/security';

/**
 * Prescription verification QR (KXM-RC-02 / CL03, hardened by eRx P0-4). The QR carries only an opaque signed token: never patient or drug data.
 * A pharmacist scans it and calls GET /rx/verify?t=<token>, which answers validity + issuing clinic id + signed date.
 *
 * `kxrx2.<recordId>.<purpose>.<issuedAtMs>.<expiresAtMs>.<audience>.<mac>` (all base36 numbers):
 *  - expires: `exp` is inside the MAC; the verifier refuses an expired token (status EXPIRED) and the issuer caps it at the prescription validity;
 *  - bound: `purpose` is Q (patient QR) or O (pharmacy order); `audience` is `any` or one pharmacy id (then the verifier must present p=<pharmacyId>);
 *  - revocable: the record carries `rxTokensRevokedAt`; a token issued at or before that instant is dead (patient revoke, amended prescription);
 *  - the MAC also binds the record's signing time, so a re-signed (amended) prescription invalidates every older token by itself.
 * Legacy `kxrx1.<recordId>.<mac24>` tokens (never expiring) still verify until signedAt + RX_LEGACY_TOKEN_DAYS, then answer UNKNOWN.
 */
export { RX_AUDIENCE_ANY, parseRxToken };
export type { ParsedRxToken, RxPurpose, RxTokenClaims };

/** The token format, MAC and parser live in `@kiorly/erx-core` (shared with the Clinic and Pharmacy); this file keeps the platform policy: fail-closed secret and default lifetimes. */
function secret(): string {
  const p = rxSecretProblem();
  if (p) throw unavailable('RX_VERIFY_NOT_CONFIGURED', 'Prescription verification is not available'); // never issue or verify on a dev/placeholder secret outside local development
  return cfg().rxVerifySecret;
}

/** Issues a v2 token. `expiresAtMs` is clamped to `maxExpiresAtMs` (the prescription validity) when given. */
export function rxToken(recordId: string, signedAt: Date, o: { purpose?: RxPurpose; audience?: string; ttlMs?: number; maxExpiresAtMs?: number | null; now?: number; notBeforeMs?: number } = {}): { token: string; claims: RxTokenClaims } {
  const purpose = o.purpose ?? 'Q';
  const ttlMs = o.ttlMs ?? (purpose === 'O' ? cfg().rxOrderTokenTtlHours : cfg().rxTokenTtlHours) * 3_600_000;
  return buildRxToken(secret(), recordId, signedAt, { ...o, purpose, ttlMs });
}

export const rxTokenValid = (p: ParsedRxToken, signedAt: Date): boolean => coreRxTokenValid(secret(), p, signedAt);
/** Legacy token (never expiring) test helper and the only way a kxrx1 token is minted: tests of the deprecation window. */
export const legacyRxToken = (recordId: string, signedAt: Date) => coreLegacyRxToken(secret(), recordId, signedAt);
export const rxVerifyUrl = (token: string) => `${cfg().rxVerifyBase}?t=${encodeURIComponent(token)}`;
/** What the app renders as a QR code. */
export const rxQrPayload = (token: string) => rxVerifyUrl(token);
