import { Global, Module } from '@nestjs/common';
import { PROVIDER_ACQUISITION_READ } from '@kiorly/platform/common/ports/provider-acquisition.port';
import { ProviderAcquisitionController } from './provider-acquisition.controller';
import { ProviderAcquisitionService } from './provider-acquisition.service';

/** R10-17 provider acquisition CRM (Growth SoR). Flag OFF by default. Global: the ops Provider 360 reads it through the PROVIDER_ACQUISITION_READ port without importing growth. */
@Global()
@Module({
  controllers: [ProviderAcquisitionController],
  providers: [ProviderAcquisitionService, { provide: PROVIDER_ACQUISITION_READ, useExisting: ProviderAcquisitionService }],
  exports: [ProviderAcquisitionService, PROVIDER_ACQUISITION_READ],
})
export class ProviderAcquisitionModule {}
