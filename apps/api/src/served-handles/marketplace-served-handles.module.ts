import { Global, Module } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { MarketModule, MarketStateHandle } from '@kiorly/platform/market/market-public';
import { RaFeeCaptureHandle, RevenueAssuranceModule } from '../revenue-assurance/revenue-assurance-public';
import { ProviderCredentialsHandle, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { GrowthModule, GrowthOwnerHandle } from '../growth/growth-public';
import { ReviewsPublicHandle } from '../feedback/feedback-public';
import { AnalyticsAggregateHandle, AnalyticsRecorderHandle } from '../analytics/analytics-public';
import { ConsentScopeHandle, RecordsMetadataHandle } from '../records/records-public';

/**
 * Read handles the MARKETPLACE serves to the provider service over the signed port (the provider consumes them fail closed: deny, typed 503).
 * - providerCredentials (DEFECT-22): credential rows are PLATFORM-zone and written only by this process.
 * - raFeeCapture (DEFECT-24): the Pay owner (the provider) reports a captured revenue-assurance fee payment; the fee state is written here.
 * - marketState: the market live flag, value and gate evidence are written here (wizard, super admin), never in the provider database.
 * - growthOwner (V21 P2 wave 1): the public growth slug snapshot and the ACTIVE widget policy, read-only; the provider widget module no longer reads the growth tables.
 * - reviewsPublic (D09 wave 2): the public rating summary, the newest public comments and one organisation's public feedback, read-only; the provider profile and dental site no longer read the Review table.
 * - analyticsRecorder (D09 wave 3, write half, W418): the provider outbox relay delivers `analytics.event.recorded.v1` here, one keyed command; idempotent by eventKey, closed classified set, kill switch `kiorly.analytics_event_delivery`.
 * - consentScope (D09 wave 5): ONE boolean, has a linked account withdrawn this record-sharing scope; the provider blocks a lab relay on any failure (fail closed).
 * - recordsMetadata (D09 wave 5): patient-vault METADATA only (describe, lab reports matched to orders by the owner, released documents, lab result record id); never the payload, storage key or any patient/clinic reference.
 * - analyticsAggregate (D09 wave 3): event COUNTS per name, care type and visit location, read-only and market scoped; the provider liquidity dashboard no longer reads the AnalyticsEvent table.
 */
@Global()
@Module({
  imports: [MarketModule, RelationshipsModule, RevenueAssuranceModule, GrowthModule],
  providers: [ProviderCredentialsHandle, MarketStateHandle, GrowthOwnerHandle, { provide: SVC.growthOwner, useExisting: GrowthOwnerHandle }, ReviewsPublicHandle, { provide: SVC.reviewsPublic, useExisting: ReviewsPublicHandle }, AnalyticsAggregateHandle, { provide: SVC.analyticsAggregate, useExisting: AnalyticsAggregateHandle }, AnalyticsRecorderHandle, { provide: SVC.analyticsRecorder, useExisting: AnalyticsRecorderHandle }, ConsentScopeHandle, { provide: SVC.consentScope, useExisting: ConsentScopeHandle }, RecordsMetadataHandle, { provide: SVC.recordsMetadata, useExisting: RecordsMetadataHandle }, { provide: SVC.providerCredentials, useExisting: ProviderCredentialsHandle }, { provide: SVC.marketState, useExisting: MarketStateHandle }, { provide: SVC.raFeeCapture, useExisting: RaFeeCaptureHandle }],
  exports: [SVC.providerCredentials, SVC.marketState, SVC.raFeeCapture, SVC.growthOwner, SVC.reviewsPublic, SVC.analyticsAggregate, SVC.analyticsRecorder, SVC.consentScope, SVC.recordsMetadata],
})
export class MarketplaceServedHandlesModule {}
