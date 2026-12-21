import { createCtx, type TestCtx } from '../test/harness';

/**
 * Failure matrix row "PROVIDER services down": the MARKETPLACE service keeps answering provider search from its last-known-good copy, marked degraded and
 * stale, over the signed ProviderDirectoryPort; a query it never saw gets an empty, marked answer; the marketplace stays ready. The provider is the fake peer
 * (stage 4: the provider service is its own repository), stopped mid-suite to prove the fall-back.
 */
let ctx: TestCtx;
beforeAll(async () => { ctx = await createCtx({ fakeProvider: true }); }, 240_000);
afterAll(async () => { await ctx.close(); });

it('serves live while the provider service is up, and remembers the answer', async () => {
  ctx.provider!.port('provider-directory', 'search', async () => ({ items: [{ id: 'lst_1' }], total: 1 }));
  const r = await ctx.http().get('/api/v1/discovery/providers?q=dentist&pageSize=5');
  expect(r.status).toBe(200); expect(r.body).toMatchObject({ source: 'live', degraded: false });
  expect(ctx.provider!.callsOf('port:provider-directory', 'search')).toHaveLength(1);
});
it('the marketplace service does not serve provider routes at all (the provider zone is not in this service)', async () => {
  expect((await ctx.http().get('/api/v1/search/providers?q=x')).status).toBe(404);
});
it('with the provider service stopped: same query is served from the copy, marked stale; an unseen query is empty and marked; ready stays green', async () => {
  await ctx.provider!.stop(); // the peer is gone: connection refused
  const seen = await ctx.http().get('/api/v1/discovery/providers?q=dentist&pageSize=5');
  expect(seen.status).toBe(200); expect(seen.body).toMatchObject({ source: 'cache', degraded: true });
  expect(seen.body.cachedAt).toBeTruthy();
  const fresh = await ctx.http().get('/api/v1/discovery/providers?q=never-seen');
  expect(fresh.status).toBe(200); expect(fresh.body).toMatchObject({ source: 'none', degraded: true, result: { items: [], total: 0 } });
  expect((await ctx.http().get('/api/v1/health/ready')).status).toBe(200);
});
