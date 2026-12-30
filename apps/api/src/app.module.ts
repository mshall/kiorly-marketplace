import { Module, type DynamicModule } from '@nestjs/common';
import { AddressModule } from '@kiorly/platform/address/address-public';
import { AiGatewayModule } from './ai-gateway/ai-gateway-public';
import { AssistantModule } from './assistant/assistant-public';
import { DemoModule } from '@kiorly/platform/demo/demo-public';
import { SandboxModule } from '@kiorly/platform/sandbox/sandbox-public';
import { AuthModule } from '@kiorly/platform/auth/auth-public';
import { JitGrantPortModule } from '@kiorly/platform/jit-grant-port/jit-grant-port.module';
import { ControlPlaneModule } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementModule } from '@kiorly/platform/engagement/engagement-public';
import { HealthModule } from '@kiorly/platform/health/health.module';
import { EmpiModule } from '@kiorly/platform/empi/empi-public';
import { CampaignsModule, ReferralModule, RewardsModule, LifecycleModule, IntegrationsModule, GrowthModule, AttributionModelsModule, ExperimentsModule, SponsoredPromotionsModule, FraudModule, SeoAutomationModule, AutomationModule, RecommendationsModule, CohortsModule, MarketOnboardingModule } from './growth/growth-public';
import { CorporateModule } from './growth/corporate-public';
import { ProviderAcquisitionModule } from './growth/provider-acquisition-public';
import { LoyaltyModule } from './growth/loyalty-public';
import { PaymentSignalsModule } from './growth/payment-signals-public';
import { PublicSiteModule } from './public-site/public-site-public';
import { AnalyticsModule } from './analytics/analytics-public';
import { MarketModule } from '@kiorly/platform/market/market-public';
import { MarketplaceServedHandlesModule } from './served-handles/served-handles-public';
import { KiorlyMarketsModule } from '@kiorly/platform/kiorly-markets/kiorly-markets-public';
import { PolicyModule } from '@kiorly/platform/policy/policy-public';
import { MessagingModule } from '@kiorly/platform/messaging/messaging-public';
import { ChannelConfigModule } from '@kiorly/platform/channel-config/channel-config-public';
import { ProvidersModule, ProvidersAdminModule } from '@kiorly/platform/providers/providers-public';
import { OpsModule } from '@kiorly/platform/ops/ops.module';
import { CommsModule } from '@kiorly/platform/comms/comms-public';
import { PartnersModule } from '@kiorly/platform/partners/partners-public';
import { PartnerLeadsModule } from './partner-leads/partner-leads-public';
import { LeadsModule } from './leads/leads-public';
import { OpsSafetyConsolePresenceModule } from '@kiorly/platform/ops/ops-safety-console-presence.module';
import { KiorlyModule } from '@kiorly/platform/kiorly-link/kiorly-public';
import { SitePlansLibModule } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import { ProductPlansModule } from '@kiorly/platform/product-plans/product-plans-public';
import { SeoSettingsModule } from './seo-settings/seo-settings-public';
import { ContentI18nModule } from '@kiorly/platform/content-i18n/content-i18n-public';
import { ReferenceCatalogueModule } from '@kiorly/platform/reference-catalogue/reference-catalogue-public';
import { OutboxModule } from '@kiorly/platform/outbox/outbox-public';
import { DiagnosticsModule } from './diagnostics/diagnostics-public';
import { ChannelsModule } from './channels/channels-public';
import { AvailabilityModule } from './availability/availability-public';
import { StatusModule } from '@kiorly/platform/status/status-public';
import { RecordsModule } from './records/records-public';
import { RxRelayModule } from './rx-relay/rx-relay-public';
import { RxVerifyModule } from './rx-verify/rx-verify-public';
import { PassportModule } from '@kiorly/platform/passport/passport-public';
import { PatientAcquisitionModule } from './patient-acquisition/patient-acquisition-public';
import { RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { CalendarReviewModule } from '@kiorly/platform/relationships/calendar-review.module';
import { SurgicalCareModule } from './surgical-care/surgical-care-public';
import { OrganizationRegistryModule } from '@kiorly/platform/organization-registry/organization-registry-public';
import { MedicalTravelModule } from './medical-travel/medical-travel-public';
import { RevenueAssuranceModule } from './revenue-assurance/revenue-assurance-public';
import { CareHubModule } from './care-hub/care-hub-public';
import { ContinuityModule } from './continuity/continuity-public';
import { FamilyHubModule } from '@kiorly/platform/family-hub/family-hub-public';
import { WorkflowAutomationModule } from './workflow-automation/workflow-automation-public';
import { PatientModule } from '@kiorly/platform/patient/patient-public';
import { PayModule } from '@kiorly/platform/pay/pay-public';
import { PatientPayModule } from '@kiorly/platform/patient-pay/patient-pay-public';
import { PassportFinanceModule } from './passport-finance/passport-finance-public';
import { PassportCareModule } from './passport-care/passport-care-public';
import { PassportScaleModule } from './passport-scale/passport-scale-public';
import { EarlyAccessModule } from './early-access/early-access-public';
import { PassportV2G7Module } from './passport-v2-g7/passport-v2-g7-public';
import { PassportV3G5Module } from './passport-v3-g5/passport-v3-g5-public';
import { PatientExpensesModule } from './patient-expenses/patient-expenses-public';
import { PassportV2G5Module } from './passport-v2-g5/passport-v2-g5-public';
import { PassportV2G1Module } from '@kiorly/platform/passport-v2-g1/passport-v2-g1-public';
import { PassportV2G6Module } from './passport-v2-g6/passport-v2-g6-public';
import { PassportV3G2Module } from './passport-v3-g2/passport-v3-g2-public';
import { PassportV2G4Module } from './passport-v2-g4/passport-v2-g4-public';
import { PassportV3G3Module } from './passport-v3-g3/passport-v3-g3-public';
import { PassportV3G4Module } from './passport-v3-g4/passport-v3-g4-public';
import { CommissionsModule } from '@kiorly/platform/commissions/commissions-public';
import { FinanceDocumentsModule } from '@kiorly/platform/finance-documents/finance-documents-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { MarketplaceAuditOutboxModule, marketplaceAuditExtend } from './marketplace-audit/marketplace-audit-public';
import { PatientProfileReadsModule } from './common/patient-profile-reads';
import { NotificationPreferenceReadsModule } from './common/ports/notification-preference-reads';
import { ConsentReadsModule } from './common/ports/consent-reads';
import { CommsMessageReadsModule } from './common/ports/comms-message-reads';
import { CommsSuppressionAdminModule } from './common/ports/comms-suppression-admin';
import { CommsDeviceRegistryModule } from './common/ports/comms-device-registry';
import { TrustModule } from './trust/trust-public';
import { PatientTrustModule } from './patient-trust/patient-trust-public';
import { GrowthMetricsModule } from './growth-metrics/growth-metrics-public';
import { FeedbackModule } from './feedback/feedback-public';
import { ReliabilityModule } from '@kiorly/platform/reliability/reliability-public';
import { WebhooksModule } from '@kiorly/platform/webhooks/webhooks.module';
import { WebhooksInboxAdminModule } from '@kiorly/platform/webhooks/webhooks-inbox-admin.module';
import { WebhookRoutingModule } from '@kiorly/platform/common/ports/webhook-routes';
import { InsuranceModule } from './insurance/insurance-public';
import { QualificationModule } from '@kiorly/platform/qualification/qualification-public';
import { GrowthOpsModule } from './growth-ops/growth-ops.module';
import { EnterpriseOpsModule } from '@kiorly/platform/enterprise-ops/enterprise-ops-public';
import { HelpModule } from '@kiorly/platform/help/help-public';
import { PatientOrganizerModule } from './patient-organizer/patient-organizer-public';
import { CounselSourceModule } from './counsel-source/counsel-source-public';
import { MarketplaceAuditChainReaderModule, auditChainReaderImports } from './audit-chain-reader/audit-chain-reader-public';
import { WebhooksOwnerModule, webhooksOwnerInboxImports } from './webhooks-owner/webhooks-owner-public';

/**
 * V22.5 CP-15 P3: bind the signed `jit-grant-owner` reader ONLY when the remote cut-over flag is explicitly on.
 * Default (flag unset or false): no port module is added to the graph, no JIT_GRANT_READER exists and JwtAuthGuard keeps
 * the unchanged legacy local Prisma path. The module (when enabled) is placed immediately before AuthModule so the
 * existing global guard scan order is unchanged; it is never appended after MarketplaceServedHandlesModule.
 */
export const jitGrantReaderEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  String(env.SEPARATION_PORT_JIT_GRANT_OWNER_REMOTE ?? '').trim().toLowerCase() === 'true';
export const jitGrantReaderImports = (env: NodeJS.ProcessEnv = process.env): DynamicModule[] =>
  jitGrantReaderEnabled(env) ? [JitGrantPortModule.register({ withReader: true, env })] : [];

/** One process-level, idempotent call, at import time and so before any Nest application or testing module is created: the static PrismaModule then provides the audit-extended PrismaService everywhere (platform 0.79.0 `PrismaModule.configure`). */
PrismaModule.configure({ extend: marketplaceAuditExtend });

/** Modular monolith: order matters for APP_GUARD (auth before flag guard). Modules reach each other only via *-public.ts. */
@Module({
  imports: [...webhooksOwnerInboxImports(), PrismaModule, MarketplaceAuditOutboxModule, ...auditChainReaderImports(), CounselSourceModule.register(), PatientProfileReadsModule, NotificationPreferenceReadsModule, ConsentReadsModule, CommsMessageReadsModule, CommsSuppressionAdminModule, CommsDeviceRegistryModule, WebhookRoutingModule, OutboxModule, MessagingModule, ChannelConfigModule, ProvidersModule, ProvidersAdminModule, MarketModule, KiorlyMarketsModule, PolicyModule, AnalyticsModule, ...jitGrantReaderImports(), AuthModule, ControlPlaneModule, WorkflowAutomationModule, PatientModule, PatientAcquisitionModule, SurgicalCareModule, RevenueAssuranceModule, MedicalTravelModule, CareHubModule, ContinuityModule, AddressModule, EngagementModule, PayModule, PatientPayModule, PassportFinanceModule, PassportCareModule, PassportScaleModule, PassportV2G5Module, PassportV2G7Module, PassportV2G4Module, PassportV2G6Module, CommissionsModule, FinanceDocumentsModule, TrustModule, FeedbackModule, ReliabilityModule, AiGatewayModule, WebhooksModule, WebhooksInboxAdminModule, OpsModule, CommsModule, PartnerLeadsModule, LeadsModule, ProductPlansModule, SitePlansLibModule, KiorlyModule, OpsSafetyConsolePresenceModule, SeoSettingsModule, ContentI18nModule, ReferenceCatalogueModule, RecordsModule, RxRelayModule, RxVerifyModule, PassportModule, AvailabilityModule, StatusModule, ChannelsModule, DiagnosticsModule, PartnersModule, GrowthModule, CampaignsModule, ReferralModule, RewardsModule, LifecycleModule, IntegrationsModule, AttributionModelsModule, ExperimentsModule, SponsoredPromotionsModule, FraudModule, SeoAutomationModule, AutomationModule, RecommendationsModule, CohortsModule, MarketOnboardingModule, CorporateModule, ProviderAcquisitionModule, LoyaltyModule, PaymentSignalsModule, AssistantModule, PublicSiteModule, InsuranceModule, HealthModule, EmpiModule, QualificationModule, RelationshipsModule, CalendarReviewModule, OrganizationRegistryModule, DemoModule, SandboxModule, EnterpriseOpsModule, HelpModule, PassportV2G1Module, PassportV3G3Module, PassportV3G5Module, PassportV3G2Module, PassportV3G4Module, PatientTrustModule, PatientExpensesModule, GrowthMetricsModule, FamilyHubModule, PatientOrganizerModule, EarlyAccessModule, GrowthOpsModule, MarketplaceServedHandlesModule /* last: importing Relationships/Market earlier would change the scan order of the global guards */],
})
export class AppModule {}
