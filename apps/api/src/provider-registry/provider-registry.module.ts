import { Global, Module } from '@nestjs/common';
import { PROVIDER_REGISTRY } from '@kiorly/platform/common/ports/provider-registry.port';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { OwnerPortRemote, isPortRemote, remoteProviderRegistry } from '@kiorly/platform/service-ports/service-ports-public';
import { ProviderRegistryService } from './provider-registry.service';
import { ProviderRegistryZoneReads } from './provider-registry-zone-reads';

/**
 * PROVIDER_REGISTRY: the local registry service, unless this process is the MARKETPLACE service and the provider handle port is remote
 * (SEPARATION_PORT_SERVICE_HANDLE_PROVIDER_REMOTE, default OFF): then the signed-HTTP wrapper (provider intent 2, docs/PROVIDER_INTENTS_CONTRACT.md in @kiorly/platform).
 * The provider process always keeps the local service (it is the owner). OwnerPortRemote exists only when a port is remote (OwnerClientsModule is added only then).
 */
export const providerRegistryBinding = (local: ProviderRegistryService, remote?: OwnerPortRemote, env: Record<string, string | undefined> = process.env) =>
  remote && env.KIORLY_SERVICE_ROLE !== 'provider' && isPortRemote('service-handle-provider', env) ? remoteProviderRegistry(remote) : local;

/** Global: the shared identity registry and relationships reach it through the PROVIDER_REGISTRY port without importing this module. */
@Global()
@Module({
  providers: [ProviderRegistryZoneReads, ProviderRegistryService, { provide: SVC.providerRegistry, useExisting: ProviderRegistryService }, // the owner handle served over the signed handle port (SERVICE_HANDLE_EXPOSURE.providerRegistry)
    { provide: PROVIDER_REGISTRY, inject: [ProviderRegistryService, { token: OwnerPortRemote, optional: true }], useFactory: (local: ProviderRegistryService, remote?: OwnerPortRemote) => providerRegistryBinding(local, remote) }],
  exports: [ProviderRegistryService, PROVIDER_REGISTRY, SVC.providerRegistry],
})
export class ProviderRegistryModule {}
