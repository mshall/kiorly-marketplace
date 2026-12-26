import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { DeployVersionBanner } from "@/components/DeployVersionBanner";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/auth/AuthProvider";
import { StepUpProvider } from "@/auth/StepUpProvider";
import { RequireOps } from "@/auth/RequireOps";
import { OpsLayout } from "@/components/OpsLayout";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { LoadingState } from "@/components/states";
import { ApiError } from "@/api/errors";
import { BookingTimelinePage, FinancePage, LiquidityPage, ModerationPage, OutboxPage, ProvidersPage } from "@/pages/SimplePages";
import AuthCallbackPage from "@/pages/AuthCallbackPage";
import { EditionHead } from "@/components/EditionHead";
import { KIORLY_HOME_ROUTE, isKiorly, pathInEdition } from "@/lib/edition";
import { useAuth } from "@/auth/AuthProvider";
import { entryPathForRoles } from "@/lib/workspaces";

const RoleHomePage = lazy(() => import("@/pages/RoleHomePage"));
const NoAccessPage = lazy(() => import("@/pages/NoAccessPage"));
const WorkspaceEntryPage = lazy(() => import("@/pages/WorkspaceEntryPage"));
const MessagingPage = lazy(() => import("@/pages/MessagingPage"));
const IntegrationsCenterPage = lazy(() => import("@/pages/IntegrationsCenterPage"));
const AutomationCenterPage = lazy(() => import("@/pages/AutomationCenterPage"));
const FeesPage = lazy(() => import("@/pages/FeesPage"));
const PolicyPage = lazy(() => import("@/pages/PolicyPage"));
const OrdersPage = lazy(() => import("@/pages/OrdersPage"));
const OperationsPage = lazy(() => import("@/pages/OperationsPage"));
const SafetyPage = lazy(() => import("@/pages/SafetyPage"));
const HeldDepositsPage = lazy(() => import("@/pages/HeldDepositsPage"));
const ChannelConfigPage = lazy(() => import("@/pages/ChannelConfigPage")); // CHANNEL-CFG
const PaymentsConnectionPage = lazy(() => import("@/pages/PaymentsConnectionPage")); // PAY-READY
const PayOpsPage = lazy(() => import("@/pages/PayOpsPage")); // Kiorly Pay unified layer
const PayRecoveryAdminPage = lazy(() => import("@/pages/pay-recovery/PayRecoveryAdminPage"));
// Kiorly Pay WS6: Payment Control Center (one route per module)
const PayControlLayout = lazy(() => import("@/pages/pay-control/PayControlLayout"));
const PccExecutive = lazy(() => import("@/pages/pay-control/ExecutivePage"));
const PccProviders = lazy(() => import("@/pages/pay-control/ProvidersPage"));
const PccCountries = lazy(() => import("@/pages/pay-control/CountriesPage"));
const PccMerchants = lazy(() => import("@/pages/pay-control/MerchantsPage"));
const PccRouting = lazy(() => import("@/pages/pay-control/RoutingPage"));
const PccOperations = lazy(() => import("@/pages/pay-control/FinancialOpsPage"));
const PccGovernance = lazy(() => import("@/pages/pay-control/GovernancePage"));
const InsuranceControlPage = lazy(() => import("@/pages/insurance-control/InsuranceControlPage"));
const ProviderOpsLayout = lazy(() => import("@/pages/provider-ops/ProviderOpsLayout"));
const PopsInbox = lazy(() => import("@/pages/provider-ops/InboxPage"));
const PopsCase = lazy(() => import("@/pages/provider-ops/CasePage"));
const PopsProvisioning = lazy(() => import("@/pages/provider-ops/ProvisioningPage"));
const PopsEnterpriseList = lazy(() => import("@/pages/provider-ops/EnterprisePage").then((m) => ({ default: m.EnterpriseListPage })));
const PopsEnterprise = lazy(() => import("@/pages/provider-ops/EnterprisePage").then((m) => ({ default: m.EnterpriseDetailPage })));
const ReconciliationPage = lazy(() => import("@/pages/ReconciliationPage")); // PAY-READY
const CommissionsPage = lazy(() => import("@/pages/CommissionsPage")); // COM-1
const CommissionPolicyPage = lazy(() => import("@/pages/CommissionPolicyPage")); // COM-3
const HomeGatePage = lazy(() => import("@/pages/HomeGatePage"));
const AvailabilityPage = lazy(() => import("@/pages/AvailabilityPage"));
const FlagsPage = lazy(() => import("@/pages/FlagsPage"));
const ResolutionPage = lazy(() => import("@/pages/ResolutionPage")); // V4.2 Customer Resolution Center
const OnboardingPage = lazy(() => import("@/pages/OnboardingPage"));
const StaffPage = lazy(() => import("@/pages/internal/InternalPages").then((m) => ({ default: m.StaffPage })));
const ControlCenterExecutivePage = lazy(() => import("@/pages/ControlCenterExecutivePage"));
const ControlCenterMigrationPage = lazy(() => import("@/pages/ControlCenterMigrationPage"));
const ControlCenterQueuesPage = lazy(() => import("@/pages/ControlCenterQueuesPage"));
const ControlCenterApprovalsInboxPage = lazy(() => import("@/pages/ControlCenterApprovalsInboxPage"));
const ControlCenterAdminSearchPage = lazy(() => import("@/pages/ControlCenterAdminSearchPage"));
const ControlCenterEffectivePermissionsPage = lazy(() => import("@/pages/ControlCenterEffectivePermissionsPage"));
const HelpCenterPage = lazy(() => import("@/help/HelpCenterPage"));
const HelpArticlePage = lazy(() => import("@/help/HelpArticlePage"));
const ControlCenterSupportTicketsPage = lazy(() => import("@/pages/ControlCenterSupportTicketsPage"));
const ControlCenterPatientAccountsPage = lazy(() => import("@/pages/ControlCenterPatientAccountsPage"));
const ControlCenterCustomerSuccessPage = lazy(() => import("@/pages/ControlCenterCustomerSuccessPage"));
const ControlCenterCustomerSuccessOrgPage = lazy(() => import("@/pages/ControlCenterCustomerSuccessOrgPage"));
const ControlCenterProviderRegistryPage = lazy(() => import("@/pages/ControlCenterProviderRegistryPage"));
const ControlCenterProvider360Page = lazy(() => import("@/pages/ControlCenterProvider360Page"));
const ControlCenterPassportShadowPage = lazy(() => import("@/pages/ControlCenterPassportShadowPage"));
const ControlCenterUnitEconomicsPage = lazy(() => import("@/pages/ControlCenterUnitEconomicsPage"));
const ControlCenterJitPage = lazy(() => import("@/pages/ControlCenterJitPage"));
const ControlCenterContentPage = lazy(() => import("@/pages/ControlCenterContentPage"));
const ControlCenterHealthPage = lazy(() => import("@/pages/ControlCenterHealthPage"));
const ControlCenterCompliancePage = lazy(() => import("@/pages/ControlCenterCompliancePage"));
const ControlCenterCommercialPage = lazy(() => import("@/pages/ControlCenterCommercialPage"));
const ControlCenterCommercialManagementPage = lazy(() => import("@/pages/ControlCenterCommercialManagementPage"));
const ControlCenterRenewalsPage = lazy(() => import("@/pages/ControlCenterRenewalsPage"));
const ControlCenterProductAdoptionPage = lazy(() => import("@/pages/ControlCenterProductAdoptionPage"));
const ControlCenterAuditPage = lazy(() => import("@/pages/ControlCenterAuditPage"));
const ControlCenterReportingPage = lazy(() => import("@/pages/ControlCenterReportingPage"));
const ControlCenterBusinessCalendarPage = lazy(() => import("@/pages/ControlCenterBusinessCalendarPage"));
const ReviewsPage = lazy(() => import("@/pages/ReviewsPage")); // contracts 1.64.0: patient feedback engine
const AccessReviewPage = lazy(() => import("@/pages/internal/InternalPages").then((m) => ({ default: m.AccessReviewPage })));
const SupportLookupPage = lazy(() => import("@/pages/internal/InternalPages").then((m) => ({ default: m.SupportLookupPage })));
const OnboardingBatchPage = lazy(() => import("@/pages/OnboardingBatchPage"));
const PartnerOnboardingPage = lazy(() => import("@/pages/PartnerOnboardingPage"));
const LeadOnboardingListPage = lazy(() => import("@/pages/LeadOnboardingPages").then((m) => ({ default: m.LeadOnboardingListPage })));
const LeadOnboardingDetailPage = lazy(() => import("@/pages/LeadOnboardingPages").then((m) => ({ default: m.LeadOnboardingDetailPage })));
const PartnerLeadsPage = lazy(() => import("@/pages/PartnerLeadsPage"));
const SiteLeadsPage = lazy(() => import("@/pages/SiteLeadsPage"));
const SiteLeadDetailPage = lazy(() => import("@/pages/SiteLeadDetailPage"));
const SiteLeadSettingsPage = lazy(() => import("@/pages/SiteLeadSettingsPage"));
const LeadRoutingPage = lazy(() => import("@/pages/LeadRoutingPage"));
const KiorlyMarketsPage = lazy(() => import("@/pages/KiorlyMarketsPage"));
const KiorlyPlansPage = lazy(() => import("@/pages/KiorlyPlansPage"));
const SeoSettingsPage = lazy(() => import("@/pages/SeoSettingsPage"));
const ReferenceCataloguesPage = lazy(() => import("@/pages/ReferenceCataloguesPage"));
const LabFacilitiesPage = lazy(() => import("@/pages/LabFacilitiesPage"));
const ImagingLinksPage = lazy(() => import("@/pages/ImagingLinksPage"));
const LabResultHoldsPage = lazy(() => import("@/pages/LabResultHoldsPage"));
const OnboardingKpiPage = lazy(() => import("@/pages/OnboardingKpiPage"));
const IdentityResolutionPage = lazy(() => import("@/pages/IdentityResolutionPage"));
const IdentityGovernancePage = lazy(() => import("@/pages/IdentityGovernancePage"));
const IdentityProvidersPage = lazy(() => import("@/pages/IdentityProvidersPage"));
const OrganizationOverviewPage = lazy(() => import("@/pages/OrganizationOverviewPage"));
const QualificationPage = lazy(() => import("@/pages/QualificationPage"));
const ProviderSuccessPage = lazy(() => import("@/pages/ProviderSuccessPage"));
const ReliabilityPage = lazy(() => import("@/pages/ReliabilityPage"));
const RevenueAssurancePage = lazy(() => import("@/pages/RevenueAssurancePage"));
const RxRelayPage = lazy(() => import("@/pages/RxRelayPage"));
const CommsPage = lazy(() => import("@/pages/CommsPage"));
const PartnerOnboardingDetailPage = lazy(() => import("@/pages/PartnerOnboardingDetailPage"));
const GrowthAnalyticsV1Page = lazy(() => import("@/pages/growth-analytics/GrowthAnalyticsPage"));
const AcquisitionPage = lazy(() => import("@/pages/growth-analytics/AcquisitionPage"));
// Growth & Patient Acquisition (GRW-P1-K)
const GrowthExecutivePage = lazy(() => import("@/pages/growth/GrowthExecutivePage"));
const GrowthChannelsPage = lazy(() => import("@/pages/growth/GrowthChannelsPage"));
const GrowthProvidersPage = lazy(() => import("@/pages/growth/GrowthProvidersPage"));
const GrowthPatientsPage = lazy(() => import("@/pages/growth/GrowthPatientsPage"));
const GrowthAttributionPage = lazy(() => import("@/pages/growth/GrowthAttributionPage"));
const GrowthSeoPage = lazy(() => import("@/pages/growth/GrowthSeoPage"));
const GrowthLandingPage = lazy(() => import("@/pages/growth/GrowthLandingPage"));
const GrowthWidgetsPage = lazy(() => import("@/pages/growth/GrowthWidgetsPage"));
const GrowthTemplatesPage = lazy(() => import("@/pages/growth/GrowthTemplatesPage"));
const GrowthFraudPage = lazy(() => import("@/pages/growth/GrowthFraudPage"));
const GrowthAnalyticsPage = lazy(() => import("@/pages/growth/GrowthAnalyticsPage"));
const GrowthFinancePage = lazy(() => import("@/pages/growth/GrowthFinancePage"));
const GrowthMarketsPage = lazy(() => import("@/pages/growth/GrowthMarketsPage"));
const GrowthMarketWizardPage = lazy(() => import("@/pages/growth/markets/MarketWizardPage"));
const GrowthIntegrationsPage = lazy(() => import("@/pages/growth/GrowthIntegrationsPage"));
const GrowthAuditPage = lazy(() => import("@/pages/growth/GrowthAuditPage"));
const GrowthConfigPage = lazy(() => import("@/pages/growth/GrowthConfigPage"));
// every Phase 2 to 4 route is registered up front (GRW-P2-X1); the owning package replaces pages/growth/<name>/Page.tsx
const GrowthCampaignsPage = lazy(() => import("@/pages/growth/campaigns/Page"));
const GrowthApprovalsPage = lazy(() => import("@/pages/growth/approvals/Page"));
const GrowthCampaignWizardPage = lazy(() => import("@/pages/growth/campaigns/CampaignWizard"));
const GrowthCampaignDetailPage = lazy(() => import("@/pages/growth/campaigns/CampaignDetailPage"));
const GrowthPromotionsPage = lazy(() => import("@/pages/growth/promotions/Page"));
const GrowthReferralsPage = lazy(() => import("@/pages/growth/referrals/Page"));
const GrowthRewardsPage = lazy(() => import("@/pages/growth/rewards/Page"));
const GrowthReferralReviewPage = lazy(() => import("@/pages/growth/referrals/ReferralReviewPage")); // GRW-P2-B3
const GrowthRewardLotPage = lazy(() => import("@/pages/growth/rewards/RewardLotPage"));
const GrowthRewardsFinancePage = lazy(() => import("@/pages/growth/rewards/RewardsFinancePage"));
const GrowthWhatsappPage = lazy(() => import("@/pages/growth/whatsapp/Page"));
const GrowthAssistantPage = lazy(() => import("@/pages/growth/assistant/Page"));
const GrowthLifecyclePage = lazy(() => import("@/pages/growth/lifecycle/Page"));
const GrowthLifecycleJourneyPage = lazy(() => import("@/pages/growth/lifecycle/JourneyDetailPage"));
const GrowthLifecycleSendGatePage = lazy(() => import("@/pages/growth/lifecycle/SendGatePage"));
const GrowthLifecycleSuppressionPage = lazy(() => import("@/pages/growth/lifecycle/SuppressionPage"));
const GrowthExperimentsPage = lazy(() => import("@/pages/growth/experiments/Page"));
const GrowthAttributionModelsPage = lazy(() => import("@/pages/growth/attribution-models/Page"));
const GrowthSponsoredPage = lazy(() => import("@/pages/growth/sponsored-promotions/Page")); // GRW-P2-S
const GrowthSponsoredReviewPage = lazy(() => import("@/pages/growth/promotions/PromotionReviewPage"));
const GrowthSponsoredLedgerPage = lazy(() => import("@/pages/growth/promotions/PromotionLedgerPage"));
const GrowthCohortsPage = lazy(() => import("@/pages/growth/cohorts/Page"));
const GrowthPatientAppPage = lazy(() => import("@/pages/growth/GrowthPatientAppPage"));
const GrowthCrossProductPage = lazy(() => import("@/pages/growth/cross-product/Page")); // GRW-P4-A
const GrowthReviewQueuePage = lazy(() => import("@/pages/growth/review-queue/Page"));
const GrowthOnboardingPage = lazy(() => import("@/pages/growth/onboarding/Page"));
const GrowthRecommendationsPage = lazy(() => import("@/pages/growth/recommendations/Page"));
const GrowthAutomationPage = lazy(() => import("@/pages/growth/automation/Page")); // GRW-P3-E
const GrowthCorporatePage = lazy(() => import("@/pages/growth/corporate/Page"));
const GrowthCorporateAccountPage = lazy(() => import("@/pages/growth/corporate/AccountDetailPage")); // GRW-P4-C
const GrowthLoyaltyPage = lazy(() => import("@/pages/growth/loyalty/Page"));

