import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { FlagScreen, RequireAuth } from "@/components/feature";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge, Banner, Button, Card, Field, Row, Screen, T } from "@/components/ui";
import { westernDigits } from "@/lib/format";
import { useCareCalendar, useExpenses, useGuide, useLoops, useReminderActions, useReminders } from "@/modules/care-hub/api";
import { saveIcs } from "@/modules/care-hub/calendarFile";
import { appRoute, calWhen, isDay, LOOP_ROUTE, nextOnly, parseTimes, reminderIcs } from "@/modules/care-hub/logic";

const money = (minor: number, currency: string, lang: string) => westernDigits(new Intl.NumberFormat(lang.startsWith("ar") ? "ar-EG-u-nu-latn" : "en-EG", { style: "currency", currency }).format(minor / 100));
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());

function Section({ title, children, testID }: { title: string; children: React.ReactNode; testID: string }) {
  return <Card testID={testID} style={{ gap: 10 }}><T variant="h2" accessibilityRole="header">{title}</T>{children}</Card>;
}

function Guide() {
  const { t } = useTranslation();
  const router = useRouter();
  const [text, setText] = useState("");
  const m = useGuide();
  const r = m.data;
  const to = appRoute(r?.route);
  return (
    <Section testID="hub-guide" title={t("careHub.guide.title")}>
      <Field testID="hub-guide-text" label={t("careHub.guide.label")} value={text} maxLength={300} onChangeText={setText} />
      <Button testID="hub-guide-send" title={t("careHub.guide.send")} loading={m.isPending} disabled={text.trim().length < 2} onPress={() => m.mutate(text.trim())} />
      <T variant="caption" muted>{t("careHub.guide.note")}</T>
      <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
        {r?.emergency ? <Banner testID="hub-emergency" tone="danger" body={t("careHub.emergency", { number: r.emergencyNumber })} /> : null}
        {r && !r.emergency ? <T variant="small">{t(`careHub.guide.intent.${r.intent}`)}</T> : null}
        {r && !r.emergency && to ? <Button small testID="hub-guide-go" variant="secondary" title={t("careHub.guide.go")} onPress={() => router.push(to as never)} /> : null}
        {m.error ? <ErrorState error={m.error} /> : null}
      </View>
    </Section>
  );
}

function Loops() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const q = useLoops();
  return (
    <Section testID="hub-loops" title={t("careHub.loops.title")}>
      {q.isLoading ? <LoadingState /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data?.length ? <T muted>{t("careHub.loops.empty")}</T> : q.data.map((l) => (
        <View key={l.id} testID={`loop-${l.kind}`} style={{ gap: 6 }}>
          <T weight="medium">{t(`careHub.loops.kind.${l.kind}`)}</T>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <T variant="caption" muted>{t("careHub.loops.due", { date: calWhen({ kind: "LOOP", at: l.dueAt }, i18n.language) })}</T>
            {l.overdue ? <Badge tone="warning" label={t("careHub.loops.overdue")} /> : null}
          </Row>
          <Button small variant="secondary" testID={`loop-open-${l.id}`} title={t(l.caseId ? "careHub.loops.case" : "careHub.loops.open")}
            onPress={() => router.push((l.caseId ? `/help/cases/${l.caseId}` : LOOP_ROUTE[l.kind] ?? "/account") as never)} />
        </View>
      ))}
    </Section>
  );
}

function Calendar() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const q = useCareCalendar();
  const items = nextOnly(q.data?.items ?? []).slice(0, 40);
  return (
    <Section testID="hub-calendar" title={t("careHub.cal.title")}>
      {q.isLoading ? <LoadingState /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !items.length ? <T muted>{t("careHub.cal.empty")}</T> : items.map((x, i) => {
        const label = `${t(`careHub.cal.kind.${x.kind}`)}${x.title ? ` · ${x.title}` : ""}`;
        const to = appRoute(x.link);
        return (
          <Card key={`${x.at}-${i}`} testID={`cal-${x.kind}`} accessibilityLabel={`${label}, ${calWhen(x, i18n.language)}`} onPress={to && to !== "/care-follow-up" ? () => router.push(to as never) : undefined} style={{ gap: 2 }}>
            <T variant="small" weight="medium">{label}</T>
            <T variant="caption" muted>{calWhen(x, i18n.language)}</T>
          </Card>
        );
      })}
    </Section>
  );
}

