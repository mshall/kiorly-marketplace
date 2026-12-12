import { Module } from '@nestjs/common';
import { EngagementModule } from '../engagement/engagement-public';
import { PatientModule } from '../patient/patient-public';
import { ContinuityOpsController, ContinuityPatientController } from './continuity.controller';
import { ContinuityService } from './continuity.service';
import { HandoffService } from './handoff.service';
import { RecallService } from './recall.service';

/** Depth Master section 06 items 4 to 8: one patient timeline, scoped delegation, sharing with access history, referral handoff exceptions and recall (flag kiorly.continuity, launch-locked). */
@Module({ imports: [PatientModule, EngagementModule], controllers: [ContinuityPatientController, ContinuityOpsController], providers: [ContinuityService, HandoffService, RecallService] })
export class ContinuityModule {}
