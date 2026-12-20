import { Module } from '@nestjs/common';
import { PatientModule } from '@kiorly/platform/patient/patient-public';
import { CareHubPatientController, ResolutionOpsController } from './care-hub.controller';
import { CareHubService } from './care-hub.service';
import { CareLoopService } from './care-loop.service';
import { ResolutionService } from './resolution.service';

/** V4.2 patient experience: Customer Resolution Center, care loops, healthcare calendar, medicine reminders, expenses and the rules navigator. */
@Module({ imports: [PatientModule], controllers: [CareHubPatientController, ResolutionOpsController], providers: [ResolutionService, CareLoopService, CareHubService] })
export class CareHubModule {}
