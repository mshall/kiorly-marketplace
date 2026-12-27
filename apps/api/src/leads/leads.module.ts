import { Module } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { StaffRegistrationInterceptor } from './staff-registration.interceptor';
import { LeadConfigService } from './lead-config.service';
import { LeadOnboardingService } from './lead-onboarding.service';
import { DirectSendService } from '../common/ports/direct-send.service';
import { SecureSendService } from '../common/ports/secure-send.service';
import { LeadNotifier } from './lead-notifier';
import { LeadOnboardingController, LeadRevealPublicController, LeadsAdminController, LeadsPublicController } from './leads.controller';
import { LeadsService } from './leads.service';
import { LeadRevealService } from './lead-reveal.service';
import { LeadRoutingService } from './lead-routing.service';
import { LeadsZoneReads } from './leads-zone-reads';

@Module({ controllers: [LeadsPublicController, LeadRevealPublicController, LeadsAdminController, LeadOnboardingController], providers: [LeadsZoneReads, LeadConfigService, DirectSendService, SecureSendService, LeadNotifier, LeadOnboardingService, LeadRevealService, LeadRoutingService, LeadsService, { provide: APP_INTERCEPTOR, useClass: StaffRegistrationInterceptor },
  // The provider service serves console routes too; its throttled interceptor registers the ops user here (soft handle: unreachable = the user's request is never failed). Must resolve `true`: a void answer is null on the wire and the provider would not mark the user as reported.
  { provide: SVC.opsStaff, useFactory: (leads: LeadsService) => ({ register: async (u: unknown) => { await leads.registerStaff(u as AuthUser); return true; } }), inject: [LeadsService] }], exports: [LeadsService, SVC.opsStaff] })
export class LeadsModule {}
