import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { EmpiModule } from '@kiorly/platform/empi/empi-public';
import { SurgicalCareController, SurgicalTravelController } from './surgical-care.controller';
import { SurgicalCareService } from './surgical-care.service';
import { SurgicalCareZoneReads } from './surgical-care-zone-reads';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import { IdentityReadinessOps } from '../common/ports/identity-readiness-ops';

/** PayModule is global: the service subscribes to Kiorly Pay subject events (SURGICAL_CASE) through PayOrchestratorService. */
@Global()
@Module({
  imports: [EmpiModule, RelationshipsModule],
  controllers: [SurgicalCareController, SurgicalTravelController],
  providers: [SurgicalCareZoneReads, PatientProfileOps, IdentityReadinessOps, { provide: SVC.surgicalCare, useExisting: SurgicalCareService }, SurgicalCareService],
  exports: [SVC.surgicalCare, SurgicalCareService],
})
export class SurgicalCareModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    surgicalCare: SurgicalCareService;
  }
}
