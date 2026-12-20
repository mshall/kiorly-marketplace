import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { buildOpenApi, setupApp } from './app.setup';
import { cfg } from '@kiorly/platform/common/config';
import { assertHostConfig } from '@kiorly/platform/common/hosts';
import { installProcessSafetyNet } from '@kiorly/platform/common/outbound-http';
import { installJobScheduler } from '@kiorly/platform/common/job-scheduler';
import { bootChannelConfig } from '@kiorly/platform/channel-config/channel-config-public';
import { logProviderStartup } from '@kiorly/platform/common/providers/startup';
import { verifyLeadSigningStartup } from './partner-leads/partner-leads-public';
import { applyHttpHardening, assertProductionSecrets, assertRxSecret, corsOptions, swaggerEnabled } from '@kiorly/platform/common/security';
import { AppModule } from './app.module';
import { createServiceModule, ServiceHealthModule, useAppModule, type ServiceRole } from '@kiorly/platform/service-profile/service-profile-public';
import { ServicePortsModule, OwnerClientsModule, assertPortTransportConfig } from '@kiorly/platform/service-ports/service-ports-public';
import { ProviderPortsModule } from './provider-ports/provider-ports-public';
import { MarketplaceSearchModule } from './marketplace-search/marketplace-search-public';

/**
 * Entry point of one service of the separated deployment (stage 4). Same start-up sequence as main.ts (kept in step by service-bootstrap.unit.spec.ts),
 * different root module: only the zone's modules and the SHARED platform load, and the other zone's dependency-only controllers answer 404.
 * `main.ts` stays the monolith and is not touched.
 */
/** Modules a service adds to the AppModule roots: health first (its route guard must run before auth), then the signed ports and, for the provider, its port handlers. */
export const serviceExtras = (role: Exclude<ServiceRole, 'all'>, env: Record<string, string | undefined> = process.env): unknown[] => [
  ServiceHealthModule, ServicePortsModule, ...(role === 'provider' ? [ProviderPortsModule] : [MarketplaceSearchModule]),
  ...(assertPortTransportConfig(env).length ? [OwnerClientsModule.register(env)] : []), // stage 4 client bindings: only when a port is remote (default OFF), and only with a complete peer and secret configuration
];

export async function bootstrapService(role: Exclude<ServiceRole, 'all'>) {
  process.env.KIORLY_SERVICE_ROLE = role;
  useAppModule(AppModule);
  installProcessSafetyNet();
  installJobScheduler();
  await bootChannelConfig();
  logProviderStartup();
  assertHostConfig();
  assertPortTransportConfig(); // fail closed: http transport without a peer URL or signing secret stops the start
  assertRxSecret();
  assertProductionSecrets();
  const lead = verifyLeadSigningStartup();
  console.log(`lead signing: ${lead.status}`);
  const app = await NestFactory.create(createServiceModule(role, serviceExtras(role)), { rawBody: true });
  setupApp(app);
  console.log(`service role ${role}: other-zone controllers that are only dependencies answer 404 ROUTE_NOT_SERVED_HERE`);
  applyHttpHardening(app);
  app.enableCors(corsOptions());
  if (swaggerEnabled()) SwaggerModule.setup('api/docs', app, buildOpenApi(app));
  await app.listen(cfg().port);
  (app.getHttpServer() as import('http').Server).on('clientError', (err, socket) => {
    if (socket.writable && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else socket.destroy();
  });
  console.log(`Kiorly ${role} service listening on :${cfg().port}/api/v1`);
  return app;
}

export function runService(role: Exclude<ServiceRole, 'all'>) {
  bootstrapService(role).catch((e) => { console.error(`FATAL: the ${role} service failed to start: ${(e as Error)?.message ?? e}`); process.exit(1); });
}
