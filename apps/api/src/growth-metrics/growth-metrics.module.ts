import { Module } from '@nestjs/common';
import { GrowthMeasurementService } from './growth-metrics.service';

/** V7-J measurement (V7 section 15). Service only: no public route. A Control Center read-only view needs an admin route (generated inventories); it is a follow-up, not part of this lane. */
@Module({ providers: [GrowthMeasurementService], exports: [GrowthMeasurementService] })
export class GrowthMetricsModule {}
