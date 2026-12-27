import { defaultPmaSeedRows, seedProviderPmaDefaults, PMA_SEED_PRODUCTS } from '../test/two-service-pma-seed';

describe('two-service PMA seed (mirrors the provider default fixture, spec 7.4)', () => {
  const rows = defaultPmaSeedRows();
  it('has one COUNTRY row per country and one PRODUCT row per country and product', () => {
    expect(rows.filter((r) => r.level === 'COUNTRY').map((r) => r.scope.country).sort()).toEqual(['EG', 'SA']);
    expect(rows.filter((r) => r.level === 'PRODUCT')).toHaveLength(2 * PMA_SEED_PRODUCTS.length);
    expect(new Set(rows.map((r) => r.policyId)).size).toBe(rows.length);
  });
  it('seeds only ACTIVE ENABLE rows for the three non-marketplace modes', () => {
    for (const r of rows) {
      expect(r.status).toBe('ACTIVE'); expect(r.effect).toBe('ENABLE'); expect(r.authorRef).toBe('TEST_FIXTURE');
      expect(r.modes).toEqual(['INTERNAL_TESTING', 'PROVIDER_ONBOARDING', 'STANDALONE_BUSINESS_OPERATION']);
      expect(r.modes.some((m) => m.startsWith('MARKETPLACE') || m === 'COMMERCIALLY_LAUNCHED_MARKETPLACE')).toBe(false);
    }
  });
  it('writes the committed set (setVersion 1, emergencyEpoch 0) then every row', async () => {
    const q: string[] = [];
    await seedProviderPmaDefaults({ query: (async (s: string) => { q.push(s); return { rows: [] }; }) as never });
    expect(q[0]).toContain('"ProviderAvailabilityPolicySet"');
    expect(q).toHaveLength(1 + rows.length);
  });
});
