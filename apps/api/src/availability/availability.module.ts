import { AVAILABILITY_DECISIONS } from '../common/ports/availability.port';
import { Global, Module } from '@nestjs/common';
import { AvailabilityAdminController, AvailabilityPublicController, InterestPreferencesController } from './availability.controller';
import { InterestPreferencesService } from './interest-preferences.service';
import { AvailabilityService } from './availability.service';

@Global()
@Module({ controllers: [AvailabilityPublicController, AvailabilityAdminController, InterestPreferencesController], providers: [AvailabilityService, InterestPreferencesService, { provide: AVAILABILITY_DECISIONS, useExisting: AvailabilityService }], exports: [AvailabilityService, AVAILABILITY_DECISIONS] })
export class AvailabilityModule {}
