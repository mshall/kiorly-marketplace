import { Global, Module } from '@nestjs/common';
import { PharmacyClient } from './pharmacy.client';
import { PharmacyController } from './pharmacy.controller';
import { PharmacyService } from './pharmacy.service';
import { PharmacyWebhookRoutes } from './pharmacy-webhook.routes';
import { PharmacyZoneReads } from './pharmacy-zone-reads';

@Global()
@Module({ controllers: [PharmacyController], providers: [PharmacyZoneReads, PharmacyClient, PharmacyService, PharmacyWebhookRoutes], exports: [PharmacyService] })
export class PharmacyModule {}
