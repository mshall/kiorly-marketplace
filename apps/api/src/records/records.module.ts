import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { RECORDS_RELAY } from '@kiorly/platform/common/ports/records-relay.port';
import { Global, Module } from '@nestjs/common';
import { RecordsService } from './records.service';
import { RxVerifyLimiter } from './rx-verify-limiter';
import { STORAGE, storageAdapter } from './storage';
import { ProvidersModule } from '@kiorly/platform/providers/providers-public';
import { VaultController } from './vault.controller';
import { RecordsWebhookRoutes } from './records-webhook.routes';
import { RecordsZoneReads } from './records-zone-reads';

@Global()
@Module({ imports: [ProvidersModule], controllers: [VaultController], providers: [RecordsZoneReads, RecordsService, { provide: RECORDS_RELAY, useExisting: RecordsService }, { provide: SVC.records, useExisting: RecordsService }, RxVerifyLimiter, { provide: STORAGE, useFactory: storageAdapter }, RecordsWebhookRoutes], exports: [RecordsService, RECORDS_RELAY, SVC.records] })
export class RecordsModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    records: RecordsService;
  }
}
