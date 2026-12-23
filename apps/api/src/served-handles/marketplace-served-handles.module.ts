import { Global, Module } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { MarketModule, MarketStateHandle } from '@kiorly/platform/market/market-public';
import { RaFeeCaptureHandle, RevenueAssuranceModule } from '../revenue-assurance/revenue-assurance-public';
import { ProviderCredentialsHandle, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';

/**
 * Read handles the MARKETPLACE serves to the provider service over the signed port (the provider consumes them fail closed: deny, typed 503).
 * - providerCredentials (DEFECT-22): credential rows are PLATFORM-zone and written only by this process.
 * - raFeeCapture (DEFECT-24): the Pay owner (the provider) reports a captured revenue-assurance fee payment; the fee state is written here.
 * - marketState: the market live flag, value and gate evidence are written here (wizard, super admin), never in the provider database.
 */
@Global()
@Module({
  imports: [MarketModule, RelationshipsModule, RevenueAssuranceModule],
  providers: [ProviderCredentialsHandle, MarketStateHandle, { provide: SVC.providerCredentials, useExisting: ProviderCredentialsHandle }, { provide: SVC.marketState, useExisting: MarketStateHandle }, { provide: SVC.raFeeCapture, useExisting: RaFeeCaptureHandle }],
  exports: [SVC.providerCredentials, SVC.marketState, SVC.raFeeCapture],
})
export class MarketplaceServedHandlesModule {}
