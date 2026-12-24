import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { LangBrowserRouter, LangSupportSync } from "@/i18n/LangRouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
const Toaster = lazy(() => import("@/components/ui/sonner").then((m) => ({ default: m.Toaster }))); // nothing toasts before the first paint
import { AuthProvider, useAuth } from "@/auth/AuthProvider";
import { RequireAuth } from "@/auth/RequireAuth";
import { PatientProvider } from "@/hooks/usePatient";
import { AppLayout } from "@/components/AppLayout";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { LoadingState } from "@/components/states";
import { ApiError } from "@/api/errors";
import { LandingTouch } from "@/components/consent/LandingTouch";
const ConsentBanner = lazy(() => import("@/components/consent/ConsentBanner").then((m) => ({ default: m.ConsentBanner }))); // shown after the page, never part of the first paint
import { GrowthPageViews } from "@/components/growth/GrowthPageViews";
import { DeployVersionBanner } from "@/components/DeployVersionBanner";
import { DeploymentModeBanner } from "@/components/DeploymentModeBanner";

// every page is its own chunk (3 Dec 2026, phone LCP): the first screen downloads only its own page, not the landing, home and search pages as well
const LandingPage = lazy(() => import("@/pages/LandingPage"));
const HomePage = lazy(() => import("@/pages/HomePage"));
const MyCarePage = lazy(() => import("@/pages/MyCarePage"));
const HelpCasesPage = lazy(() => import("@/pages/HelpCasesPage"));
const ResultsPage = lazy(() => import("@/pages/ResultsPage"));
const DoctorProfilePage = lazy(() => import("@/pages/DoctorProfilePage"));
const InfoPage = lazy(() => import("@/info/InfoPage")); // patient information pages (Landing V3)
const NotFoundPage = lazy(() => import("@/pages/NotFoundPage"));
const AuthCallbackPage = lazy(() => import("@/pages/AuthCallbackPage"));
const EntryPage = lazy(() => import("@/pages/EntryPage"));
const WelcomePage = lazy(() => import("@/pages/WelcomePage"));
const VisitStatusPage = lazy(() => import("@/pages/VisitStatusPage"));
const CheckoutPage = lazy(() => import("@/pages/CheckoutPage"));
const AppointmentsPage = lazy(() => import("@/pages/AppointmentsPage"));
const AppointmentPage = lazy(() => import("@/pages/AppointmentPage"));
const ReviewPage = lazy(() => import("@/pages/ReviewPage"));
const WaitlistPage = lazy(() => import("@/pages/WaitlistPage"));
const RecordsPage = lazy(() => import("@/pages/RecordsPage"));
const OrganizerPage = lazy(() => import("@/features/patient-organizer/OrganizerPage"));
const RecordDetailPage = lazy(() => import("@/pages/RecordDetailPage"));
// Health Twin 3D (shared engine E51). Off unless the kx-test build has the private engine package (see vite.config.ts).
const HealthTwinPage = import.meta.env.VITE_HEALTH_TWIN === "1" ? lazy(() => import("virtual:health-twin-page")) : null;
// Health workspace around the same route. Off unless the build sets VITE_HEALTH_TWIN_WORKSPACE=1.
const HealthWorkspacePage = import.meta.env.VITE_HEALTH_TWIN_WORKSPACE === "1" ? lazy(() => import("@/features/health-workspace/HealthWorkspacePage")) : null;
// Professional operating system (identity waves 4 and 5), flags kiorly.professional_workspace / _profiles.
const ProHomePage = lazy(() => import("@/features/professional/ProHomePage"));
const ProCalendarPage = lazy(() => import("@/features/professional/ProCalendarPage"));
const ProSurgeonPage = lazy(() => import("@/features/professional/ProSurgeonPage"));
const ProFinancePage = lazy(() => import("@/features/professional/ProFinancePage"));
const ProProfilePage = lazy(() => import("@/features/professional/ProProfilePage"));
const ProOrganizationPage = lazy(() => import("@/features/professional/ProOrganizationPage"));
const ProLegalPage = lazy(() => import("@/features/professional/ProLegalPage"));
const ProAgencyReviewsPage = lazy(() => import("@/features/professional/ProAgencyReviewsPage"));
const WebsiteDomainsPage = lazy(() => import("@/features/website-domains/WebsiteDomainsPage"));
const MyWebsitePage = lazy(() => import("@/features/my-website/MyWebsitePage"));
const SiteRequestsPage = lazy(() => import("@/features/site-requests/SiteRequestsPage"));
const SiteHandoffPage = lazy(() => import("@/features/patient-site-requests/SiteHandoffPage"));
const MySiteRequestsPage = lazy(() => import("@/features/patient-site-requests/MySiteRequestsPage"));
const ProfessionalsPage = lazy(() => import("@/features/professional/ProfessionalsPage"));
// Identity relationships, credentials and claims (flag kiorly.identity_relationships)
const IdentityPage = lazy(() => import("@/features/identity/IdentityPage"));
const IdentityOpsPage = lazy(() => import("@/features/identity/IdentityOpsPage"));
const ServicesPage = lazy(() => import("@/pages/ServicesPage"));
const PharmacyPage = lazy(() => import("@/pages/PharmacyPage"));
const PharmacyOrdersPage = lazy(() => import("@/pages/PharmacyOrdersPage").then((m) => ({ default: m.PharmacyOrdersPage })));
const PharmacyOrderPage = lazy(() => import("@/pages/PharmacyOrdersPage"));
const LabPage = lazy(() => import("@/pages/LabPage"));
const LabBookingsPage = lazy(() => import("@/pages/LabBookingsPage").then((m) => ({ default: m.LabBookingsPage })));
const LabBookingPage = lazy(() => import("@/pages/LabBookingsPage"));
const ImagingPage = lazy(() => import("@/pages/ImagingPage")); // imaging and dental on the web, as in the app (3 Dec 2026)
const ImagingBookPage = lazy(() => import("@/pages/ImagingBookPage"));
const DentalCarePage = lazy(() => import("@/pages/DentalCarePage"));
const FamilyHubPage = lazy(() => import("@/features/family-hub/FamilyHubPage")); // V7-D Family Health Hub (kiorly.family_hub)
const CareHubPage = lazy(() => import("@/pages/CareHubPage")); // wave 2 wc-patient: Dental, Imaging, Home nursing, Physio (book, forms, plans, exercises, family)
const InsuranceProfilePage = lazy(() => import("@/pages/InsuranceProfilePage")); // E34 patient insurance profile (flag OFF)
const CareBookPage = lazy(() => import("@/pages/CareBookPage"));
const CareFormPage = lazy(() => import("@/pages/CareFormPage"));
const CareFamilyPage = lazy(() => import("@/pages/CareFamilyPage"));
const SurveyPage = lazy(() => import("@/pages/SurveyPage")); // contracts 1.63.0: shared survey page (public, signed link)
const RateServicePage = lazy(() => import("@/pages/RateServicePage")); // contracts 1.64.0: the one review form (patient feedback engine)
const ProviderReviewsPage = lazy(() => import("@/pages/ProviderReviewsPage")); // contracts 1.64.0: public reviews profile of any provider type
const ApplyPage = lazy(() => import("@/features/provider-application/ApplyPage")); // OB-14 self-service applicant portal
const ApplyAssistPage = lazy(() => import("@/features/provider-application/AssistPage")); // OB-14 assisted onboarding (Kiorly support)
const PaymentPage = lazy(() => import("@/pages/PaymentPage")); // Kiorly Pay patient side (WS5, KX_PAY_ORCHESTRATION)
const AccountPaymentsPage = lazy(() => import("@/pages/AccountPaymentsPage"));
const LabComparePage = lazy(() => import("@/pages/diagnostics/LabComparePage"));
const LabOrdersPage = lazy(() => import("@/pages/diagnostics/LabOrdersPage"));
const WalletPage = lazy(() => import("@/pages/diagnostics/WalletPage"));
const WalletReportPage = lazy(() => import("@/pages/diagnostics/WalletReportPage"));
const SharedWalletPage = lazy(() => import("@/pages/diagnostics/SharedWalletPage"));
const TelemedicinePage = lazy(() => import("@/pages/TelemedicinePage"));
const TeleSessionPage = lazy(() => import("@/pages/TeleSessionPage"));
const TeleRoomPage = lazy(() => import("@/pages/TeleSessionPage").then((m) => ({ default: m.TeleRoomPage })));
const AddressesPage = lazy(() => import("@/pages/AddressesPage"));
const ReliabilityPage = lazy(() => import("@/pages/ReliabilityPage"));
const CarePlansPage = lazy(() => import("@/pages/CarePlansPage"));
const AccountPage = lazy(() => import("@/pages/AccountPage"));
const PassportPage = lazy(() => import("@/pages/PassportPage")); // Kiorly Digital Health Passport
const NotificationsPage = lazy(() => import("@/pages/NotificationsPage"));
const PreferencesPage = lazy(() => import("@/pages/PreferencesPage")); // GRW-P1-I preference centre
const ReferralPage = lazy(() => import("@/pages/referral/ReferralPage")); // GRW-P2-B3
const MyRewards = lazy(() => import("@/pages/referral/MyRewards"));
const InviteLanding = lazy(() => import("@/pages/referral/InviteLanding"));
const ActivationLandingPage = lazy(() => import("@/pages/ActivationLandingPage")); // ADR-110 patient marketplace activation
const SurgicalCarePage = lazy(() => import("@/pages/SurgicalCarePage")); // Surgical Care & Medical Travel (flags OFF)
const SurgicalCasePage = lazy(() => import("@/pages/SurgicalCasePage"));
const SurgicalOpsPage = lazy(() => import("@/pages/SurgicalOpsPage"));
const SurgicalHospitalPortalPage = lazy(() => import("@/pages/SurgicalHospitalPortalPage"));
const SurgicalTravelPortalPage = lazy(() => import("@/pages/SurgicalTravelPortalPage"));
const SurgicalDiscoveryPage = lazy(() => import("@/pages/medical-travel/DiscoveryPage")); // Surgical V2 waves 2, 3, 5 (flags OFF)
const RevenuePartnerPage = lazy(() => import("@/pages/RevenuePartnerPage"));
const MedicalTravelPage = lazy(() => import("@/pages/medical-travel/PackagesPage"));
const AgencyPortalPage = lazy(() => import("@/pages/medical-travel/AgencyPortalPage"));
const MedicalTravelPortalPage = lazy(() => import("@/pages/medical-travel/PortalPage"));
const MedicalTravelReviewPage = lazy(() => import("@/pages/medical-travel/ReviewPage"));
const CorporateRedeem = lazy(() => import("@/pages/corporate/RedeemCode")); // GRW-P4-C
const LoyaltyHome = lazy(() => import("@/pages/loyalty/LoyaltyHome")); // GRW-P4-D

