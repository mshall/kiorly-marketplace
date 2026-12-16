import { useRef, useState } from "react";
import { useRouter } from "expo-router";
import * as Crypto from "expo-crypto";
import { useTranslation } from "react-i18next";
import { FlagScreen, RequireAuth } from "@/components/feature";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Banner, Button, Card, Chip, Field, Row, Screen, T } from "@/components/ui";
import { useCaseActions, useCases } from "@/modules/care-hub/api";
import { CaseStatus } from "@/modules/care-hub/CaseStatus";

export const CATEGORIES = ["BOOKING_PROBLEM", "PROVIDER_SERVICE", "ORDER_OR_DELIVERY", "CARE_SAFETY", "WRONG_OR_MISSING_RESULT", "PRIVACY", "ACCOUNT_SECURITY", "WRONG_IDENTITY", "PAYMENT_OR_REFUND", "OTHER"];

function Body() {
  const { t } = useTranslation();
  const router = useRouter();
  const list = useCases();
  const { open } = useCaseActions();
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [summary, setSummary] = useState("");
  const [short, setShort] = useState(false);
  const key = useRef(Crypto.randomUUID()); // one key per report: a double tap or a retry never opens two cases
  const submit = () => {
    if (summary.trim().length < 10) { setShort(true); return; }
    setShort(false);
    open.mutate({ category, summary: summary.trim(), requestKey: key.current }, { onSuccess: () => { setSummary(""); key.current = Crypto.randomUUID(); } });
  };
  return (
    <Screen testID="help-cases" style={{ gap: 12 }}>
      <T muted>{t("careHub.cases.hint")}</T>
      <Card style={{ gap: 10 }}>
        <T variant="h2" accessibilityRole="header">{t("careHub.cases.new")}</T>
        <T variant="label">{t("careHub.cases.category")}</T>
        <Row gap={8} style={{ flexWrap: "wrap" }}>{CATEGORIES.map((c) => <Chip key={c} testID={`cat-${c}`} label={t(`careHub.cases.cat.${c}`)} selected={category === c} onPress={() => setCategory(c)} />)}</Row>
        <Field testID="case-summary" label={t("careHub.cases.summary")} value={summary} onChangeText={setSummary} maxLength={2000} multiline style={{ minHeight: 100 }} />
        <T variant="caption" muted>{t("careHub.cases.summaryHint")}</T>
        {short ? <Banner testID="case-short" tone="danger" body={t("careHub.cases.tooShort")} /> : null}
        {open.error ? <Banner tone="danger" body={t("careHub.cases.failed")} /> : null}
        {open.data?.emergency ? <Banner testID="case-emergency" tone="danger" body={t("careHub.emergency", { number: "123" })} /> : null}
        <Button testID="case-send" title={t("careHub.cases.send")} loading={open.isPending} onPress={submit} />
      </Card>
      {list.isLoading ? <LoadingState /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? <EmptyState title={t("careHub.cases.empty")} /> : list.data.map((c) => (
        <Card key={c.id} testID="case-row" onPress={() => router.push(`/help/cases/${c.id}` as never)} accessibilityLabel={`${t(`careHub.cases.cat.${c.category}`, { defaultValue: t("careHub.cases.cat.OTHER") })}, ${t(`careHub.cases.status.${c.status}`)}`} style={{ gap: 6 }}>
          <T weight="semibold">{t(`careHub.cases.cat.${c.category}`, { defaultValue: t("careHub.cases.cat.OTHER") })}</T>
          <T variant="small" numberOfLines={2}>{c.summary}</T>
          <CaseStatus c={c} />
        </Card>
      ))}
    </Screen>
  );
}

export default function HelpCases() { return <RequireAuth><FlagScreen flag="kiorly.resolution_center"><Body /></FlagScreen></RequireAuth>; }
