import { legacyRxToken, parseRxToken, rxToken, rxTokenValid } from './rx';
import { assertRxSecret, rxSecretProblem } from '@kiorly/platform/common/security';
import { normalisePrescriber, normaliseRxItem } from './records.service';

describe('prescription verification token (kxrx2)', () => {
  const at = new Date('2026-10-21T09:00:00.000Z');
  const now = Date.parse('2026-11-01T09:00:00.000Z');
  it.each(['kx_rec_abc123XYZ', 'demo_rec_mk01_rx'])('round-trips for record id %s', (id) => {
    const { token, claims } = rxToken(id, at, { now });
    const p = parseRxToken(token)!;
    expect(p.v).toBe(2);
    expect(p.v === 2 && p.claims).toEqual(claims);
    expect(rxTokenValid(p, at)).toBe(true);
  });
  it('carries an expiry inside the MAC: changing exp, purpose, audience or issue time breaks it', () => {
    const { token } = rxToken('kx_rec_a1b', at, { now, ttlMs: 3_600_000 });
    const [pre, id, purpose, iat, exp, aud, mac] = token.split('.');
    const tamper = (parts: string[]) => parseRxToken(parts.join('.'));
    expect(rxTokenValid(tamper([pre!, id!, purpose!, iat!, (parseInt(exp!, 36) + 1e9).toString(36), aud!, mac!])!, at)).toBe(false);
    expect(rxTokenValid(tamper([pre!, id!, 'O', iat!, exp!, aud!, mac!])!, at)).toBe(false);
    expect(rxTokenValid(tamper([pre!, id!, purpose!, iat!, exp!, 'ph_9', mac!])!, at)).toBe(false);
    expect(rxTokenValid(parseRxToken(token)!, new Date('2026-10-22T09:00:00.000Z'))).toBe(false); // re-signed prescription
  });
  it('clamps the expiry to the prescription validity and never goes before the revocation instant', () => {
    const { claims } = rxToken('kx_rec_a1b', at, { now, maxExpiresAtMs: now + 1000 });
    expect(claims.expiresAtMs).toBe(now + 1000);
    expect(rxToken('kx_rec_a1b', at, { now, notBeforeMs: now + 50 }).claims.issuedAtMs).toBe(now + 51);
  });
  it('binds an audience (pharmacy) and a purpose', () => {
    const { claims } = rxToken('kx_rec_a1b', at, { now, audience: 'ph_1', purpose: 'O' });
    expect(claims).toMatchObject({ audience: 'ph_1', purpose: 'O' });
    expect(() => rxToken('kx_rec_a1b', at, { audience: 'a.b' })).toThrow();
  });
  it('legacy kxrx1 tokens still parse and validate (deprecation window enforced by the service)', () => {
    const t = legacyRxToken('demo_rec_mk01_rx', at);
    expect(rxTokenValid(parseRxToken(t)!, at)).toBe(true);
    expect(rxTokenValid(parseRxToken(t)!, new Date('2026-10-22T09:00:00.000Z'))).toBe(false);
  });
  it('rejects malformed tokens', () => {
    const t = rxToken('demo_rec_mk01_rx', at, { now }).token;
    for (const bad of ['', 'kxrx1.x.y', 'kxrx3.a.b', t + 'x', t.replace('kxrx2', 'kxrx1'), 'kxrx2..Q.1.2.any.' + 'A'.repeat(32), 'x'.repeat(400)]) expect(parseRxToken(bad)).toBeNull();
  });
});

describe('Rx secret guard (fail closed outside local development)', () => {
  const good = 'a'.repeat(16) + 'B'.repeat(16);
  it('local development may use the default', () => { expect(rxSecretProblem({})).toBeNull(); expect(rxSecretProblem({ KX_ENV: 'dev' })).toBeNull(); });
  it.each(['test', 'staging', 'pilot', 'prod', 'production', 'typo'])('KX_ENV=%s needs a real secret', (kx) => {
    expect(rxSecretProblem({ KX_ENV: kx })).toBe('MISSING');
    expect(rxSecretProblem({ KX_ENV: kx, RX_VERIFY_HMAC_SECRET: 'rx_dev_verify_secret_change_me' })).toBe('DEV_DEFAULT');
    expect(rxSecretProblem({ KX_ENV: kx, RX_VERIFY_HMAC_SECRET: 'short' })).toBe('TOO_SHORT');
    expect(rxSecretProblem({ KX_ENV: kx, RX_VERIFY_HMAC_SECRET: 'x_change_me_' + good })).toBe('PLACEHOLDER');
    expect(rxSecretProblem({ KX_ENV: kx, RX_VERIFY_HMAC_SECRET: good })).toBeNull();
  });
  it('production NODE_ENV is strict even without KX_ENV, and ALLOW_INSECURE_DEFAULT_SECRETS does not help', () => {
    expect(() => assertRxSecret({ NODE_ENV: 'production', ALLOW_INSECURE_DEFAULT_SECRETS: 'true' })).toThrow(/RX_VERIFY_HMAC_SECRET is MISSING/);
    expect(() => assertRxSecret({ NODE_ENV: 'production', RX_VERIFY_HMAC_SECRET: good })).not.toThrow();
  });
});

describe('Rx content carried from the issuer (nothing defaulted)', () => {
  it('keeps real quantity and never invents one', () => {
    expect(normaliseRxItem({ name: 'Amoxicillin', quantity: 21, quantityUnit: 'capsule', refills: 1, quantitySource: 'PRESCRIBER', junk: 1 })).toEqual({ name: 'Amoxicillin', quantity: 21, quantityUnit: 'capsule', refills: 1, quantitySource: 'PRESCRIBER' });
    expect(normaliseRxItem({ name: 'X' })).toEqual({ name: 'X' });
    expect(normaliseRxItem({ name: 'X', quantity: 0 })).toEqual({ name: 'X' });
  });
  it('keeps prescriber name, licence and facility', () => {
    expect(normalisePrescriber({ name: 'Dr A', licenceNo: 'L-1', licenceVerified: true, facility: { id: 'c1', name: 'Clinic' }, x: 1 })).toEqual({ name: 'Dr A', licenceNo: 'L-1', licenceVerified: true, facility: { id: 'c1', name: 'Clinic' } });
    expect(normalisePrescriber(null)).toBeUndefined();
  });
});
