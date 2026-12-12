import { Module } from '@nestjs/common';
import { OpsController } from './ops.controller';
import { AuditIntegrityController } from './audit-integrity.controller';
import { AuditIntegrityService } from './audit-integrity.service';
import { InternalDashboardsController } from './internal-dashboards.controller';
import { InternalDashboardsService } from './internal-dashboards.service';
import { ControlCenterP12Service } from './control-center-p12.service';
import { DashboardLayoutController, PatientDashboardLayoutController } from './dashboard-layout.controller';

@Module({
  controllers: [OpsController, AuditIntegrityController, InternalDashboardsController, DashboardLayoutController, PatientDashboardLayoutController],
  providers: [AuditIntegrityService, InternalDashboardsService, ControlCenterP12Service],
  exports: [AuditIntegrityService, ControlCenterP12Service],
})
export class OpsModule {}
