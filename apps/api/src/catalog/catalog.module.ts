import { OPS_CATALOG } from '../common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogWebhookRoutes } from './catalog-webhook.routes';
import { CatalogZoneReads } from './catalog-zone-reads';

@Global()
@Module({ controllers: [CatalogController], providers: [CatalogZoneReads, { provide: OPS_CATALOG, useExisting: CatalogService }, CatalogService, CatalogWebhookRoutes], exports: [OPS_CATALOG, CatalogService] })
export class CatalogModule {}
