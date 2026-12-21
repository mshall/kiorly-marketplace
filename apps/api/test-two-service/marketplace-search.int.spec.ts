import request from 'supertest';
import { createCtx, type TestCtx } from '../test/harness';

/**
 * Failure matrix row "PROVIDER services down": the MARKETPLACE service keeps answering provider search from its last-known-good copy, marked degraded and
 * stale, over the signed ProviderDirectoryPort; a query it never saw gets an empty, marked answer; the marketplace stays ready. Here the provider is the REAL
 * provider service, reached through a TCP fault proxy (`ctx.providerFault`): stopping the proxy gives the marketplace connection refused, exactly as a provider
 * that is down. The provider process itself is untouched.
 */
let ctx: TestCtx;
beforeAll(async () => { ctx = await createCtx({ providerFault: true }); }, 240_000);
afterAll(async () => { await ctx.close(); });

it('serves live while the provider service is up, and remembers the answer', async () => {
  const before = ctx.providerFault!.connections;
  const r = await ctx.http().get('/api/v1/discovery/providers?q=dentist&pageSize=5');
  expect(r.status).toBe(200); expect(r.body).toMatchObject({ source: 'live', degraded: false });
  expect(ctx.providerFault!.connections).toBeGreaterThan(before); // the answer came over the signed port from the real provider
});
it('the marketplace service does not serve provider routes at all (the provider zone is not in this service)', async () => {
  // straight at the marketplace process (the gateway would send this path to the provider, which does serve it)
  expect((await request(ctx.app.getHttpServer()).get('/api/v1/search/providers?q=x')).status).toBe(404);
});
it('with the provider service stopped: same query is served from the copy, marked stale; an unseen query is empty and marked; ready stays green', async () => {
  await ctx.providerFault!.stop(); // connection refused from here on
  const seen = await ctx.http().get('/api/v1/discovery/providers?q=dentist&pageSize=5');
  expect(seen.status).toBe(200); expect(seen.body).toMatchObject({ source: 'cache', degraded: true });
  expect(seen.body.cachedAt).toBeTruthy();
  const fresh = await ctx.http().get('/api/v1/discovery/providers?q=never-seen');
  expect(fresh.status).toBe(200); expect(fresh.body).toMatchObject({ source: 'none', degraded: true, result: { items: [], total: 0 } });
  expect((await ctx.http().get('/api/v1/health/ready')).status).toBe(200);
  await ctx.providerFault!.start();
});
