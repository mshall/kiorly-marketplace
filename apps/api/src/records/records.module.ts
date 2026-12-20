import { RECORDS_RELAY } from '../common/ports/records-relay.port';
import { Global, Module } from '@nestjs/common';
import { RecordsService } from './records.service';
import { RxVerifyLimiter } from './rx-verify-limiter';
import { STORAGE, storageAdapter } from './storage';
import { ProvidersModule } from '../providers/providers-public';
import { VaultController } from './vault.controller';
import { RecordsWebhookRoutes } from './records-webhook.routes';
import { RecordsZoneReads } from './records-zone-reads';

@Global()
@Module({ imports: [ProvidersModule], controllers: [VaultController], providers: [RecordsZoneReads, RecordsService, { provide: RECORDS_RELAY, useExisting: RecordsService }, RxVerifyLimiter, { provide: STORAGE, useFactory: storageAdapter }, RecordsWebhookRoutes], exports: [RecordsService, RECORDS_RELAY] })
export class RecordsModule {}
