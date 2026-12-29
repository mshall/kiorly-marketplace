import { Module } from '@nestjs/common';
import { EngagementModule } from '@kiorly/platform/engagement/engagement-public';
import { PassportModule } from '@kiorly/platform/passport/passport-public';
import { PatientModule } from '@kiorly/platform/patient/patient-public';
import { ContinuityOpsController, ContinuityPartnerController, ContinuityPatientController } from './continuity.controller';
import { ContinuityService } from './continuity.service';
import { HandoffService } from './handoff.service';
import { RecallService } from './recall.service';
import { ContinuityWebhookRoutes } from './continuity-webhook.routes';
import { GuardianReads } from '../common/ports/guardian-reads';
import { CareGrantWrites } from '../common/ports/care-grant-writes';

/** Depth Master section 06 items 4 to 8: one patient timeline, scoped delegation, sharing with access history, referral handoff exceptions and recall (flag kiorly.continuity, launch-locked). */
@Module({ imports: [PatientModule, EngagementModule, PassportModule], controllers: [ContinuityPatientController, ContinuityOpsController, ContinuityPartnerController], providers: [GuardianReads, CareGrantWrites, ContinuityService, HandoffService, RecallService, ContinuityWebhookRoutes], exports: [HandoffService, RecallService] })
export class ContinuityModule {}
