import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createServiceModule, useAppModule } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras } from '../src/service-bootstrap';
import { setupApp } from '../src/app.setup';

/**
 * Failure matrix row "PROVIDER services down": the MARKETPLACE service keeps answering provider search from its last-known-good copy, marked degraded and
 * stale, over the signed ProviderDirectoryPort; a query it never saw gets an empty, marked answer; the marketplace stays ready. Two services, one process.
 */
useAppModule(AppModule);
let provider: INestApplication | undefined; let market: INestApplication;
const boot = async (role: 'provider' | 'marketplace') => {
  const mod = await Test.createTestingModule({ imports: [createServiceModule(role, serviceExtras(role))] }).compile();
  const app = mod.createNestApplication({ rawBody: true, logger: false }); setupApp(app); await app.init(); await app.listen(0); return app;
};
const port = (a: INestApplication) => (a.getHttpServer().address() as { port: number }).port;

beforeAll(async () => {
  provider = await boot('provider'); market = await boot('marketplace');
  Object.assign(process.env, {
    SEPARATION_PORT_SECRET: 'search-test-pair-secret-0123456789abcdef', SEPARATION_PORT_CALLER: 'marketplace', SEPARATION_PEER_PROVIDER_URL: `http://127.0.0.1:${port(provider)}`,
    SEPARATION_PORT_PROVIDER_DIRECTORY_REMOTE: 'true', SEPARATION_PORT_PROVIDER_DIRECTORY_SERVE: 'true',
  });
}, 240_000);
afterAll(async () => { for (const k of ['REMOTE', 'SERVE']) delete process.env[`SEPARATION_PORT_PROVIDER_DIRECTORY_${k}`]; await provider?.close(); await market?.close(); });

it('serves live while the provider service is up, and remembers the answer', async () => {
  const r = await request(market.getHttpServer()).get('/api/v1/discovery/providers?q=dentist&pageSize=5');
  expect(r.status).toBe(200); expect(r.body).toMatchObject({ source: 'live', degraded: false });
});
it('the marketplace service does not serve provider routes (catalog is dependency-only there)', async () => {
  const r = await request(market.getHttpServer()).get('/api/v1/search/providers?q=x');
  expect(r.status).toBe(404); expect(r.body.code ?? r.body.error?.code).toBe('ROUTE_NOT_SERVED_HERE');
});
it('with the provider service stopped: same query is served from the copy, marked stale; an unseen query is empty and marked; ready stays green', async () => {
  await provider!.close(); provider = undefined; // the peer is gone: connection refused
  const seen = await request(market.getHttpServer()).get('/api/v1/discovery/providers?q=dentist&pageSize=5');
  expect(seen.status).toBe(200); expect(seen.body).toMatchObject({ source: 'cache', degraded: true });
  expect(seen.body.cachedAt).toBeTruthy();
  const fresh = await request(market.getHttpServer()).get('/api/v1/discovery/providers?q=never-seen');
  expect(fresh.status).toBe(200); expect(fresh.body).toMatchObject({ source: 'none', degraded: true, result: { items: [], total: 0 } });
  expect((await request(market.getHttpServer()).get('/api/v1/health/ready')).status).toBe(200);
});
