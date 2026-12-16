import { useState } from "react";
import { Switch, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/errors";
import { RequireAuth } from "@/components/feature";
import { ErrorState, LoadingState, UnavailableState } from "@/components/states";
import { Badge, Banner, Button, Card, Chip, Field, Row, Screen, Sheet, T } from "@/components/ui";
import { formatDayLong } from "@/lib/format";
import { bi, DISPUTE_REASONS, useAppeal, useBadgeConsent, useDispute, useMyReliability, type RelEntry, type RelSanction } from "@/modules/reliability/api";

const NEGATIVE = new Set(["NO_SHOW", "LATE_CANCEL", "PAYMENT_OVERDUE"]);
const TONE = { RELIABLE: "success", NEW: "ocean", NOTE: "warning" } as const;
const errKey = (e: unknown) => (e instanceof ApiError && ["NOTE_LOOKS_SENSITIVE", "ALREADY_HANDLED", "APPEAL_TOO_SHORT"].includes(e.code) ? e.code : "generic");

function Stat({ label, value, warn, testID }: { label: string; value: number; warn?: boolean; testID?: string }) {
  return (
    <Card testID={testID} style={{ flex: 1, minWidth: "45%", alignItems: "center", gap: 2, paddingVertical: 10 }} accessibilityLabel={`${label}: ${value}`}>
      <T variant="large" weight="semibold" forceLatin color={warn && value > 0 ? "#B45309" : undefined}>{String(value)}</T>
      <T variant="caption" muted>{label}</T>
    </Card>
  );
}

function Entry({ e, onDispute }: { e: RelEntry; onDispute: (e: RelEntry) => void }) {
  const { t, i18n } = useTranslation();
  const counted = e.status === "ACTIVE" && !e.urgent;
  const neg = NEGATIVE.has(e.kind);
  const status = e.urgent ? t("rel.status.URGENT") : e.status === "EXCUSED" && e.excuseCode ? t(`rel.excuse.${e.excuseCode}`) : t(`rel.status.${e.status}`);
  return (
    <View testID="rel-entry" style={{ gap: 4, paddingVertical: 10 }}>
      <T weight="semibold" style={!counted && neg ? { textDecorationLine: "line-through" } : undefined}>{t(`rel.kind.${e.kind}`)}</T>
      <T variant="small" muted>{e.providerName ?? t(`rel.type.${e.providerType}`, { defaultValue: e.providerType })} · {formatDayLong(e.occurredAt, i18n.language)}</T>
      <Row style={{ flexWrap: "wrap" }}>
        <Badge tone={counted ? (neg ? "warning" : "success") : "muted"} label={status} />
        {e.dispute ? <Badge testID="rel-dispute-state" tone={e.dispute.status === "UPHELD" ? "success" : e.dispute.status === "REJECTED" ? "danger" : "ocean"} label={t(`rel.dispute.state.${e.dispute.status}`)} /> : null}
      </Row>
      <T variant="caption" muted>{t("rel.until", { date: formatDayLong(e.expiresAt, i18n.language) })}</T>
      {e.dispute?.resolutionReason ? <T variant="small">{e.dispute.resolutionReason}</T> : null}
      {e.disputable ? <Button testID="rel-dispute-open" small variant="secondary" title={t("rel.dispute.open")} onPress={() => onDispute(e)} /> : null}
    </View>
  );
}

/** My booking record (kiorly.patient_reliability): private and fact-based, what a provider sees, every entry with a dispute, the valued-patient badge by choice, any account decision with an appeal. */
function Body() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const q = useMyReliability(); const dispute = useDispute(); const badge = useBadgeConsent(); const appeal = useAppeal();
  const [open, setOpen] = useState<RelEntry | null>(null); const [reason, setReason] = useState<string>("DID_ATTEND"); const [note, setNote] = useState("");
  const [sx, setSx] = useState<RelSanction | null>(null); const [appealNote, setAppealNote] = useState("");
  if (q.isLoading) return <Screen testID="reliability"><LoadingState /></Screen>;
  if (q.error instanceof ApiError && q.error.isFeatureDisabled) return <Screen testID="reliability"><UnavailableState featureKey="kiorly.patient_reliability" scope={q.error.details?.scope as string | undefined} /></Screen>;
  if (!q.data) return <Screen testID="reliability"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Screen>;
  const d = q.data; const s = d.summary;
  return (
    <Screen testID="reliability" style={{ gap: 12 }}>
      <T muted>{t("rel.hint")}</T>
      <Card testID="rel-summary" style={{ gap: 8 }}>
        <T variant="large" accessibilityRole="header">{t("rel.providerSees")}</T>
        <T variant="small" muted>{t("rel.providerSeesHint")}</T>
        <Row style={{ flexWrap: "wrap" }} testID="rel-indicator">
          <Badge tone={TONE[s.indicator]} label={s.indicator === "NOTE" ? t("rel.indicator.NOTE") : bi(lang, s.label)} />
          {s.indicator === "NOTE" ? <T weight="semibold">{bi(lang, s.label)}</T> : null}
          {d.badge.visible ? <Badge testID="rel-badge-chip" tone="ink" icon="star" label={bi(lang, d.badgeLabel)} /> : null}
        </Row>
        <Row style={{ flexWrap: "wrap" }}>
          <Stat label={t("rel.stat.attended")} value={s.attended} />
          <Stat testID="rel-stat-noshows" label={t("rel.stat.noShows")} value={s.noShows} warn />
          <Stat label={t("rel.stat.late")} value={s.lateCancellations} warn />
          <Stat label={t("rel.stat.overdue")} value={s.overduePayments} warn />
        </Row>
        <T variant="caption" muted>{t("rel.basedOn", { bookings: d.window.bookings, months: d.window.months })}</T>
        {d.depositMayApply ? <Banner testID="rel-deposit-note" tone="ink" body={t("rel.deposit")} /> : null}
      </Card>
      {d.badge.available ? (
        <Card testID="rel-badge" style={{ gap: 8 }}>
          <T variant="large" accessibilityRole="header">{t("rel.badge.title")}</T>
          <T variant="small" muted>{d.badge.earned ? t("rel.badge.earned") : d.badge.granted ? t("rel.badge.granted") : t("rel.badge.notYet", { n: d.badge.minAttended })}</T>
          {d.badge.earned || d.badge.granted ? (
            <Row style={{ justifyContent: "space-between" }}>
              <View style={{ flex: 1 }}><T>{t("rel.badge.toggle")}</T><T variant="caption" muted>{t("rel.badge.toggleHint")}</T></View>
              <Switch testID="rel-badge-switch" accessibilityLabel={t("rel.badge.toggle")} value={d.badge.consent} disabled={badge.isPending} onValueChange={(v) => badge.mutate(v)} />
            </Row>
          ) : null}
        </Card>
      ) : null}
      <Card testID="rel-entries" style={{ gap: 2 }}>
        <T variant="large" accessibilityRole="header">{t("rel.entries")}</T>
        <T variant="small" muted>{t("rel.entriesHint")}</T>
        {d.entries.length === 0 ? <T testID="rel-empty" muted>{t("rel.empty")}</T> : d.entries.map((e) => <Entry key={e.id} e={e} onDispute={(x) => { setOpen(x); setReason("DID_ATTEND"); setNote(""); dispute.reset(); }} />)}
      </Card>
      {d.sanctions.length ? (
        <Card testID="rel-sanctions" style={{ gap: 8 }}>
          <T variant="large" accessibilityRole="header">{t("rel.sanctions")}</T>
          {d.sanctions.map((x) => (
            <View key={x.id} style={{ gap: 4 }}>
              <T weight="semibold">{t(`rel.sanctionKind.${x.kind}`)}</T>
              <T variant="small">{x.reason}</T>
              <Badge tone={x.status === "LIFTED" ? "success" : "warning"} label={t(`rel.sanctionStatus.${x.status}`)} />
              {x.kind === "SUSPENSION" ? <T variant="caption" muted>{t("rel.sanctionNote")}</T> : null}
              {x.appealable ? <Button small variant="secondary" title={t("rel.appeal.open")} onPress={() => { setSx(x); setAppealNote(""); }} /> : null}
            </View>
          ))}
        </Card>
      ) : null}
      <Card style={{ gap: 4 }} testID="rel-privacy">
        <T weight="semibold">{t("rel.privacy.title")}</T>
        <T variant="small" muted>{t("rel.privacy.body")}</T>
        <T variant="small" muted>{t("rel.privacy.rights")}</T>
      </Card>
      <Sheet testID="rel-dispute-sheet" visible={!!open} onClose={() => setOpen(null)} title={t("rel.dispute.title")}
        footer={<Button testID="rel-dispute-send" title={t("rel.dispute.send")} loading={dispute.isPending} disabled={dispute.isPending} onPress={() => open && dispute.mutate({ id: open.id, reasonCode: reason, note: note.trim() || undefined }, { onSuccess: () => setOpen(null) })} />}>
        <T variant="small" muted>{t("rel.dispute.body")}</T>
        <T weight="semibold">{t("rel.dispute.reason")}</T>
        <Row style={{ flexWrap: "wrap" }}>{DISPUTE_REASONS.map((r) => <Chip key={r} testID={`rel-reason-${r}`} label={t(`rel.dispute.reasons.${r}`)} selected={reason === r} onPress={() => setReason(r)} />)}</Row>
        <Field testID="rel-dispute-note" label={t("rel.dispute.note")} value={note} onChangeText={setNote} maxLength={300} multiline />
        <T variant="caption" muted>{t("rel.dispute.noteHint")}</T>
        {dispute.error ? <Banner testID="rel-dispute-error" tone="danger" body={t(`rel.errors.${errKey(dispute.error)}`)} /> : null}
      </Sheet>
      <Sheet testID="rel-appeal-sheet" visible={!!sx} onClose={() => setSx(null)} title={t("rel.appeal.title")}
        footer={<Button title={t("rel.appeal.send")} disabled={appeal.isPending || appealNote.trim().length < 10} onPress={() => sx && appeal.mutate({ id: sx.id, note: appealNote }, { onSuccess: () => setSx(null) })} />}>
        <Field label={t("rel.appeal.note")} value={appealNote} onChangeText={setAppealNote} maxLength={1000} multiline />
        <T variant="caption" muted>{t("rel.dispute.noteHint")}</T>
        {appeal.error ? <Banner tone="danger" body={t(`rel.errors.${errKey(appeal.error)}`)} /> : null}
      </Sheet>
    </Screen>
  );
}

export default function ReliabilityScreen() { return <RequireAuth><Body /></RequireAuth>; }
