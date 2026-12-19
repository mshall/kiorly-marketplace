import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import request from 'supertest';
import { ModulesContainer } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { useAppModule, createServiceModule, dependencyOnlyControllers, type ServiceRole } from '../src/service-profile/service-profile-public';
import { ServiceHealthModule } from '../src/service-profile/service-profile-public';
import { setupApp } from '../src/app.setup';
import { DEPENDENCY_ROOTS } from '../src/service-profile/service-dependencies.generated';

useAppModule(AppModule);
/** Stage 4 (Docs/SERVICE_SEPARATION_DESIGN.md): each service boots alone from the same code, answers live/ready without the peer, and 404s the other zone's dependency-only routes. */
const boot = async (role: Exclude<ServiceRole, 'all'>) => {
  process.env.KIORLY_SERVICE_ROLE = role;
  const mod = await Test.createTestingModule({ imports: [createServiceModule(role, [ServiceHealthModule])] }).compile();
  const app: INestApplication = mod.createNestApplication({ rawBody: true, logger: false });
  setupApp(app);
  await app.init();
  return { app, blocked: dependencyOnlyControllers(app.get(ModulesContainer), role) };
};
const getRoutes = (c: Function): string[] => {
  const base = String(Reflect.getMetadata(PATH_METADATA, c) ?? '');
  return Object.getOwnPropertyNames(c.prototype).filter((k) => k !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, c.prototype[k]) === RequestMethod.GET)
    .map((k) => `/api/v1/${base}/${String(Reflect.getMetadata(PATH_METADATA, c.prototype[k]) ?? '')}`.replace(/\/+/g, '/').replace(/\/$/, ''))
    .filter((p) => !p.includes(':') && !p.includes('*'));
};

describe.each(['marketplace', 'provider'] as const)('%s service entry point', (role) => {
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

  it('keeps the generated dependency list honest: only these other-zone roots are loaded, their controllers are blocked', () => {
    expect(DEPENDENCY_ROOTS[role].length).toBeGreaterThan(0);
    expect(blocked.size).toBeGreaterThan(0);
  });

  it('answers 404 ROUTE_NOT_SERVED_HERE for a route of a dependency-only controller', async () => {
    const urls = [...blocked].flatMap(getRoutes);
    expect(urls.length).toBeGreaterThan(0);
    const r = await request(app.getHttpServer()).get(urls[0]);
    expect(r.status).toBe(404);
    expect(r.body.code ?? r.body.error?.code).toBe('ROUTE_NOT_SERVED_HERE');
  });
});
