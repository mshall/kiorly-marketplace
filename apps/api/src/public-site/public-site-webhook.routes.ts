import { Injectable, Logger } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { PublicSiteCache } from './cache-tags';

@Injectable()
export class PublicSiteWebhookRoutes {
  private readonly log = new Logger('webhooks');
  constructor(registry: WebhookRouteRegistry, publicSite: PublicSiteCache) {
    registry.observe(['PROVIDER_PROFILE_UPDATED', 'LISTING_STATUS_CHANGED'], 'after', async (env) => { // GRW-P1-E: pages and sitemaps within 15 min
      const d = env.data ?? {};
      await publicSite.onListingChanged([d.listingId, d.clinicianId, d.clinicId, env.aggregateId]).catch((e) => this.log.warn(`public site purge failed: ${(e as Error).message}`));
    }, 0);
  }
}
