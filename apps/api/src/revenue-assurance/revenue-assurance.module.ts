import { Module } from '@nestjs/common';
import { PayModule } from '@kiorly/platform/pay/pay-public';
import { OrganizationRegistryModule } from '@kiorly/platform/organization-registry/organization-registry-public';
import { RaAgencyService } from './ra-agency.service';
import { RaCoreService } from './ra-core.service';
import { RaFeeCaptureHandle } from './ra-fee-capture.handle';
import { RaFinanceService } from './ra-finance.service';
import { RaOversightService } from './ra-oversight.service';
import { RevenueAssuranceController, RevenueAssurancePartnerController } from './revenue-assurance.controller';
import { RevenueAssuranceZoneReads } from './revenue-assurance-zone-reads';

@Module({
  imports: [PayModule, OrganizationRegistryModule],
  controllers: [RevenueAssuranceController, RevenueAssurancePartnerController],
  providers: [RaFeeCaptureHandle, RevenueAssuranceZoneReads, RaCoreService, RaFinanceService, RaOversightService, RaAgencyService],
  exports: [RaFeeCaptureHandle, RaCoreService, RaFinanceService, RaOversightService, RaAgencyService],
})
export class RevenueAssuranceModule {}
