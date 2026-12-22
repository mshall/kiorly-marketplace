import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { ProviderCredentialsHandle, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { EmpiModule } from '@kiorly/platform/empi/empi-public';
import { SurgicalCareController, SurgicalTravelController } from './surgical-care.controller';
import { SurgicalCareService } from './surgical-care.service';
import { SurgicalCareZoneReads } from './surgical-care-zone-reads';

/** PayModule is global: the service subscribes to Kiorly Pay subject events (SURGICAL_CASE) through PayOrchestratorService. */
@Global()
@Module({
  imports: [EmpiModule, RelationshipsModule],
  controllers: [SurgicalCareController, SurgicalTravelController],
  providers: [SurgicalCareZoneReads, ProviderCredentialsHandle, { provide: SVC.providerCredentials, useExisting: ProviderCredentialsHandle } /* DEFECT-22: credential rows are PLATFORM-zone, written only here; the provider reads the decision over this marketplace-served handle (fail closed) */, { provide: SVC.surgicalCare, useExisting: SurgicalCareService }, SurgicalCareService],
  exports: [SVC.surgicalCare, SurgicalCareService, SVC.providerCredentials],
})
export class SurgicalCareModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    surgicalCare: SurgicalCareService;
  }
}
