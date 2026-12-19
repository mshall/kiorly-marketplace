import { Module } from '@nestjs/common';
import { PartnerConnectionPublicController, PartnerEnrolmentController, PartnerOnboardingController, VerificationUpdateController } from './partner-onboarding.controller';
import { VerificationUpdateService } from './verification-update.consumer';
import { PartnerEnrolmentService } from './partner-enrolment.service';
import { PartnerOnboardingService } from './partner-onboarding.service';
import { ProvidersModule } from '../providers/providers-public';
import { ProviderApplicationsModule } from '../provider-applications/provider-applications-public';
import { PartnerOnboardingWebhookRoutes } from './partner-onboarding-webhook.routes';

@Module({ imports: [ProvidersModule, ProviderApplicationsModule], controllers: [PartnerConnectionPublicController, PartnerEnrolmentController, PartnerOnboardingController, VerificationUpdateController], providers: [PartnerOnboardingService, PartnerEnrolmentService, VerificationUpdateService, PartnerOnboardingWebhookRoutes], exports: [PartnerOnboardingService, PartnerEnrolmentService, VerificationUpdateService] })
export class PartnerOnboardingModule {}
