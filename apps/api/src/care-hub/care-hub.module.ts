import { Module } from '@nestjs/common';
import { PatientModule } from '@kiorly/platform/patient/patient-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import { CareHubPatientController, ResolutionOpsController } from './care-hub.controller';
import { CareHubService } from './care-hub.service';
import { CareLoopService } from './care-loop.service';
import { CareVisitReader } from './care-visits';
import { ResolutionService } from './resolution.service';

/** V4.2 patient experience: Customer Resolution Center, care loops, healthcare calendar, medicine reminders, expenses and the rules navigator. */
@Module({ imports: [PatientModule], controllers: [CareHubPatientController, ResolutionOpsController], providers: [GuardianReads, ResolutionService, CareLoopService, CareVisitReader, CareHubService] })
export class CareHubModule {}
