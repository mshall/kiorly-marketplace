import { Global, Module } from '@nestjs/common';
import { PROVIDER_REGISTRY } from '../common/ports/provider-registry.port';
import { ProviderRegistryService } from './provider-registry.service';

/** Global: the shared identity registry and relationships reach it through the PROVIDER_REGISTRY port without importing this module. */
@Global()
@Module({ providers: [ProviderRegistryService, { provide: PROVIDER_REGISTRY, useExisting: ProviderRegistryService }], exports: [ProviderRegistryService, PROVIDER_REGISTRY] })
export class ProviderRegistryModule {}