export const makeQueryClient = () => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 } } });
const client = makeQueryClient();

/** Kiorly admin: a view that belongs to the Kiorly super admin is not routed here (the API still enforces roles on every call). */
function EditionGate({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  if (isKiorly && !pathInEdition("kiorly", pathname)) return <Navigate to={KIORLY_HOME_ROUTE} replace />;
  return <>{children}</>;
}

/** "/" opens the person's own workspace entry (platform_owner: /global, marketplace_super_admin: /marketplace, business_super_admin: /business). Roles that open nothing see the access-denied page once (no redirect back to "/"). */
function RoleEntryRedirect() {
  const { user } = useAuth();
  const to = entryPathForRoles(user?.roles ?? []);
  return <Navigate to={to} replace />;
}

export function AppRoutes() {
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route element={<RequireOps><EditionGate><OpsLayout /></EditionGate></RequireOps>}>
          <Route index element={<RoleEntryRedirect />} />
          <Route path="global" element={<WorkspaceEntryPage />} />
          <Route path="marketplace" element={<WorkspaceEntryPage />} />
          <Route path="business" element={<WorkspaceEntryPage />} />
          <Route path="home" element={<RoleHomePage />} />
          <Route path="executive" element={<ControlCenterExecutivePage />} />
          <Route path="queues" element={<ControlCenterQueuesPage />} />
          <Route path="control-center/migration" element={<ControlCenterMigrationPage />} />
          <Route path="control-center/approvals" element={<ControlCenterApprovalsInboxPage />} />
          <Route path="control-center/search" element={<ControlCenterAdminSearchPage />} />
          <Route path="control-center/permissions" element={<ControlCenterEffectivePermissionsPage />} />
          <Route path="help" element={<HelpCenterPage />} />
          <Route path="help/articles/:articleId" element={<HelpArticlePage />} />
          <Route path="control-center/support" element={<ControlCenterSupportTicketsPage />} />
          <Route path="control-center/patient-accounts" element={<ControlCenterPatientAccountsPage />} />
          <Route path="control-center/customer-success" element={<ControlCenterCustomerSuccessPage />} />
          <Route path="control-center/customer-success/orgs/:orgRef" element={<ControlCenterCustomerSuccessOrgPage />} />
          <Route path="control-center/providers" element={<ControlCenterProviderRegistryPage />} />
          <Route path="control-center/providers/:orgRef" element={<ControlCenterProvider360Page />} />
          <Route path="control-center/passport-shadow" element={<ControlCenterPassportShadowPage />} />
          <Route path="control-center/unit-economics" element={<ControlCenterUnitEconomicsPage />} />
          <Route path="control-center/jit" element={<ControlCenterJitPage />} />
          <Route path="control-center/content" element={<ControlCenterContentPage />} />
          <Route path="control-center/content/:surface" element={<ControlCenterContentPage />} />
          <Route path="control-center/health" element={<ControlCenterHealthPage />} />
          <Route path="control-center/compliance" element={<ControlCenterCompliancePage />} />
          <Route path="control-center/commercial" element={<ControlCenterCommercialPage />} />
          <Route path="control-center/commercial-management" element={<ControlCenterCommercialManagementPage />} />
          <Route path="control-center/renewals" element={<ControlCenterRenewalsPage />} />
          <Route path="control-center/customer-success/adoption" element={<ControlCenterProductAdoptionPage />} />
          <Route path="control-center/audit" element={<ControlCenterAuditPage />} />
          <Route path="control-center/identity-providers" element={<IdentityProvidersPage />} />
          <Route path="control-center/identity-providers/configuration" element={<IdentityProvidersPage />} />
          <Route path="control-center/identity-providers/migration" element={<IdentityProvidersPage />} />
          <Route path="control-center/identity-providers/security" element={<IdentityProvidersPage />} />
          <Route path="control-center/reporting" element={<ControlCenterReportingPage />} />
          <Route path="control-center/calendar" element={<ControlCenterBusinessCalendarPage />} />
          <Route path="no-access" element={<NoAccessPage />} />
          <Route path="providers" element={<ProvidersPage />} />
          <Route path="bookings" element={<BookingTimelinePage />} />
          <Route path="outbox" element={<OutboxPage />} />
          <Route path="finance" element={<FinancePage />} />
          <Route path="moderation" element={<ModerationPage />} />
          <Route path="reviews" element={<ReviewsPage />} />
          <Route path="resolution" element={<ResolutionPage />} />
          <Route path="liquidity" element={<LiquidityPage />} />
          <Route path="messaging" element={<MessagingPage />} />
          <Route path="integrations" element={<IntegrationsCenterPage />} />
          <Route path="automation" element={<AutomationCenterPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="fees" element={<FeesPage />} />
          <Route path="policy" element={<PolicyPage />} />
          <Route path="operations" element={<OperationsPage />} />
          <Route path="safety" element={<SafetyPage />} />
          <Route path="held-deposits" element={<HeldDepositsPage />} />
          <Route path="channels-config" element={<ChannelConfigPage />} />
          <Route path="payments-connection" element={<PaymentsConnectionPage />} />
          <Route path="reconciliation" element={<ReconciliationPage />} />
          <Route path="commissions" element={<CommissionsPage />} />
          <Route path="commission-policy" element={<CommissionPolicyPage />} />
          <Route path="pay-ops" element={<PayOpsPage />} />
          <Route path="pay-control/recovery" element={<PayRecoveryAdminPage />} />
          <Route path="pay-control" element={<PayControlLayout />}>
            <Route index element={<PccExecutive />} /><Route path="providers" element={<PccProviders />} /><Route path="countries" element={<PccCountries />} /><Route path="merchants" element={<PccMerchants />} />
            <Route path="routing" element={<PccRouting />} /><Route path="operations" element={<PccOperations />} /><Route path="governance" element={<PccGovernance />} />
          </Route>
          <Route path="insurance-control" element={<InsuranceControlPage />} />
          <Route path="provider-ops" element={<ProviderOpsLayout />}>
            <Route index element={<PopsInbox />} /><Route path="cases/:id" element={<PopsCase />} /><Route path="provisioning" element={<PopsProvisioning />} />
            <Route path="enterprise" element={<PopsEnterpriseList />} /><Route path="enterprise/:id" element={<PopsEnterprise />} />
          </Route>
          <Route path="home-gate" element={<HomeGatePage />} />
          <Route path="availability" element={<AvailabilityPage />} />
          <Route path="flags" element={<FlagsPage />} />
          <Route path="onboarding" element={<OnboardingPage />} />
          <Route path="staff" element={<StaffPage />} />
          <Route path="access-review" element={<AccessReviewPage />} />
          <Route path="support-lookup" element={<SupportLookupPage />} />
          <Route path="onboarding/:id" element={<OnboardingBatchPage />} />
          <Route path="partner-onboarding" element={<PartnerOnboardingPage />} />
          <Route path="partner-onboarding/:id" element={<PartnerOnboardingDetailPage />} />
          <Route path="partner-leads" element={<PartnerLeadsPage />} />
          <Route path="leads" element={<SiteLeadsPage />} />
          <Route path="leads/settings" element={<SiteLeadSettingsPage />} />
          <Route path="leads/routing" element={<LeadRoutingPage />} />
          <Route path="leads/onboarding" element={<LeadOnboardingListPage />} />
          <Route path="leads/onboarding/:id" element={<LeadOnboardingDetailPage />} />
          <Route path="leads/:id" element={<SiteLeadDetailPage />} />
          <Route path="kiorly-markets" element={<KiorlyMarketsPage />} />
          <Route path="kiorly-plans" element={<KiorlyPlansPage />} />
          <Route path="reference-catalogues" element={<ReferenceCataloguesPage />} />
          <Route path="lab-facilities" element={<LabFacilitiesPage />} />
          <Route path="rx-relay" element={<RxRelayPage />} />
          <Route path="imaging-links" element={<ImagingLinksPage />} />
          <Route path="lab-result-holds" element={<LabResultHoldsPage />} />
          <Route path="onboarding-kpis" element={<OnboardingKpiPage />} />
          <Route path="provider-success" element={<ProviderSuccessPage />} />
          <Route path="identity" element={<IdentityResolutionPage />} />
          <Route path="identity-governance" element={<IdentityGovernancePage />} />
          <Route path="identity-governance/organizations" element={<OrganizationOverviewPage />} />
          <Route path="identity-governance/organizations/:id" element={<OrganizationOverviewPage />} />
          <Route path="qualification" element={<QualificationPage />} />
          <Route path="reliability" element={<ReliabilityPage />} />
          <Route path="revenue-assurance" element={<RevenueAssurancePage />} />
          <Route path="comms" element={<CommsPage />} />
          <Route path="seo" element={<SeoSettingsPage />} />
          <Route path="growth-analytics" element={<GrowthAnalyticsV1Page />} />
          <Route path="acquisition" element={<AcquisitionPage />} />
          <Route path="growth" element={<GrowthExecutivePage />} />
          <Route path="growth/channels" element={<GrowthChannelsPage />} />
          <Route path="growth/providers" element={<GrowthProvidersPage />} />
          <Route path="growth/patients" element={<GrowthPatientsPage />} />
          <Route path="growth/attribution" element={<GrowthAttributionPage />} />
          <Route path="growth/seo" element={<GrowthSeoPage />} />
          <Route path="growth/landing-pages" element={<GrowthLandingPage />} />
          <Route path="growth/widgets" element={<GrowthWidgetsPage />} />
          <Route path="growth/templates" element={<GrowthTemplatesPage />} />
          <Route path="growth/fraud" element={<GrowthFraudPage />} />
          <Route path="growth/analytics" element={<GrowthAnalyticsPage />} />
          <Route path="growth/finance" element={<GrowthFinancePage />} />
          <Route path="growth/markets" element={<GrowthMarketsPage />} />
          <Route path="growth/markets/wizard" element={<GrowthMarketWizardPage />} />
          <Route path="growth/integrations" element={<GrowthIntegrationsPage />} />
          <Route path="growth/audit" element={<GrowthAuditPage />} />
          <Route path="growth/config" element={<GrowthConfigPage />} />
          <Route path="growth/campaigns" element={<GrowthCampaignsPage />} />
          <Route path="growth/campaigns/new" element={<GrowthCampaignWizardPage />} />
          <Route path="growth/campaigns/:id" element={<GrowthCampaignDetailPage />} />
          <Route path="growth/approvals" element={<GrowthApprovalsPage />} />
          <Route path="growth/promotions" element={<GrowthPromotionsPage />} />
          <Route path="growth/referrals" element={<GrowthReferralsPage />} />
          <Route path="growth/referrals/:id" element={<GrowthReferralReviewPage />} />
          <Route path="growth/rewards" element={<GrowthRewardsPage />} />
          <Route path="growth/rewards/finance" element={<GrowthRewardsFinancePage />} />
          <Route path="growth/rewards/lots/:id" element={<GrowthRewardLotPage />} />
          <Route path="growth/whatsapp" element={<GrowthWhatsappPage />} />
          <Route path="growth/assistant" element={<GrowthAssistantPage />} />
          <Route path="growth/lifecycle" element={<GrowthLifecyclePage />} />
          <Route path="growth/lifecycle/send-gate" element={<GrowthLifecycleSendGatePage />} />
          <Route path="growth/lifecycle/suppression" element={<GrowthLifecycleSuppressionPage />} />
          <Route path="growth/lifecycle/:key" element={<GrowthLifecycleJourneyPage />} />
          <Route path="growth/experiments" element={<GrowthExperimentsPage />} />
          <Route path="growth/attribution-models" element={<GrowthAttributionModelsPage />} />
          <Route path="growth/sponsored-promotions" element={<GrowthSponsoredPage />} />
          <Route path="growth/sponsored-promotions/:id" element={<GrowthSponsoredReviewPage />} />
          <Route path="growth/sponsored-promotions/:id/ledger" element={<GrowthSponsoredLedgerPage />} />
          <Route path="growth/cohorts" element={<GrowthCohortsPage />} />
          <Route path="growth/patient-app" element={<GrowthPatientAppPage />} />
          <Route path="growth/cross-product" element={<GrowthCrossProductPage />} />
          <Route path="growth/review-queue" element={<GrowthReviewQueuePage />} />
          <Route path="growth/onboarding" element={<GrowthOnboardingPage />} />
          <Route path="growth/automation" element={<GrowthAutomationPage />} />
          <Route path="growth/recommendations" element={<GrowthRecommendationsPage />} />
          <Route path="growth/corporate" element={<GrowthCorporatePage />} />
          <Route path="growth/corporate/accounts/:id" element={<GrowthCorporateAccountPage />} />
          <Route path="growth/loyalty" element={<GrowthLoyaltyPage />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={client}>
        <AuthProvider><StepUpProvider><TooltipProvider><EditionHead /><BrowserRouter><AppRoutes /><DeployVersionBanner /></BrowserRouter><Toaster position="top-center" /></TooltipProvider></StepUpProvider></AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
