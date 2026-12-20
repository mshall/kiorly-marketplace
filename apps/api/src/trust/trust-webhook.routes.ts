import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { TrustService } from './trust.service';

@Injectable()
export class TrustWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, trust: TrustService) {
    registry.on('REVIEW_INVITATION_ELIGIBLE', (env) => trust.onInvitationEligible(env.data ?? {}));
    registry.on('REVIEW_REPLY_POSTED', (env) => trust.onReply(env.data ?? {}));
  }
}
