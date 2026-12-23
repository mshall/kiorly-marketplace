import { Global, Module } from '@nestjs/common';
import { PROVIDER_REGISTRY } from '@kiorly/platform/common/ports/provider-registry.port';
import { OwnerPortRemote, remoteProviderRegistry } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * The marketplace side of the provider registry intent (docs/PROVIDER_INTENTS_CONTRACT.md, intent 2). The registry itself is owned and served by the provider
 * service; here PROVIDER_REGISTRY is only the signed-HTTP client (no database client crosses the wire, commands carry a business idempotency key, an unreachable
 * provider is a typed 503). OwnerPortRemote comes from OwnerClientsModule, which the marketplace service always registers.
 */
@Global()
@Module({
  providers: [{ provide: PROVIDER_REGISTRY, inject: [OwnerPortRemote], useFactory: (remote: OwnerPortRemote) => remoteProviderRegistry(remote) }],
  exports: [PROVIDER_REGISTRY],
})
export class ProviderRegistryClientModule {}
