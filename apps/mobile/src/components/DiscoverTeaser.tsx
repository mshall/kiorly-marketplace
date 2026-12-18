import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useDismissCard, usePlace, useStageNav } from "@/api/stageNav";
import { Button, Card, Row, T } from "@/components/ui";

/** Home card for the stage: coming soon, waitlist, invited, or Discover open without a tab. Dismissible; the server limits how often it comes back. Nothing here sells or books. */
export function DiscoverTeaser() {
  const { t } = useTranslation();
  const router = useRouter();
  const nav = useStageNav();
  const { place } = usePlace();
  const dismiss = useDismissCard(place.market);
  const kind = nav.homeCard;
  if (!kind) return null;
  const title = kind === "WAITLIST" ? t("stage.cardWaitlistTitle") : kind === "INVITED" ? t("stage.cardInvitedTitle") : kind === "DISCOVER_OPEN" ? t("stage.cardOpenTitle") : t("stage.cardTitle");
  const body = kind === "DISCOVER_OPEN" ? t("stage.cardOpenBody") : t("stage.cardBody");
  return (
    <Card testID="discover-teaser" style={{ gap: 8 }}>
      <T variant="h2" accessibilityRole="header">{title}</T>
      <T muted>{body}</T>
      {nav.stale ? <T variant="small" muted>{t("stage.stale")}</T> : null}
      <Row gap={8}>
        <Button testID="teaser-open" small style={{ flex: 1 }} title={kind === "DISCOVER_OPEN" ? t("stage.open") : t("stage.seeMore")} onPress={() => router.push(kind === "DISCOVER_OPEN" ? "/explore" : "/coming-soon")} />
        <Button testID="teaser-dismiss" small variant="secondary" style={{ flex: 1 }} title={t("stage.notNow")} loading={dismiss.isPending} onPress={() => dismiss.mutate(kind)} />
      </Row>
    </Card>
  );
}
