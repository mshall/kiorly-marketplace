import { Module } from '@nestjs/common';
import { MarketModule } from '@kiorly/platform/market/market-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportGeoService } from './geo.service';
import { PassportV2G6AdminController, PassportV2G6PublicController } from './passport-v2-g6.controller';
import { PassportSearchService } from './search.service';

/** PASSPORT V2 g6: section 19 versioned geography and section 20 search readiness. Additive Pv2G6* tables; env switches, no registry flag. */
@Module({
  imports: [PrismaModule, MarketModule],
  controllers: [PassportV2G6PublicController, PassportV2G6AdminController],
  providers: [PassportGeoService, PassportSearchService],
  exports: [PassportGeoService, PassportSearchService],
})
export class PassportV2G6Module {}
