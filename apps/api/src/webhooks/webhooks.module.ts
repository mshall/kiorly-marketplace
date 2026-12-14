import { Module } from '@nestjs/common';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';
import { PublicSiteModule } from '../public-site/public-site-public';
import { WidgetModule } from '../widget/widget-public';
import { PartnerOnboardingModule } from '../partner-onboarding/partner-onboarding-public';
import { CommsModule } from '../comms/comms-public';
import { ContinuityModule } from '../continuity/continuity-public';

@Module({ imports: [PublicSiteModule, WidgetModule, PartnerOnboardingModule, CommsModule, ContinuityModule], controllers: [WebhooksController], providers: [WebhooksService] })
export class WebhooksModule {}
