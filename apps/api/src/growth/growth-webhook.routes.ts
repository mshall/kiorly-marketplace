import { Inject, Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { LINK_REGISTRY, type LinkRegistryPort } from './growth-ports-public';

/** Growth's inbound webhook routes: the referral-link registry. */
@Injectable()
export class GrowthWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, @Inject(LINK_REGISTRY) linkRegistry: LinkRegistryPort) {
    registry.on('ReferralLinkCreated', async (env) => { // link registry (contracts 1.11.0): code -> organisation mapping from the Clinic, known before the first signed token
      const data = env.data ?? {};
      return (await linkRegistry.registerFromEvent({ ...data, orgRef: data.orgRef ?? data.tenantId ?? env.tenantId })) === 'IGNORED' ? 'IGNORED' : 'APPLIED';
    });
    registry.on('ReferralLinkRevoked', async (env) => { // link registry: a revoked code stops deciding PROVIDER_LED for new bookings (removal only; written decisions are append-only)
      const data = env.data ?? {};
      return (await linkRegistry.revokeFromEvent({ ...data, orgRef: data.orgRef ?? data.tenantId ?? env.tenantId })) === 'IGNORED' ? 'IGNORED' : 'APPLIED';
    });
  }
}
