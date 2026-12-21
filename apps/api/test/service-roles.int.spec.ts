import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ModulesContainer } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { useAppModule, createServiceModule, dependencyOnlyControllers } from '@kiorly/platform/service-profile/service-profile-public';
import { serviceExtras } from '../src/service-bootstrap';
import { setupApp } from '../src/app.setup';
import { DEPENDENCY_ROOTS } from '@kiorly/platform/service-profile/service-profile-public';

useAppModule(AppModule);
/** Stage 4 (Docs/SERVICE_SEPARATION_DESIGN.md): each service boots alone from the same code, answers live/ready without the peer, and 404s the other zone's dependency-only routes. */
const boot = async (role: 'marketplace') => {
  process.env.KIORLY_SERVICE_ROLE = role;
  // the marketplace boots with its provider peer configured (nothing is called: live/ready use the own database only)
  process.env.SEPARATION_PEER_PROVIDER_URL ||= 'http://127.0.0.1:1'; process.env.SEPARATION_PORT_SECRET ||= 'test-only-service-roles-secret-0123456789'; process.env.SEPARATION_PORT_CALLER ||= 'marketplace';
  const mod = await Test.createTestingModule({ imports: [createServiceModule(role, serviceExtras(role))] }).compile();
  const app: INestApplication = mod.createNestApplication({ rawBody: true, logger: false });
  setupApp(app);
  await app.init();
  return { app, blocked: dependencyOnlyControllers(app.get(ModulesContainer), role) };
};

// The provider entry point is tested in kiorly-provider-services (service-roles there). Here: the marketplace, which has no dependency-only roots any more.
describe.each(['marketplace'] as const)('%s service entry point', (role) => {
  let app: INestApplication; let blocked: Set<Function>;
  beforeAll(async () => { ({ app, blocked } = await boot(role)); }, 180_000);
  afterAll(async () => { await app?.close(); delete process.env.KIORLY_SERVICE_ROLE; });

  it('boots alone and answers live and ready from its own database only', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/health/live')).status).toBe(200);
    const ready = await request(app.getHttpServer()).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
  });

  it('reports its role on /health/service without consulting the peer', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health/service');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ service: role, independentReadiness: true });
  });

  it('has no dependency-only roots: the provider zone is reached over signed HTTP only, so there is nothing to block', () => {
    expect(DEPENDENCY_ROOTS[role]).toEqual([]);
    expect(blocked.size).toBe(0);
  });

  it('does not serve a provider route (booking, catalog): plain 404, the code is not in this service', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/search/providers?q=x')).status).toBe(404);
  });
});
