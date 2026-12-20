import { DegradedCache } from './degraded-cache';
import { MarketplaceSearchService } from './marketplace-search.service';
import { PortError, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';

describe('degraded cache', () => {
  it('keeps the newest entries, expires old ones and reports when it was cached', () => {
    let t = 1000; const c = new DegradedCache<number>(2, 100, () => t);
    c.put('a', 1); c.put('b', 2); c.put('c', 3);
    expect(c.get('a')).toBeUndefined(); expect(c.get('c')?.v).toBe(3); expect(c.get('c')?.cachedAt).toBe(new Date(1000).toISOString());
    t = 1200; expect(c.get('b')).toBeUndefined();
  });
});
describe('marketplace search', () => {
  const make = (impl: (q: unknown) => Promise<unknown>) => new MarketplaceSearchService({ get: () => ({ search: impl }) } as never);
  it('normalises the query (only known keys, trimmed, numbers finite)', () => {
    expect(MarketplaceSearchService.normalise({ q: '  x ', evil: '1', page: '2', pageSize: 'abc', specialty: '' })).toEqual({ q: 'x', page: 2 });
  });
  it('live, then stale on an unavailable peer, then empty for an unseen query; a definitive refusal is not degraded', async () => {
    let up = true;
    const s = make(async () => { if (up) return { items: [1], total: 1 }; throw new PortUnavailableError('PORT_NETWORK'); });
    expect(await s.search({ q: 'a' })).toMatchObject({ source: 'live', degraded: false });
    up = false;
    expect(await s.search({ q: 'a' })).toMatchObject({ source: 'cache', degraded: true, reason: 'PORT_NETWORK', result: { items: [1] } });
    expect(await s.search({ q: 'b' })).toMatchObject({ source: 'none', degraded: true, result: { items: [], total: 0 } });
    const refusing = make(async () => { throw new PortError(422, 'BAD_QUERY'); });
    await expect(refusing.search({ q: 'a' })).rejects.toMatchObject({ status: 422 });
  });
});
