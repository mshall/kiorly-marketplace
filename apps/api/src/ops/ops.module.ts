import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from '../auth/auth-public';
import { SitePlansModule } from '../site-plans/site-plans-public';
import { ControlCenterEmergencyGuard } from './control-center-emergency.guard';

import { OpsController } from './ops.controller';
import { AuditIntegrityController } from './audit-integrity.controller';
import { AuditIntegrityService } from './audit-integrity.service';
import { InternalDashboardsController } from './internal-dashboards.controller';
import { ControlCenterCustomerSuccessController } from './control-center-customer-success.controller';
import { ControlCenterCustomerSuccessService } from './control-center-customer-success.service';
import { IdpProviderOpsController } from './idp-provider-ops.controller';
import { IdpProviderOpsService } from './idp-provider-ops.service';
import { ControlCenterRenewalRetentionController } from './control-center-renewal-retention.controller';
import { ControlCenterRenewalRetentionService } from './control-center-renewal-retention.service';
import { InternalDashboardsService } from './internal-dashboards.service';
import { ControlCenterP12Service } from './control-center-p12.service';
import { ControlCenterJitService } from './control-center-jit.service';
import { ControlCenterClinicalDenyService } from './control-center-clinical-deny.service';
import { ControlCenterPatientAdminService } from './control-center-patient-admin.service';
import { DashboardLayoutController, PatientDashboardLayoutController } from './dashboard-layout.controller';
import { OpsQueueBoardController } from './ops-queue-board.controller';
import { OpsQueueBoardService } from './ops-queue-board.service';
import { ExecutiveDashboardController } from './executive-dashboard.controller';
import { ExecutiveDashboardService } from './executive-dashboard.service';
import { ControlCenterReportingController } from './control-center-reporting.controller';
import { ControlCenterReportingService } from './control-center-reporting.service';
import { BillingReadController } from './billing-read.controller';
import { BillingReadService } from './billing-read.service';

@Module({
  imports: [AuthModule, SitePlansModule],
  controllers: [
    OpsController,
    AuditIntegrityController,
    InternalDashboardsController,
    ControlCenterCustomerSuccessController,
    IdpProviderOpsController,
    ControlCenterRenewalRetentionController,
    DashboardLayoutController,
    PatientDashboardLayoutController,
    OpsQueueBoardController,
    ExecutiveDashboardController,
    ControlCenterReportingController,
    BillingReadController,
  ],
  providers: [
    AuditIntegrityService,
    InternalDashboardsService,
    ControlCenterCustomerSuccessService,
    IdpProviderOpsService,
    ControlCenterRenewalRetentionService,
    ControlCenterP12Service,
    ControlCenterPatientAdminService,
    ControlCenterJitService,
    ControlCenterClinicalDenyService,
    OpsQueueBoardService,
    ExecutiveDashboardService,
    ControlCenterReportingService,
    BillingReadService,
    { provide: APP_GUARD, useClass: ControlCenterEmergencyGuard },
  ],
  exports: [
    AuditIntegrityService,
    ControlCenterP12Service,
    ControlCenterPatientAdminService,
    ControlCenterJitService,
    ControlCenterClinicalDenyService,
    ControlCenterReportingService,
    BillingReadService,
    ControlCenterRenewalRetentionService,
  ],
})
export class OpsModule {}
