import { SVC } from '../common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { PharmacyClient } from './pharmacy.client';
import { PharmacyController } from './pharmacy.controller';
import { PharmacyService } from './pharmacy.service';
import { PharmacyWebhookRoutes } from './pharmacy-webhook.routes';

@Global()
@Module({ controllers: [PharmacyController], providers: [{ provide: SVC.pharmacy, useExisting: PharmacyService }, PharmacyClient, PharmacyService, PharmacyWebhookRoutes], exports: [SVC.pharmacy, PharmacyService] })
export class PharmacyModule {}

declare module '../common/ports/service-handles' {
  interface ServiceHandles {
    pharmacy: PharmacyService;
  }
}
