import { Global, Module } from '@nestjs/common';
import { RxChoiceController } from './rx-choice.controller';
import { RxChoiceService } from './rx-choice.service';
import { RxRelayRetentionService } from './rx-retention.service';
import { RxRelayController } from './rx-relay.controller';
import { RxConsentController } from './rx-consent.controller';
import { RxRelayMetricsService } from './rx-metrics.service';
import { RxRelayService } from './rx-relay.service';
import { RxClarificationService } from './rx-clarification.service';
import { RxRelayWebhookRoutes } from './rx-relay-webhook.routes';
import { RxRelayZoneReads } from './rx-relay-zone-reads';

@Global()
@Module({ controllers: [RxRelayController, RxChoiceController, RxConsentController], providers: [RxRelayZoneReads, RxRelayService, RxChoiceService, RxRelayRetentionService, RxRelayMetricsService, RxClarificationService, RxRelayWebhookRoutes], exports: [RxRelayService, RxClarificationService] })
export class RxRelayModule {}
