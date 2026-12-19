import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog-public';
import { ServicePortsModule } from '../service-ports/service-ports-public';
import { ProviderPortHandlers } from './provider-port-handlers';

/** Not in AppModule: added by the provider service entry point only. */
@Module({ imports: [ServicePortsModule, CatalogModule], providers: [ProviderPortHandlers] })
export class ProviderPortsModule {}
