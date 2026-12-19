import { Pressable } from "react-native";
import { Stack, useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { fontFamily, useTheme } from "@/theme";
import { Icon } from "@/components/Icon";

/** Every pushed screen (appointment, care-plans, doctor, lab, pharmacy, records/*, results, review, safety, settings/*, telemedicine list, waitlist, family-share, services) lives here,
 *  inside the `(tabs)` group as ONE hidden tab (button hidden), so the bottom tab bar stays visible. Route groups do not change URLs. Checkout (payment) and the telemedicine call
 *  stay full-screen on the root Stack on purpose and have their own back button. */
export default function MoreLayout() {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const router = useRouter();
  const back = () => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as never));
  const common = { headerStyle: { backgroundColor: colors.surface }, headerShadowVisible: false, animation: "slide_from_right" as const, headerLargeTitleShadowVisible: false, headerTintColor: colors.ink, headerTitleStyle: { fontFamily: fontFamily(i18n.language, "semibold"), color: colors.text }, contentStyle: { backgroundColor: colors.ground },
    // always a back button, even when a deep link / push opened the screen with no history (falls back to Home)
    headerBackVisible: false,
    headerLeft: () => (
      <Pressable onPress={back} testID="header-back" accessibilityRole="button" accessibilityLabel={t("common.back")} hitSlop={8} style={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}>
        <Icon name="back" color={colors.ink} mirror />
      </Pressable>
    ) };
  return (
    <Stack screenOptions={common}>
      <Stack.Screen name="services" options={{ title: t("services.title") }} />
      <Stack.Screen name="results" options={{ title: t("results.title") }} />
      <Stack.Screen name="doctor/[id]" options={{ title: "" }} />
      <Stack.Screen name="appointment/[id]" options={{ title: t("appointment.title") }} />
      <Stack.Screen name="review/[id]" options={{ title: t("review.submit") }} />
      <Stack.Screen name="settings/family" options={{ title: t("account.familyTitle") }} />
      <Stack.Screen name="settings/consents" options={{ title: t("account.consentsTitle") }} />
      <Stack.Screen name="settings/preferences" options={{ title: t("account.prefsTitle") }} />
      <Stack.Screen name="settings/passport" options={{ title: t("passport.title") }} />
      <Stack.Screen name="settings/sessions" options={{ title: t("account.sessionsTitle") }} />
      <Stack.Screen name="settings/delete" options={{ title: t("account.deleteTitle") }} />
      <Stack.Screen name="settings/addresses" options={{ title: t("address.title") }} />
      <Stack.Screen name="care-plans/index" options={{ title: t("carePlan.title") }} />
      <Stack.Screen name="safety/[id]" options={{ title: t("safety.title") }} />
      <Stack.Screen name="family-share/[id]" options={{ title: t("share.title") }} />
      <Stack.Screen name="coming-soon" options={{ title: t("comingSoon.title") }} />
      <Stack.Screen name="organizer" options={{ title: t("organizer.title") }} />
      <Stack.Screen name="waitlist" options={{ title: t("waitlist.title") }} />
      <Stack.Screen name="referral/index" options={{ title: t("referral.title") }} />
      <Stack.Screen name="notifications" options={{ title: t("inbox.title") }} />
      <Stack.Screen name="insurance" options={{ title: t("insurance.title") }} />
      <Stack.Screen name="urgent-care" options={{ title: t("urgent.title") }} />
      <Stack.Screen name="surgery/index" options={{ title: t("surgery.title") }} />
      <Stack.Screen name="surgery/offers" options={{ title: t("surgery.offersTitle") }} />
      <Stack.Screen name="surgery/case/[id]" options={{ title: t("surgery.caseTitle") }} />
      <Stack.Screen name="medical-travel" options={{ title: t("medicalTravel.title") }} />
      <Stack.Screen name="medical-travel-driver" options={{ title: t("medicalTravel.driver.title") }} />
      <Stack.Screen name="corporate/index" options={{ title: t("corporate.title") }} />
      <Stack.Screen name="wallet/index" options={{ title: t("dx.wallet.title") }} />
      <Stack.Screen name="wallet/[id]" options={{ title: t("dx.wallet.title") }} />
      <Stack.Screen name="lab/compare" options={{ title: t("dx.compare.title") }} />
      <Stack.Screen name="lab/orders" options={{ title: t("dx.orders.title") }} />
      <Stack.Screen name="loyalty/index" options={{ title: t("loyalty.title") }} />
      <Stack.Screen name="reliability/index" options={{ title: t("rel.title") }} />
      <Stack.Screen name="referral/rewards" options={{ title: t("referral.rewardsTitle") }} />
      <Stack.Screen name="records/[id]" options={{ title: t("records.title") }} />
      <Stack.Screen name="records/sharing" options={{ title: t("records.sharing") }} />
      <Stack.Screen name="records/follow-ups" options={{ title: t("records.followUps") }} />
      <Stack.Screen name="pharmacy/index" options={{ title: t("services.pharmacy") }} />
      <Stack.Screen name="pharmacy/cart" options={{ title: t("pharmacy.cart") }} />
      <Stack.Screen name="pharmacy/orders" options={{ title: t("pharmacy.myOrders") }} />
      <Stack.Screen name="pharmacy/order/[id]" options={{ title: t("pharmacy.orderTitle") }} />
      <Stack.Screen name="lab/index" options={{ title: t("services.lab") }} />
      <Stack.Screen name="lab/bookings" options={{ title: t("lab.myBookings") }} />
      <Stack.Screen name="lab/booking/[id]" options={{ title: t("lab.bookingTitle") }} />
      {/* plain title: on iOS 27 the large title covered the first ~270pt of this screen (hint, referral-only banner, My results) */}
      <Stack.Screen name="imaging/index" options={{ title: t("imaging.title") }} />
      <Stack.Screen name="imaging/book/[referralId]" options={{ title: t("imaging.pickCentre") }} />
      <Stack.Screen name="dental/index" options={{ title: t("dentalCare.title") }} />
      <Stack.Screen name="care/index" options={{ title: t("care.title") }} />
      <Stack.Screen name="care/book/[product]" options={{ title: t("care.book.title") }} />
      <Stack.Screen name="care/forms/[providerId]/[templateRef]" options={{ title: t("care.forms.title") }} />
      <Stack.Screen name="care/family" options={{ title: t("care.family.title") }} />
      <Stack.Screen name="imaging/results" options={{ title: t("imaging.results.title") }} />
      <Stack.Screen name="imaging/report/[facilityId]/[reportId]" options={{ title: t("imaging.results.title") }} />
      <Stack.Screen name="dental/payment/[linkId]/[intentId]" options={{ title: t("dentalPay.title") }} />
      <Stack.Screen name="pay/methods" options={{ title: t("pay.nav") }} />
      <Stack.Screen name="pay/[id]" options={{ title: t("pay.title") }} />
      <Stack.Screen name="care-follow-up/index" options={{ title: t("careHub.title") }} />
      <Stack.Screen name="help/cases/index" options={{ title: t("careHub.cases.title") }} />
      <Stack.Screen name="help/cases/[id]" options={{ title: t("careHub.cases.title") }} />
      <Stack.Screen name="telemedicine/index" options={{ title: t("services.telemedicine") }} />
    </Stack>
  );
}
