import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { InsuranceControlController } from './insurance-control.controller';
import { InsuranceControlService } from './insurance-control.service';
import { PatientInsuranceController } from './patient-insurance.controller';
import { PatientInsuranceService } from './patient-insurance.service';
import { InsuranceZoneReads } from './insurance-zone-reads';

@Module({
  imports: [PrismaModule],
  controllers: [PatientInsuranceController, InsuranceControlController],
  providers: [InsuranceZoneReads, PatientInsuranceService, InsuranceControlService],
  exports: [PatientInsuranceService, InsuranceControlService],
})
export class InsuranceModule {}
