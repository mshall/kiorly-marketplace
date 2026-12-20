import { Module } from '@nestjs/common';
import { ServicePortsModule } from '@kiorly/platform/service-ports/service-ports-public';
import { MarketplaceSearchController } from './marketplace-search.controller';
import { MarketplaceSearchService } from './marketplace-search.service';

/** Not in AppModule: added by the marketplace service entry point only. */
@Module({ imports: [ServicePortsModule], controllers: [MarketplaceSearchController], providers: [MarketplaceSearchService] })
export class MarketplaceSearchModule {}
