import { Global, Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogWebhookRoutes } from './catalog-webhook.routes';

@Global()
@Module({ controllers: [CatalogController], providers: [CatalogService, CatalogWebhookRoutes], exports: [CatalogService] })
export class CatalogModule {}
