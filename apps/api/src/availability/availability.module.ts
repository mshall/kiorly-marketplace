import { Global, Module } from '@nestjs/common';
import { AvailabilityAdminController, AvailabilityPublicController, InterestPreferencesController } from './availability.controller';
import { InterestPreferencesService } from './interest-preferences.service';
import { AvailabilityService } from './availability.service';

@Global()
@Module({ controllers: [AvailabilityPublicController, AvailabilityAdminController, InterestPreferencesController], providers: [AvailabilityService, InterestPreferencesService], exports: [AvailabilityService] })
export class AvailabilityModule {}
