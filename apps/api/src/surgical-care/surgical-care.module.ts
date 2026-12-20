import { SVC } from '../common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { RelationshipsModule } from '../relationships/relationships-public';
import { EmpiModule } from '../empi/empi-public';
import { SurgicalCareController, SurgicalTravelController } from './surgical-care.controller';
import { SurgicalCareService } from './surgical-care.service';
import { SurgicalCareZoneReads } from './surgical-care-zone-reads';

/** PayModule is global: the service subscribes to Kiorly Pay subject events (SURGICAL_CASE) through PayOrchestratorService. */
@Global()
@Module({
  imports: [EmpiModule, RelationshipsModule],
  controllers: [SurgicalCareController, SurgicalTravelController],
  providers: [SurgicalCareZoneReads, { provide: SVC.surgicalCare, useExisting: SurgicalCareService }, SurgicalCareService],
  exports: [SVC.surgicalCare, SurgicalCareService],
})
export class SurgicalCareModule {}

declare module '../common/ports/service-handles' {
  interface ServiceHandles {
    surgicalCare: SurgicalCareService;
  }
}
