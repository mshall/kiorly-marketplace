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
import { createMarketplaceAppModule } from './marketplace-flags-root';
import { createServiceModule, ServiceHealthModule, useAppModule, type RootExclusion } from '@kiorly/platform/service-profile/service-profile-public';
import { payOwnerPort } from '@kiorly/platform/pay-owner-port';
import { ServicePortsModule, OwnerClientsModule, assertPortTransportConfig, PORT_DEFS, type PortName } from '@kiorly/platform/service-ports/service-ports-public';
import { ProviderRegistryClientModule } from './provider-registry-client/provider-registry-client-public';
import { MarketplaceSearchModule } from './marketplace-search/marketplace-search-public';
import { HelpSourcesModule } from './help/help-sources.module';
import { declaredView, excludeFromRole, type ExclusionSlot } from './service-exclusions/service-exclusions-public';

/**
 * Entry point of one service of the separated deployment (stage 4). Same start-up sequence as main.ts (kept in step by service-bootstrap.unit.spec.ts),
 * different root module: only the zone's modules and the SHARED platform load, and the other zone's dependency-only controllers answer 404.
 * `main.ts` stays the monolith and is not touched.
 */
/** Ports whose callee is the provider zone: PORT_DEFS (callee) plus the owner ports served by the provider (zone-read, handle and token ports). */
const providerPorts = (): PortName[] => (Object.keys(PORT_DEFS) as PortName[]).filter((p) => PORT_DEFS[p].callee === 'PROVIDER');

/**
 * The provider zone is not in this deployable (it lives in kiorly-provider-services), so every provider-owned port is remote by construction: the flags default
 * ON here and an explicit `false` is refused. Shared-zone ports keep their own configuration. Returns the environment the client bindings read.
 */
export function providerRemoteEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out = { ...env };
  for (const p of providerPorts()) {
    const key = `SEPARATION_PORT_${p.toUpperCase().replace(/-/g, '_')}_REMOTE`;
    if ((out[key] ?? '').trim().toLowerCase() === 'false') throw new Error(`${key}=false: the provider zone is not in this service, the port cannot be in process`);
    out[key] = 'true';
  }
  return out;
}

/** Fail closed: a missing provider peer URL or pair secret stops the start (assertPortTransportConfig names the missing settings, never their values). */
export function assertProviderPeerConfigured(env: Record<string, string | undefined> = process.env): void {
  const remote = assertPortTransportConfig(providerRemoteEnv(env));
  if (!providerPorts().every((p) => remote.includes(p))) throw new Error('the marketplace service has no provider zone in process: a provider port is not remote');
}

/** Modules the marketplace service adds to the AppModule roots: health first (its route guard must run before auth), the signed ports, marketplace search, the provider client bindings, and the HELP_ARTICLE translation-source registration (HelpSourcesModule, independent of the HelpModule slot). */
export const serviceExtras = (_role: 'marketplace', env: Record<string, string | undefined> = process.env): unknown[] => {
  assertProviderPeerConfigured(env);
  return [ServiceHealthModule, ServicePortsModule, MarketplaceSearchModule, OwnerClientsModule.register(providerRemoteEnv(env)), ProviderRegistryClientModule, payOwnerPort.PayOwnerPortModule.register({}), HelpSourcesModule];
};

/** Root exclusions of the marketplace service: one slot file per P12 relation under ./service-exclusions (all empty in H0, so the composition is unchanged). */
export const serviceRootExclusions = (role: 'marketplace', env: Record<string, string | undefined> = process.env, slots?: readonly { readonly name: string; readonly slot: ExclusionSlot }[]): RootExclusion[] => excludeFromRole(role, env, slots);

/**
 * THE composition of the marketplace service, used by bootstrapService (served module, slot flags as configured) and by openapi-export.ts (`declared: true`: every slot applies, flags forced ON, so the
 * document equals what TEST serves and never depends on the exporting shell). The only place createServiceModule is called.
 */
export function composeServiceModule(role: 'marketplace', env: Record<string, string | undefined> = process.env, opts: { declared?: boolean; deps?: readonly string[]; slots?: readonly { readonly name: string; readonly slot: ExclusionSlot }[] } = {}) {
  return createServiceModule(role, serviceExtras(role, env), opts.deps, serviceRootExclusions(role, opts.declared ? declaredView(env) : env, opts.slots));
}

export async function bootstrapService(role: 'marketplace') {
  process.env.KIORLY_SERVICE_ROLE = role;
  Object.assign(process.env, providerRemoteEnv()); // the provider zone is remote by construction (see providerRemoteEnv)
  useAppModule(createMarketplaceAppModule(AppModule)); // W0: flags from the signed snapshot, ControlPlaneModule only on the owner process (see marketplace-flags-root.ts)
  installProcessSafetyNet();
  installJobScheduler();
  await bootChannelConfig();
  logProviderStartup();
  assertHostConfig();
  assertProviderPeerConfigured(); // fail closed: http transport without a peer URL or signing secret stops the start
  assertRxSecret();
  assertProductionSecrets();
  const lead = verifyLeadSigningStartup();
  console.log(`lead signing: ${lead.status}`);
  const app = await NestFactory.create(composeServiceModule(role), { rawBody: true });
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

export function runService(role: 'marketplace') {
  bootstrapService(role).catch((e) => { console.error(`FATAL: the ${role} service failed to start: ${(e as Error)?.message ?? e}`); process.exit(1); });
}
