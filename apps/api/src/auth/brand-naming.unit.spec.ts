import { describe, expect, it } from '@jest/globals';
import { BRAND_WIRE_ALIASES, brandProductLabel, normalizeBrandKey } from './internal-roles';

describe('NX-CC-BRAND-KIORX-ALIAS normalizeBrandKey', () => {
  it('accepts canonical product aliases and legacy wire keys', () => {
    expect(normalizeBrandKey('marketplace')).toBe('kiorex');
    expect(normalizeBrandKey('business')).toBe('kiorly');
    expect(normalizeBrandKey('kiorex')).toBe('kiorex');
    expect(normalizeBrandKey('kiorly')).toBe('kiorly');
    expect(normalizeBrandKey('MARKETPLACE')).toBe('kiorex');
    expect(normalizeBrandKey(' Business ')).toBe('kiorly');
  });

  it('rejects unknown brand keys (fail closed for query params)', () => {
    expect(normalizeBrandKey('kiorex-patient')).toBeUndefined();
    expect(normalizeBrandKey('')).toBeUndefined();
    expect(normalizeBrandKey(null)).toBeUndefined();
    expect(normalizeBrandKey(1)).toBeUndefined();
  });

  it('maps wire keys to product labels (never show kiorex to operators)', () => {
    expect(brandProductLabel('kiorex')).toBe('Marketplace');
    expect(brandProductLabel('kiorly')).toBe('Business');
    expect(BRAND_WIRE_ALIASES.marketplace).toBe('kiorex');
    expect(BRAND_WIRE_ALIASES.business).toBe('kiorly');
  });
});
