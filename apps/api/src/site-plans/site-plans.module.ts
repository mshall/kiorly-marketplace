import { modulesAgree, resolveCommercial } from './commercial-selection';
import { SVC } from '../common/ports/service-handles';
import { PRODUCT_PLANS_READ } from '../common/ports/product-plans.port';
import { Global, Module } from '@nestjs/common';
import { SitePlansAdminController, SitePlansPublicController } from './site-plans.controller';
import { OffersAdminController } from './offers.controller';
import { OffersService } from './offers.service';
import { SitePlansService } from './site-plans.service';
import { SubscriptionCreditService } from './subscription-credit.service';
import { PlanPriceProposalService } from './plan-price-proposals.service';
import { ProductPlansClient } from './product-plans.client';

@Global()
@Module({
  controllers: [SitePlansPublicController, SitePlansAdminController, OffersAdminController],
  providers: [{ provide: SVC.commercial, useValue: { modulesAgree, resolveCommercial } }, { provide: SVC.sitePlans, useExisting: SitePlansService }, SitePlansService, PlanPriceProposalService, ProductPlansClient, { provide: PRODUCT_PLANS_READ, useExisting: ProductPlansClient }, OffersService, SubscriptionCreditService],
  exports: [SVC.commercial, SVC.sitePlans, ProductPlansClient, PRODUCT_PLANS_READ, SitePlansService, PlanPriceProposalService, OffersService, SubscriptionCreditService],
})
export class SitePlansModule {}

declare module '../common/ports/service-handles' {
  interface ServiceHandles {
    commercial: { modulesAgree: typeof modulesAgree; resolveCommercial: typeof resolveCommercial };
    sitePlans: SitePlansService;
  }
}
