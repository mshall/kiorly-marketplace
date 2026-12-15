// Returning patients (programme part 22): the follow-ups the server already says are open, on the home screen. Nothing is inferred here.
import { View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { Badge, Card, Row, T } from "@/components/ui";
import { useFeature } from "@/hooks/useFeature";
import { useLoops, type CareLoop } from "./api";
import { calWhen, LOOP_ROUTE } from "./logic";

export const topLoops = (loops: CareLoop[], max = 3) => [...loops].sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.dueAt.localeCompare(b.dueAt)).slice(0, max);

function List() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const q = useLoops();
  if (!q.data?.length) return null; // loading, failure and nothing-to-do all stay quiet on home; the follow-up screen reports errors
  return (
    <View style={{ gap: 10 }} testID="attention">
      <T variant="h2" accessibilityRole="header">{t("attention.title")}</T>
      {topLoops(q.data).map((l) => (
        <Card key={l.id} testID={`attention-${l.id}`} accessibilityLabel={t(`careHub.loops.kind.${l.kind}`)} style={{ gap: 4 }}
          onPress={() => router.push((l.caseId ? `/help/cases/${l.caseId}` : LOOP_ROUTE[l.kind] ?? "/care-follow-up") as never)}>
          <T weight="medium">{t(`careHub.loops.kind.${l.kind}`)}</T>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <T variant="caption" muted>{t("careHub.loops.due", { date: calWhen({ kind: "LOOP", at: l.dueAt }, i18n.language) })}</T>
            {l.overdue ? <Badge tone="warning" label={t("careHub.loops.overdue")} /> : null}
          </Row>
        </Card>
      ))}
    </View>
  );
}

/** Only when signed in and the care-hub flag is effective, so no request is made otherwise. */
export function Attention({ signedIn }: { signedIn: boolean }) {
  const hub = useFeature("kiorly.patient_care_hub");
  return signedIn && !hub.isLoading && hub.enabled ? <List /> : null;
}
