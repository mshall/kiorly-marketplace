import { PRODUCT_PLANS_READ } from '../common/ports/product-plans.port';
import { Module } from '@nestjs/common';
import { SitePlansAdminController, SitePlansPublicController } from './site-plans.controller';
import { OffersAdminController } from './offers.controller';
import { OffersService } from './offers.service';
import { SitePlansService } from './site-plans.service';
import { SubscriptionCreditService } from './subscription-credit.service';
import { PlanPriceProposalService } from './plan-price-proposals.service';
import { ProductPlansClient } from './product-plans.client';
import { SitePlansZoneReads } from './site-plans-zone-reads';

@Module({
  controllers: [SitePlansPublicController, SitePlansAdminController, OffersAdminController],
  providers: [SitePlansZoneReads, SitePlansService, PlanPriceProposalService, ProductPlansClient, { provide: PRODUCT_PLANS_READ, useExisting: ProductPlansClient }, OffersService, SubscriptionCreditService],
  exports: [ProductPlansClient, PRODUCT_PLANS_READ, SitePlansService, PlanPriceProposalService, OffersService, SubscriptionCreditService],
})
export class SitePlansModule {}
