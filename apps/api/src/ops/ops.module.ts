import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth-public';
import { OpsController } from './ops.controller';
import { AuditIntegrityController } from './audit-integrity.controller';
import { AuditIntegrityService } from './audit-integrity.service';
import { InternalDashboardsController } from './internal-dashboards.controller';
import { InternalDashboardsService } from './internal-dashboards.service';
import { ControlCenterP12Service } from './control-center-p12.service';
import { ControlCenterJitService } from './control-center-jit.service';
import { ControlCenterClinicalDenyService } from './control-center-clinical-deny.service';
import { DashboardLayoutController, PatientDashboardLayoutController } from './dashboard-layout.controller';
import { OpsQueueBoardController } from './ops-queue-board.controller';
import { OpsQueueBoardService } from './ops-queue-board.service';

@Module({
  imports: [AuthModule],
  controllers: [OpsController, AuditIntegrityController, InternalDashboardsController, DashboardLayoutController, PatientDashboardLayoutController, OpsQueueBoardController],
  providers: [AuditIntegrityService, InternalDashboardsService, ControlCenterP12Service, ControlCenterJitService, ControlCenterClinicalDenyService, OpsQueueBoardService],
  exports: [AuditIntegrityService, ControlCenterP12Service, ControlCenterJitService, ControlCenterClinicalDenyService],
})
export class OpsModule {}
