import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { AVAILABILITY_DECISIONS } from '@kiorly/platform/common/ports/availability.port';
import { Global, Module } from '@nestjs/common';
import { AvailabilityAdminController, AvailabilityPublicController, InterestPreferencesController } from './availability.controller';
import { InterestPreferencesService } from './interest-preferences.service';
import { AvailabilityService } from './availability.service';

@Global()
@Module({ controllers: [AvailabilityPublicController, AvailabilityAdminController, InterestPreferencesController], providers: [{ provide: SVC.availability, useExisting: AvailabilityService }, AvailabilityService, InterestPreferencesService, { provide: AVAILABILITY_DECISIONS, useExisting: AvailabilityService }], exports: [SVC.availability, AvailabilityService, AVAILABILITY_DECISIONS] })
export class AvailabilityModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    availability: AvailabilityService;
  }
}
