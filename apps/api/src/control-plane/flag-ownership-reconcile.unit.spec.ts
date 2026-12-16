/** V5 closure: after the kiorex.* → kiorly.* rename (PR #298) ownership still follows product, every alias resolves, and the product supers own disjoint sets. */
import { FLAG_CATALOGUE, FLAG_ALIASES, canonicalFlagKey } from './flag-catalogue';
import { flagOwner, ownsFlagProduct, BUSINESS_FLAG_PRODUCTS } from '../auth/internal-roles';

const keys = new Set(FLAG_CATALOGUE.map((f) => f.key));
describe('flag ownership reconciliation', () => {
  it('every legacy alias resolves to a catalogue key', () => {
    const dead = Object.entries(FLAG_ALIASES).filter(([, to]) => !keys.has(to)).map(([from]) => from);
    expect(dead).toEqual([]);
    for (const [from, to] of Object.entries(FLAG_ALIASES)) expect(canonicalFlagKey(from)).toBe(to);
  });
  it('catalogue keys are unique', () => { expect(keys.size).toBe(FLAG_CATALOGUE.length); });
  it('business console owns exactly the Business products; marketplace the rest; sets are disjoint', () => {
    for (const f of FLAG_CATALOGUE) {
      const biz = BUSINESS_FLAG_PRODUCTS.includes(f.product);
      expect(flagOwner(f.product)).toBe(biz ? 'business' : 'marketplace');
      expect(ownsFlagProduct(['business_super_admin'], f.product)).toBe(biz);
      expect(ownsFlagProduct(['marketplace_super_admin'], f.product)).toBe(!biz);
      expect(ownsFlagProduct(['platform_owner'], f.product)).toBe(true);
    }
  });
  it('tally (informational)', () => {
    const t = { business: 0, marketplace: 0 } as Record<string, number>;
    for (const f of FLAG_CATALOGUE) t[flagOwner(f.product)]++;
    console.log('FLAG_OWNER_TALLY', JSON.stringify({ total: FLAG_CATALOGUE.length, aliases: Object.keys(FLAG_ALIASES).length, ...t }));
  });
});