export const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      },
    },
  });

function Root() {
  const { status } = useAuth();
  if (status === "loading") return <LoadingState />;
  return status === "signedIn" ? <HomePage /> : <LandingPage />;
}

const guard = (el: React.JSX.Element) => <RequireAuth>{el}</RequireAuth>;

/** /passport is the protected screen. A signed-out visitor is sent to the ONE public explanation (/health-passport), whose button goes through sign-in and returns here: no context-free login wall, no second explanation page. */
function PassportRoute() {
  const { status } = useAuth();
  return status === "signedOut" ? <Navigate to="/health-passport" replace /> : guard(<PassportPage />);
}

/** /services is the signed-in service hub. A signed-out visitor reads the ONE public explanation (/discover), so the two never compete as the same page. */
function ServicesRoute() {
  const { status } = useAuth();
  return status === "signedOut" ? <Navigate to="/discover" replace /> : <ServicesPage />;
}

/** A service address shared by the public page and the app screen: a signed-out visitor reads about the service, a signed-in one uses it. */
function PublicOr({ slug, children }: { slug: string; children: React.JSX.Element }) {
  const { status } = useAuth();
  return status === "signedOut" ? <InfoPage slug={slug} /> : guard(children);
}

export function AppRoutes() {
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/visit-status/:token" element={<VisitStatusPage />} />
        <Route element={<AppLayout />}>
          <Route index element={<Root />} />
          <Route path="signin" element={<EntryPage key="signin" initial="signin" />} />
          <Route path="join" element={<EntryPage key="join" initial="register" />} />
          <Route path="welcome" element={guard(<WelcomePage />)} />
          <Route path="search" element={<ResultsPage />} />
          <Route path="doctors/:id" element={<DoctorProfilePage />} />
          <Route path="checkout/:bookingId" element={guard(<CheckoutPage />)} />
          <Route path="appointments" element={guard(<AppointmentsPage />)} />
          <Route path="appointments/:id" element={guard(<AppointmentPage />)} />
          <Route path="appointments/:id/review" element={guard(<ReviewPage />)} />
          <Route path="services" element={<ServicesRoute />} />
          <Route path="waitlist" element={guard(<WaitlistPage />)} />
          <Route path="records" element={guard(<RecordsPage />)} />
          <Route path="organizer" element={guard(<OrganizerPage />)} />
          {(HealthWorkspacePage || HealthTwinPage) && (
            <Route path="records/health-twin" element={guard(HealthWorkspacePage ? <HealthWorkspacePage Body={HealthTwinPage} /> : HealthTwinPage ? <HealthTwinPage /> : <></>)} />
          )}
          <Route path="records/:id" element={guard(<RecordDetailPage />)} />
          <Route path="pharmacy" element={<PublicOr slug="pharmacy"><PharmacyPage /></PublicOr>} />
          <Route path="pharmacy/orders" element={guard(<PharmacyOrdersPage />)} />
          <Route path="pharmacy/orders/:id" element={guard(<PharmacyOrderPage />)} />
          <Route path="lab" element={guard(<LabPage />)} />
          <Route path="lab/compare" element={guard(<LabComparePage />)} />
          <Route path="lab/orders" element={guard(<LabOrdersPage />)} />
          <Route path="wallet" element={guard(<WalletPage />)} />
          <Route path="wallet/shared/:token" element={<SharedWalletPage />} />
          <Route path="wallet/:id" element={guard(<WalletReportPage />)} />
          <Route path="lab/bookings" element={guard(<LabBookingsPage />)} />
          <Route path="lab/bookings/:id" element={guard(<LabBookingPage />)} />
          <Route path="imaging" element={guard(<ImagingPage />)} />
          <Route path="imaging/book/:referralId" element={guard(<ImagingBookPage />)} />
          <Route path="dental" element={<PublicOr slug="dental"><DentalCarePage /></PublicOr>} />
          <Route path="care" element={guard(<CareHubPage />)} />
          <Route path="care/book/:product" element={guard(<CareBookPage />)} />
          <Route path="care/forms/:providerId/:templateRef" element={guard(<CareFormPage />)} />
          <Route path="care/family" element={guard(<CareFamilyPage />)} />
          <Route path="care/family-hub" element={guard(<FamilyHubPage />)} />
          <Route path="account/insurance" element={guard(<InsuranceProfilePage />)} />
          <Route path="survey/:token" element={<SurveyPage />} />
          <Route path="review/:token" element={<RateServicePage />} />
          <Route path="rate/:kind/:id" element={guard(<RateServicePage />)} />
          <Route path="providers/:type/:ref" element={<ProviderReviewsPage />} />
          <Route path="apply" element={<ApplyPage />} />
          <Route path="apply/assist" element={guard(<ApplyAssistPage />)} />
          <Route path="payments/:id" element={guard(<PaymentPage />)} />
          <Route path="account/payments" element={guard(<AccountPaymentsPage />)} />
          <Route path="telemedicine" element={<PublicOr slug="telemedicine"><TelemedicinePage /></PublicOr>} />
          <Route path="telemedicine/:id" element={guard(<TeleSessionPage />)} />
          <Route path="telemedicine/:id/room" element={guard(<TeleRoomPage />)} />
          <Route path="account" element={guard(<AccountPage />)} />
          <Route path="passport" element={<PassportRoute />} />
          <Route path="notifications" element={guard(<NotificationsPage />)} />
          <Route path="h/:ref" element={<SiteHandoffPage />} />
          <Route path="my-site-requests" element={guard(<MySiteRequestsPage />)} />
          <Route path="preferences" element={<PreferencesPage />} />
          <Route path=":cc/preferences" element={<PreferencesPage />} />
          <Route path="referral" element={guard(<ReferralPage />)} />
          <Route path="referral/rewards" element={guard(<MyRewards />)} />
          <Route path="corporate" element={guard(<CorporateRedeem />)} /> {/* GRW-P4-C */}
          <Route path="loyalty" element={guard(<LoyaltyHome />)} /> {/* GRW-P4-D */}
          <Route path="invite/:code" element={<InviteLanding />} />
          <Route path=":cc/invite/:code" element={<InviteLanding />} />
          <Route path="activate/:token" element={<ActivationLandingPage />} />
          <Route path=":cc/activate/:token" element={<ActivationLandingPage />} />
          <Route path="account/addresses" element={guard(<AddressesPage />)} />
          <Route path="my-care" element={guard(<MyCarePage />)} />
          <Route path="help/cases" element={guard(<HelpCasesPage />)} />
          <Route path="help/cases/:id" element={guard(<HelpCasesPage />)} />
          <Route path="account/reliability" element={guard(<ReliabilityPage />)} />
          <Route path="care-plans" element={guard(<CarePlansPage />)} />
          <Route path="surgical-care" element={guard(<SurgicalCarePage />)} />
          <Route path="surgical-care/cases/:id" element={guard(<SurgicalCasePage />)} />
          <Route path="surgical-care/ops" element={guard(<SurgicalOpsPage />)} />
          <Route path="surgical-care/partners/hospital" element={guard(<SurgicalHospitalPortalPage />)} />
          <Route path="surgical-care/partners/travel" element={guard(<SurgicalTravelPortalPage />)} />
          <Route path="surgical-care/partners/revenue" element={guard(<RevenuePartnerPage />)} />
          <Route path="surgical-care/discover" element={guard(<SurgicalDiscoveryPage />)} />
          <Route path="medical-travel" element={guard(<MedicalTravelPage />)} />
          <Route path="medical-travel/agency" element={guard(<AgencyPortalPage />)} />
          <Route path="medical-travel/p/:slug" element={<MedicalTravelPortalPage />} />
          <Route path="medical-travel/review" element={guard(<MedicalTravelReviewPage />)} />
          <Route path="pro" element={guard(<ProHomePage />)} />
          <Route path="pro/calendar" element={guard(<ProCalendarPage />)} />
          <Route path="pro/surgeon" element={guard(<ProSurgeonPage />)} />
          <Route path="pro/finance" element={guard(<ProFinancePage />)} />
          <Route path="pro/profile" element={guard(<ProProfilePage />)} />
          <Route path="pro/website" element={guard(<WebsiteDomainsPage />)} />
          <Route path="pro/my-website" element={guard(<MyWebsitePage />)} />
          <Route path="pro/site-requests" element={guard(<SiteRequestsPage />)} />
          <Route path="pro/organizations/:ref" element={guard(<ProOrganizationPage />)} />
          <Route path="identity" element={guard(<IdentityPage />)} />
          <Route path="identity/ops" element={guard(<IdentityOpsPage />)} />
          <Route path="pro/legal/:id" element={guard(<ProLegalPage />)} />
          <Route path="pro/agencies/:id" element={guard(<ProAgencyReviewsPage />)} />
          <Route path="professionals" element={<ProfessionalsPage />} />
          <Route path="professionals/:id" element={<ProfessionalsPage />} />
          <Route path="discover" element={<InfoPage slug="discover" />} />
          <Route path="doctors" element={<InfoPage slug="doctors" />} />
          <Route path="specialties" element={<InfoPage slug="specialties" />} />
          <Route path="anatomy" element={<InfoPage slug="anatomy" />} />
          <Route path="clinics" element={<InfoPage slug="clinics" />} />
          <Route path="laboratory" element={<InfoPage slug="laboratory" />} />
          <Route path="radiology" element={<InfoPage slug="radiology" />} />
          <Route path="nursing" element={<InfoPage slug="nursing" />} />
          <Route path="physiotherapy" element={<InfoPage slug="physiotherapy" />} />
          <Route path="surgery" element={<InfoPage slug="surgery" />} />
          <Route path="medical-tourism" element={<InfoPage slug="medical-tourism" />} />
          <Route path="health-passport" element={<InfoPage slug="health-passport" />} />
          <Route path="family" element={<InfoPage slug="family" />} />
          <Route path="insurance" element={<InfoPage slug="insurance" />} />
          <Route path="payments" element={<InfoPage slug="payments" />} />
          <Route path="assistant" element={<InfoPage slug="assistant" />} />
          <Route path="download" element={<InfoPage slug="download" />} />
          <Route path="help" element={<InfoPage slug="help" />} />
          <Route path="about" element={<InfoPage slug="about" />} />
          <Route path="contact" element={<InfoPage slug="contact" />} />
          <Route path="privacy" element={<InfoPage slug="privacy" />} />
          <Route path="terms" element={<InfoPage slug="terms" />} />
          <Route path="support" element={<InfoPage slug="support" />} />
          <Route path="complaints" element={<InfoPage slug="complaints" />} />
          <Route path="refunds" element={<InfoPage slug="refunds" />} />
          <Route path="data-access" element={<InfoPage slug="data-access" />} />
          <Route path="status" element={<InfoPage slug="status" />} />
          <Route path="trust" element={<InfoPage slug="trust" />} />
          <Route path="health-vault" element={<InfoPage slug="health-vault" />} />
          <Route path="how-it-works" element={<InfoPage slug="how-it-works" />} />
          <Route path="early-access" element={<InfoPage slug="early-access" />} />
          <Route path="for-business" element={<InfoPage slug="for-business" />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

const client = makeQueryClient();

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={client}>
        <AuthProvider>
          <PatientProvider>
            <>
              <LangBrowserRouter>
                <LangSupportSync />
                <DeploymentModeBanner />
                <AppRoutes />
                <DeployVersionBanner />
                <ConsentBanner />
                <LandingTouch />
                <GrowthPageViews />
              </LangBrowserRouter>
              <Suspense fallback={null}><Toaster position="top-center" offset={76} dir="auto" /></Suspense>
            </>
          </PatientProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
