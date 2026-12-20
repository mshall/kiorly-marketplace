import { Module } from '@nestjs/common';
import { RelationshipsModule } from '../relationships/relationships-public';
import { EmpiModule } from '../empi/empi-public';
import { SurgicalCareController, SurgicalTravelController } from './surgical-care.controller';
import { SurgicalCareService } from './surgical-care.service';
import { SurgicalCareZoneReads } from './surgical-care-zone-reads';

/** PayModule is global: the service subscribes to Kiorly Pay subject events (SURGICAL_CASE) through PayOrchestratorService. */
@Module({
  imports: [EmpiModule, RelationshipsModule],
  controllers: [SurgicalCareController, SurgicalTravelController],
  providers: [SurgicalCareZoneReads, SurgicalCareService],
  exports: [SurgicalCareService],
})
export class SurgicalCareModule {}
