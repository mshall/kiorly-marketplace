import { Global, Module } from '@nestjs/common';
import { RecordsService } from './records.service';
import { RxVerifyLimiter } from './rx-verify-limiter';
import { STORAGE, storageAdapter } from './storage';
import { ProvidersModule } from '../providers/providers-public';
import { VaultController } from './vault.controller';
import { RecordsWebhookRoutes } from './records-webhook.routes';

@Global()
@Module({ imports: [ProvidersModule], controllers: [VaultController], providers: [RecordsService, RxVerifyLimiter, { provide: STORAGE, useFactory: storageAdapter }, RecordsWebhookRoutes], exports: [RecordsService] })
export class RecordsModule {}
