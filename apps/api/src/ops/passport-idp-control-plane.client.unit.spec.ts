import { describe, expect, it, jest } from '@jest/globals';
import { PassportIdpControlPlaneClient } from './passport-idp-control-plane.client';

describe('PassportIdpControlPlaneClient', () => {
  it('caches listConfigs within TTL', async () => {
    let calls = 0;
    const fetchImpl = jest.fn(async (url: string) => {
      calls++;
      expect(url).toContain('/api/v1/idp/configs');
      return new Response(JSON.stringify({ configs: [{ id: 'IDPCFG-1', provider: 'cognito', revision: 1, state: 'DRAFT', configDigest: 'd', makerSub: null, checkerSub: null, updatedAt: 't' }] }), { status: 200 });
    });
    const client = new PassportIdpControlPlaneClient().withFetch(fetchImpl as unknown as typeof fetch);
    const bearer = 'test-operator-token';
    const a = await client.listConfigs(bearer, 'cache-key');
    const b = await client.listConfigs(bearer, 'cache-key');
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(calls).toBe(1);
    client.invalidateLifecycleCache('cache-key');
    await client.listConfigs(bearer, 'cache-key');
    expect(calls).toBe(2);
  });
});