import { Inject, Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { SEO_TRIGGER, type SeoTriggerPort } from './seo-automation-public';

@Injectable()
export class SeoWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, @Inject(SEO_TRIGGER) seoTrigger: SeoTriggerPort) {
    // GRW-P3-F: re-run the quality gate (coalesced, non-throwing, no-op while growth.seo_automation is OFF); runs after the public-site purge (order 10)
    registry.observe(['PROVIDER_PROFILE_UPDATED', 'LISTING_STATUS_CHANGED'], 'after', (env) => { seoTrigger.request(env.type === 'PROVIDER_PROFILE_UPDATED' ? 'profile-updated' : 'listing-status'); }, 10);
  }
}
