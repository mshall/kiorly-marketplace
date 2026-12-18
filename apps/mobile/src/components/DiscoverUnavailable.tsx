import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import type { Reason } from "@/lib/stageNav";
import { Button, Stack, T } from "@/components/ui";

/** Shown where Discover would be when it is not open: says why and offers a safe way back. It never resets a payment or draft (those live outside the tabs). */
export function DiscoverUnavailable({ reason }: { reason: Reason | null }) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Stack style={{ padding: 20 }} gap={12}>
      <T variant="h2" accessibilityRole="header">{t("stage.unavailableTitle")}</T>
      <T muted>{t(`stage.reason.${reason ?? "NOT_OFFERED"}`)}</T>
      <Button testID="discover-back-home" title={t("stage.backHome")} onPress={() => router.replace("/")} />
      <Button testID="discover-back-appointments" variant="secondary" title={t("stage.backAppointments")} onPress={() => router.push("/appointments")} />
      <Button testID="discover-services" variant="secondary" title={t("stage.services")} onPress={() => router.push("/services")} />
      {reason === "COMING_SOON" || reason === "WAITLIST" ? <Button testID="discover-coming-soon" variant="secondary" title={t("stage.seeMore")} onPress={() => router.push("/coming-soon")} /> : null}
    </Stack>
  );
}
