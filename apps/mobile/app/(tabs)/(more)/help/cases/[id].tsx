import { useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { FlagScreen, RequireAuth } from "@/components/feature";
import { ErrorState, LoadingState } from "@/components/states";
import { Button, Card, Field, Row, Screen, T } from "@/components/ui";
import { formatDay, formatTime } from "@/lib/format";
import { useCase, useCaseActions } from "@/modules/care-hub/api";
import { CaseStatus } from "@/modules/care-hub/CaseStatus";

function Body() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const q = useCase(id);
  const { comment, verify } = useCaseActions();
  const [note, setNote] = useState("");
  if (q.isLoading) return <LoadingState />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const c = q.data;
  return (
    <Screen testID="help-case" style={{ gap: 12 }}>
      <Card style={{ gap: 8 }}>
        <T variant="h2" accessibilityRole="header">{t(`careHub.cases.cat.${c.category}`, { defaultValue: t("careHub.cases.cat.OTHER") })}</T>
        <T variant="caption" muted>{t("careHub.cases.reference", { id: c.id })}</T>
        <CaseStatus c={c} />
        <T>{c.summary}</T>
        {c.outcome ? <View style={{ gap: 2 }}><T weight="semibold">{t("careHub.cases.outcome")}</T><T>{c.outcome}</T></View> : null}
      </Card>
      {c.status === "RESOLVED" ? (
        <Card style={{ gap: 8 }}>
          <T weight="medium">{t("careHub.cases.ask")}</T>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <Button testID="case-confirm" title={t("careHub.cases.confirm")} loading={verify.isPending} onPress={() => verify.mutate({ id, confirmed: true })} />
            <Button testID="case-reopen" variant="secondary" title={t("careHub.cases.reopen")} disabled={verify.isPending} onPress={() => verify.mutate({ id, confirmed: false })} />
          </Row>
          {verify.error ? <ErrorState error={verify.error} /> : null}
        </Card>
      ) : null}
      <Card style={{ gap: 8 }}>
        <T variant="h2" accessibilityRole="header">{t("careHub.cases.history")}</T>
        {c.events.map((e, i) => (
          <View key={i} style={{ gap: 2 }}>
            <T variant="small" weight="medium">{t(`careHub.cases.event.${e.type}`, { defaultValue: e.type })}</T>
            <T variant="caption" muted>{formatDay(e.at, i18n.language)} · {formatTime(e.at, i18n.language)}</T>
            {e.note ? <T variant="small">{e.note}</T> : null}
          </View>
        ))}
      </Card>
      {c.status !== "VERIFIED" ? (
        <Card style={{ gap: 8 }}>
          <Field testID="case-note" label={t("careHub.cases.comment")} value={note} onChangeText={setNote} maxLength={2000} multiline style={{ minHeight: 80 }} />
          {comment.error ? <ErrorState error={comment.error} /> : null}
          <Button testID="case-note-send" variant="secondary" title={t("careHub.cases.commentSend")} loading={comment.isPending} disabled={!note.trim()} onPress={() => comment.mutate({ id, note: note.trim() }, { onSuccess: () => setNote("") })} />
        </Card>
      ) : null}
    </Screen>
  );
}

export default function HelpCase() { return <RequireAuth><FlagScreen flag="kiorly.resolution_center"><Body /></FlagScreen></RequireAuth>; }