function Medicines() {
  const { t } = useTranslation();
  const list = useReminders();
  const { add, stop } = useReminderActions();
  const [f, setF] = useState(() => ({ name: "", times: "09:00", startsOn: today(), endsOn: "" }));
  const [bad, setBad] = useState(false);
  const [icsFailed, setIcsFailed] = useState(false);
  const submit = () => {
    const times = parseTimes(f.times);
    if (!f.name.trim() || !times || !isDay(f.startsOn) || (f.endsOn && (!isDay(f.endsOn) || f.endsOn < f.startsOn))) { setBad(true); return; }
    setBad(false);
    add.mutate({ name: f.name.trim(), times, startsOn: f.startsOn, ...(f.endsOn ? { endsOn: f.endsOn } : {}) }, { onSuccess: () => setF((x) => ({ ...x, name: "" })), onError: () => setBad(true) });
  };
  return (
    <Section testID="hub-medicines" title={t("careHub.med.title")}>
      <T variant="caption" muted>{t("careHub.med.hint")}</T>
      {list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : null}
      {list.data && !list.data.length ? <T muted>{t("careHub.med.empty")}</T> : null}
      {list.data?.map((r) => (
        <View key={r.id} testID="med-row" style={{ gap: 6 }}>
          <T weight="medium">{r.name}</T>
          <T variant="small" muted style={{ writingDirection: "ltr" }}>{r.times.join(", ")}</T>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <Button small variant="secondary" testID={`med-ics-${r.id}`} title={t("careHub.med.ics")} onPress={() => void saveIcs("medicine.ics", reminderIcs(r)).then((ok) => setIcsFailed(!ok))} />
            <Button small variant="secondary" testID={`med-stop-${r.id}`} title={t("careHub.med.stop")} accessibilityLabel={t("careHub.med.stopLabel", { name: r.name })} loading={stop.isPending} onPress={() => stop.mutate(r.id)} />
          </Row>
        </View>
      ))}
      {icsFailed ? <Banner tone="danger" body={t("careHub.med.icsFailed")} /> : null}
      <Field testID="med-name" label={t("careHub.med.name")} value={f.name} maxLength={120} onChangeText={(v) => setF({ ...f, name: v })} />
      <Field testID="med-times" label={t("careHub.med.times")} value={f.times} onChangeText={(v) => setF({ ...f, times: v })} keyboardType="numbers-and-punctuation" />
      <Field testID="med-start" label={t("careHub.med.start")} value={f.startsOn} onChangeText={(v) => setF({ ...f, startsOn: v })} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
      <Field testID="med-end" label={t("careHub.med.end")} value={f.endsOn} onChangeText={(v) => setF({ ...f, endsOn: v })} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
      {bad ? <Banner testID="med-invalid" tone="danger" body={t("careHub.med.invalid")} /> : null}
      <Button testID="med-add" title={t("careHub.med.add")} loading={add.isPending} onPress={submit} />
    </Section>
  );
}

function Money() {
  const { t, i18n } = useTranslation();
  const q = useExpenses();
  const totals = Object.entries(q.data?.totals ?? {});
  return (
    <Section testID="hub-money" title={t("careHub.money.title")}>
      {q.isLoading ? <LoadingState /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !totals.length ? <T muted>{t("careHub.money.empty")}</T> : totals.map(([cur, v]) => (
        <View key={cur} style={{ gap: 4 }}>
          {([["paid", v.paidMinor], ["refunded", v.refundedMinor], ["pending", v.pendingRefundMinor]] as const).map(([k, minor]) => (
            <Row key={k} style={{ justifyContent: "space-between" }}><T variant="small" muted>{t(`careHub.money.${k}`)}</T><T weight="semibold">{money(minor, cur, i18n.language)}</T></Row>
          ))}
        </View>
      ))}
      <T variant="caption" muted>{t("careHub.money.note")}</T>
    </Section>
  );
}

function Body() {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Screen testID="care-follow-up" style={{ gap: 12 }}>
      <T muted>{t("careHub.hint")}</T>
      <Button testID="hub-cases" variant="secondary" title={t("careHub.casesNav")} onPress={() => router.push("/help/cases" as never)} />
      <Guide />
      <Loops />
      <Calendar />
      <Medicines />
      <Money />
    </Screen>
  );
}

export default function CareFollowUp() { return <RequireAuth><FlagScreen flag="kiorly.patient_care_hub"><Body /></FlagScreen></RequireAuth>; }
