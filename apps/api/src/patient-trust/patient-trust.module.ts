import { Module } from '@nestjs/common';
import { PatientTrustController } from './patient-trust.controller';
import { PatientNoticeService } from './patient-notice.service';
import { TrustCenterService } from './trust-center.service';

/** V7-I: Patient Trust Center (section 13) and patient service notices on the Messaging Hub (section 14). Reuses EngagementService (the one sender path); sends nothing by itself. */
@Module({ controllers: [PatientTrustController], providers: [TrustCenterService, PatientNoticeService], exports: [PatientNoticeService, TrustCenterService] })
export class PatientTrustModule {}
