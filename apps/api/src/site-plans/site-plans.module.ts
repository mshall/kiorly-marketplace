import { Module } from '@nestjs/common';
import { SitePlansAdminController, SitePlansPublicController } from './site-plans.controller';
import { OffersAdminController } from './offers.controller';
import { OffersService } from './offers.service';
import { SitePlansService } from './site-plans.service';
import { PlanPriceProposalService } from './plan-price-proposals.service';
import { ProductPlansClient } from './product-plans.client';

@Module({
  controllers: [SitePlansPublicController, SitePlansAdminController, OffersAdminController],
  providers: [SitePlansService, PlanPriceProposalService, ProductPlansClient, OffersService],
  exports: [ProductPlansClient, SitePlansService, PlanPriceProposalService, OffersService],
})
export class SitePlansModule {}
