import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { StaffRegistrationInterceptor } from './staff-registration.interceptor';
import { LeadConfigService } from './lead-config.service';
import { LeadOnboardingService } from './lead-onboarding.service';
import { LeadNotifier } from './lead-notifier';
import { LeadOnboardingController, LeadRevealPublicController, LeadsAdminController, LeadsPublicController } from './leads.controller';
import { LeadsService } from './leads.service';
import { LeadRevealService } from './lead-reveal.service';
import { LeadRoutingService } from './lead-routing.service';
import { SitePlansModule } from '../site-plans/site-plans-public';
import { PartnerOnboardingModule } from '../partner-onboarding/partner-onboarding-public';
import { LeadsZoneReads } from './leads-zone-reads';

@Module({ imports: [PartnerOnboardingModule, SitePlansModule], controllers: [LeadsPublicController, LeadRevealPublicController, LeadsAdminController, LeadOnboardingController], providers: [LeadsZoneReads, LeadConfigService, LeadNotifier, LeadOnboardingService, LeadRevealService, LeadRoutingService, LeadsService, { provide: APP_INTERCEPTOR, useClass: StaffRegistrationInterceptor }], exports: [LeadsService] })
export class LeadsModule {}
