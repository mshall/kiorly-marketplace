import { useState } from "react";
import { useBlockLanguageSwitch } from "@/hooks/useBlockLanguageSwitch";
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/errors";
import { RequireAuth } from "@/components/feature";
import { ErrorState, LoadingState, UnavailableState } from "@/components/states";
import { Badge, Banner, Button, Card, Chip, Row, Screen, T } from "@/components/ui";
import { formatDayLong } from "@/lib/format";
import ActionView from "@/modules/pay/ActionView";
import { fulfilmentDecision } from "@/modules/pay/contract";
import { formatMinor } from "@/modules/pay/money";
import { isFeatureOff, payErrorKey, useConfirmPayment, usePayment, usePayMethods } from "@/modules/pay/api";

const ICON: Record<string, "card" | "scan" | "file" | "phone"> = { card: "card", wallet: "phone", qr: "scan", cash_reference: "file", bank_transfer: "file", offline_cash: "file" };

/**
 * One payment (Kiorly Pay, WS5): choose a way to pay from what the capability registry allows now, render the standard checkout action, and show the
 * state only as the server reports it (polling with backoff until the signed result). Refunds of this payment are listed with their status.
 */
function Body() {
  const { t, i18n } = useTranslation(); const lang = i18n.language;
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const q = usePayment(id); const p = q.data;
  const needsMethod = !!p && p.orchestrated && p.state === "REQUIRES_METHOD";
  const methods = usePayMethods(id, needsMethod);
  const confirm = useConfirmPayment(id);
  const [choice, setChoice] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  if (q.isLoading) return <LoadingState />;
  if (isFeatureOff(q.error)) return <Screen testID="pay-payment"><UnavailableState featureKey="KX_PAY_ORCHESTRATION" scope="GATE" /></Screen>;
  if (q.error || !p) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = fulfilmentDecision({ status: p.state });
  const pay = () => { if (!choice) return; setErr(null); confirm.mutate(choice, { onError: (e) => setErr(t(`pay.err.${payErrorKey(e instanceof ApiError ? e.code : null)}`)) }); };
  const label = (fam: string) => t(`pay.family.${fam}`, { defaultValue: fam });
  return (
    <Screen testID="pay-payment" style={{ gap: 12 }} footer={needsMethod ? <Button testID="pay-start" icon="lock" disabled={!choice} loading={confirm.isPending} title={t("pay.payNow")} onPress={pay} /> : undefined}>
      <Card style={{ gap: 6 }} testID="pay-intent">
        <Row style={{ justifyContent: "space-between" }}><T variant="h2" testID="pay-intent-amount">{formatMinor(p.amount.amountMinor, p.amount.currency, lang)}</T><Badge testID="pay-intent-status" tone={d === "FULFIL" ? "success" : d === "DO_NOT_FULFIL" ? "danger" : "ocean"} label={t(`pay.status.${p.state}`, { defaultValue: t("pay.status.PROCESSING") })} /></Row>
        <T variant="small" muted>{t(`pay.subject.${p.subject.kind}`, { defaultValue: t("pay.subject.OTHER") })} · {formatDayLong(p.createdAt, lang)}</T>
        {d === "FULFIL" ? <Banner tone="success" testID="pay-done" body={t("pay.done")} /> : d === "DO_NOT_FULFIL" && p.state !== "REFUNDED" ? <Banner tone="danger" testID="pay-failed" body={t("pay.failed")} /> : null}
      </Card>
      {err ? <Banner tone="warning" body={err} testID="pay-error" /> : null}
      {needsMethod ? (<>
        <T variant="label" muted>{t("pay.methodsTitle")}</T>
        {methods.isLoading ? <LoadingState /> : methods.error ? <ErrorState error={methods.error} onRetry={() => void methods.refetch()} /> : !methods.data?.methods.length ? <Card><T testID="pay-no-methods">{t("pay.err.NO_METHOD_AVAILABLE")}</T></Card> : (
          <View style={{ gap: 8 }}>{methods.data.methods.map((m) => <Chip key={m.method} testID={`pay-method-${m.method}`} icon={ICON[m.method] ?? "card"} selected={choice === m.method} label={label(m.method)} onPress={() => setChoice(m.method)} />)}</View>)}
        <T variant="caption" muted>{t("pay.secureNote")}</T>
      </>) : d === "WAIT" ? <ActionView action={p.nextAction} onReturn={() => void q.refetch()} onChooseAnother={() => void q.refetch()} /> : null}
      {p.refunds.length ? (<>
        <T variant="h2" accessibilityRole="header">{t("pay.refundsTitle")}</T>
        {p.refunds.map((r) => (
          <Card key={r.id} style={{ gap: 4 }} testID={`pay-refund-${r.id}`}>
            <Row style={{ justifyContent: "space-between" }}><T weight="semibold">{formatMinor(r.amountMinor, r.currency, lang)}</T><Badge tone={r.status === "SUCCEEDED" ? "success" : r.status === "FAILED" ? "danger" : "warning"} label={t(`pay.refund.${r.status}`, { defaultValue: t("pay.refund.PENDING") })} /></Row>
            <T variant="small" muted>{formatDayLong(r.settledAt ?? r.requestedAt, lang)}</T>
            {r.status !== "SUCCEEDED" && r.status !== "FAILED" ? <T variant="small" muted>{t("pay.refund.pendingHint")}</T> : null}
          </Card>))}
      </>) : null}
    </Screen>
  );
}
export default function PaymentScreen() { useBlockLanguageSwitch(true, "payment"); return <RequireAuth><Body /></RequireAuth>; }
