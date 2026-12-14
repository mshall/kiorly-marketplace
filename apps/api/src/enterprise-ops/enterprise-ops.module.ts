import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth-public';
import { ControlPlaneModule } from '../control-plane/control-plane-public';
import { OrganizationRegistryModule } from '../organization-registry/organization-registry-public';
import { PartnerOnboardingModule } from '../partner-onboarding/partner-onboarding-public';
import { ReliabilityModule } from '../reliability/reliability-public';
import { OpsModule } from '../ops/ops-public';
import { EnterpriseOpsController } from './enterprise-ops.controller';
import { EnterpriseAppliersService } from './enterprise-appliers.service';
import { GovernedActionService } from './governed-action.service';
import { EnterpriseOpsService } from './enterprise-ops.service';

@Module({
  imports: [AuthModule, OpsModule, OrganizationRegistryModule, PartnerOnboardingModule, ReliabilityModule, ControlPlaneModule],
  controllers: [EnterpriseOpsController],
  providers: [GovernedActionService, EnterpriseAppliersService, EnterpriseOpsService],
  exports: [GovernedActionService, EnterpriseOpsService],
})
export class EnterpriseOpsModule {}