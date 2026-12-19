import { OPS_TRUST } from '../common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { TrustController } from './trust.controller';
import { TrustService } from './trust.service';
import { TrustWebhookRoutes } from './trust-webhook.routes';

@Global()
@Module({ controllers: [TrustController], providers: [{ provide: OPS_TRUST, useExisting: TrustService }, TrustService, TrustWebhookRoutes], exports: [OPS_TRUST, TrustService] })
export class TrustModule {}
