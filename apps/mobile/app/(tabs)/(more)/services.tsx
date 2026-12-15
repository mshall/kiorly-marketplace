import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useFeature } from "@/hooks/useFeature";
import { ServiceCards, WhatsAppCard } from "@/components/ServiceCards";
import { Card, Screen, T } from "@/components/ui";
import { whatsappNumber } from "@/lib/services";

/** Parity with web ServicesPage: Telemedicine, Pharmacy, Lab, Safety, Reminders (availability from the feature-flag API) plus WhatsApp booking. */
export default function ServicesScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const travel = useFeature("kiorly.surgical_travel");
  const surgery = useFeature("kiorly.surgical_care");
  return (
    <Screen testID="services" style={{ gap: 12 }}>
      <T muted>{t("services.intro")}</T>
      <ServiceCards />
      {travel.enabled ? <Card testID="svc-medical-travel" onPress={() => router.push("/medical-travel" as never)} accessibilityLabel={t("medicalTravel.title")}><T variant="h2">{t("medicalTravel.title")}</T></Card> : null}
      {surgery.enabled ? <Card testID="svc-surgery" onPress={() => router.push("/surgery" as never)} accessibilityLabel={t("surgery.title")}><T variant="h2">{t("surgery.title")}</T></Card> : null}
      <Card testID="svc-urgent" onPress={() => router.push("/urgent-care" as never)} accessibilityLabel={t("urgent.title")}><T variant="h2">{t("urgent.title")}</T></Card>
      <WhatsAppCard number={whatsappNumber()} />
    </Screen>
  );
}
