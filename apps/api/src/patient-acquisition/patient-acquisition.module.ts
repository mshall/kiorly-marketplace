import { Module } from '@nestjs/common';
import { PatientModule } from '@kiorly/platform/patient/patient-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import { PatientAcquisitionController } from './patient-acquisition.controller';
import { PatientAcquisitionService } from './patient-acquisition.service';

@Module({
  imports: [PatientModule],
  controllers: [PatientAcquisitionController],
  providers: [GuardianReads, PatientAcquisitionService],
  exports: [PatientAcquisitionService],
})
export class PatientAcquisitionModule {}
