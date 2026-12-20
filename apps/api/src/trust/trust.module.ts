import { SVC } from '../common/ports/service-handles';
import { OPS_TRUST } from '../common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { TrustController } from './trust.controller';
import { TrustService } from './trust.service';
import { TrustWebhookRoutes } from './trust-webhook.routes';

@Global()
@Module({ controllers: [TrustController], providers: [{ provide: SVC.trust, useExisting: TrustService }, { provide: OPS_TRUST, useExisting: TrustService }, TrustService, TrustWebhookRoutes], exports: [SVC.trust, OPS_TRUST, TrustService] })
export class TrustModule {}

declare module '../common/ports/service-handles' {
  interface ServiceHandles {
    trust: TrustService;
  }
}
