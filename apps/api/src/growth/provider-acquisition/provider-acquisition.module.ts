import { Module } from '@nestjs/common';
import { ProviderAcquisitionController } from './provider-acquisition.controller';
import { ProviderAcquisitionService } from './provider-acquisition.service';

/** R10-17 provider acquisition CRM (Growth SoR). Flag OFF by default. */
@Module({
  controllers: [ProviderAcquisitionController],
  providers: [ProviderAcquisitionService],
  exports: [ProviderAcquisitionService],
})
export class ProviderAcquisitionModule {}
