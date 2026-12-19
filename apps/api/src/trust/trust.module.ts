import { Global, Module } from '@nestjs/common';
import { TrustController } from './trust.controller';
import { TrustService } from './trust.service';
import { TrustWebhookRoutes } from './trust-webhook.routes';

@Global()
@Module({ controllers: [TrustController], providers: [TrustService, TrustWebhookRoutes], exports: [TrustService] })
export class TrustModule {}
