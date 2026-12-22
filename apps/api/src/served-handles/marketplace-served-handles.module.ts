import { Global, Module } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { MarketModule, MarketStateHandle } from '@kiorly/platform/market/market-public';
import { ProviderCredentialsHandle, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';

/**
 * Read handles the MARKETPLACE serves to the provider service over the signed port (the provider consumes them fail closed: deny, typed 503).
 * - providerCredentials (DEFECT-22): credential rows are PLATFORM-zone and written only by this process.
 * - marketState: the market live flag, value and gate evidence are written here (wizard, super admin), never in the provider database.
 */
@Global()
@Module({
  imports: [MarketModule, RelationshipsModule],
  providers: [ProviderCredentialsHandle, MarketStateHandle, { provide: SVC.providerCredentials, useExisting: ProviderCredentialsHandle }, { provide: SVC.marketState, useExisting: MarketStateHandle }],
  exports: [SVC.providerCredentials, SVC.marketState],
})
export class MarketplaceServedHandlesModule {}
