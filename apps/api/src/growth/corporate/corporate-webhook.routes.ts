import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { B2bReferralService } from './b2b-referral.service';

@Injectable()
export class CorporateWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, corporateLeads: B2bReferralService) {
    // GRW-P4-C: a provider referred a company; stored as an enterprise lead (company data only, no reward, works with growth.corporate OFF)
    registry.on('CorporateLeadReferred', (env) => corporateLeads.ingestFromClinic({ ...(env.data ?? {}), orgRef: env.data?.orgRef ?? env.tenantId }));
  }
}
