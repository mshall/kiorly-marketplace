import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { PromotionProjectionService } from './promotion-projection.service';
import { PromotionReviewService } from './promotion-review.service';
import { SponsoredDiscountService } from './sponsored-discount.service';

/** GRW-P2-S inbound routes: the Clinic's promotion projection and the sponsored-discount booking line. */
@Injectable()
export class PromotionWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, projection: PromotionProjectionService, reviews: PromotionReviewService, sponsored: SponsoredDiscountService) {
    registry.on('PROVIDER_PROMOTION_UPDATED', async (env) => { // the Clinic's promotion changed; Kiorly keeps the public projection and opens the review when it reaches IN_REVIEW
      const data = env.data ?? {};
      const o = await projection.applyUpdated({ ...data, orgRef: data.orgRef ?? env.tenantId });
      if (o === 'APPLIED' && data.status === 'IN_REVIEW') await reviews.openReviews(String(data.promotionId), Number(data.version)).catch(() => undefined);
      return o;
    });
    registry.on(['SponsoredDiscountReserved', 'SponsoredDiscountDebited', 'SponsoredDiscountReleased', 'SponsoredDiscountReversed'], (env) => sponsored.applyClinicEvent(env.type, env.data ?? {})); // the booking line follows the Clinic's budget ledger
  }
}
