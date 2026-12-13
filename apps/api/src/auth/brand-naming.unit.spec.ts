import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BRAND_WIRE_ALIASES, brandProductLabel, normalizeBrandKey } from './internal-roles';

describe('NX-CC-BRAND-KIORX-ALIAS normalizeBrandKey', () => {
  it('accepts canonical product aliases and legacy wire keys', () => {
    assert.equal(normalizeBrandKey('marketplace'), 'kiorex');
    assert.equal(normalizeBrandKey('business'), 'kiorly');
    assert.equal(normalizeBrandKey('kiorex'), 'kiorex');
    assert.equal(normalizeBrandKey('kiorly'), 'kiorly');
    assert.equal(normalizeBrandKey('MARKETPLACE'), 'kiorex');
    assert.equal(normalizeBrandKey(' Business '), 'kiorly');
  });

  it('rejects unknown brand keys (fail closed for query params)', () => {
    assert.equal(normalizeBrandKey('kiorex-patient'), undefined);
    assert.equal(normalizeBrandKey(''), undefined);
    assert.equal(normalizeBrandKey(null), undefined);
    assert.equal(normalizeBrandKey(1), undefined);
  });

  it('maps wire keys to product labels (never show kiorex to operators)', () => {
    assert.equal(brandProductLabel('kiorex'), 'Marketplace');
    assert.equal(brandProductLabel('kiorly'), 'Business');
    assert.equal(BRAND_WIRE_ALIASES.marketplace, 'kiorex');
    assert.equal(BRAND_WIRE_ALIASES.business, 'kiorly');
  });
});
