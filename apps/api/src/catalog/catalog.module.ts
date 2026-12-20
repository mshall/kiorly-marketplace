import { SVC } from '../common/ports/service-handles';
import { OPS_CATALOG } from '../common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogWebhookRoutes } from './catalog-webhook.routes';
import { CatalogZoneReads } from './catalog-zone-reads';

@Global()
@Module({ controllers: [CatalogController], providers: [CatalogZoneReads, { provide: SVC.catalog, useExisting: CatalogService }, { provide: OPS_CATALOG, useExisting: CatalogService }, CatalogService, CatalogWebhookRoutes], exports: [SVC.catalog, OPS_CATALOG, CatalogService] })
export class CatalogModule {}

declare module '../common/ports/service-handles' {
  interface ServiceHandles {
    catalog: CatalogService;
  }
}
