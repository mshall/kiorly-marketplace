import { useRef, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/errors";
import { RequireAuth } from "@/components/feature";
import { EmptyState, ErrorState, LoadingState, UnavailableState } from "@/components/states";
import { Badge, Banner, Button, Card, Chip, Field, Row, Screen, Sheet, Stack, T } from "@/components/ui";
import { pickDocument, pickPhoto, type PickedFile } from "@/lib/files";
import {
  newRequestId, useAddAppt, useAddDoctor, useAddOrganizerItem, useArchiveOrganizerItem, useDeleteOrganizerItem, useOrganizerAppts, useOrganizerDoctors, useOrganizerItems, useOrganizerOverview,
  useReverseConnection, useUpdateAppt,
} from "@/modules/patient-organizer/api";

type Tab = "docs" | "doctors" | "appts";
const CATS = ["EXTERNAL_REPORT", "LAB_RESULT", "PRESCRIPTION_IMAGE", "IMAGING_REPORT", "INSURANCE_CARD", "PERSONAL_NOTE", "MEDICATION_LIST", "FAMILY_DOCUMENT", "OTHER"] as const;
const TEXT = ["PERSONAL_NOTE", "MEDICATION_LIST"];

function Docs() {
  const { t } = useTranslation();
  const [q, setQ] = useState(""); const [sheet, setSheet] = useState(false);
  const [category, setCategory] = useState<string>("EXTERNAL_REPORT"); const [title, setTitle] = useState(""); const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const reqId = useRef(newRequestId()); // same id on a retry, so a repeated submit is idempotent
  const list = useOrganizerItems(q.trim());
  const add = useAddOrganizerItem(); const archive = useArchiveOrganizerItem(); const del = useDeleteOrganizerItem();
  const done = () => { setSheet(false); setTitle(""); setText(""); reqId.current = newRequestId(); setMsg({ tone: "success", text: t("organizer.add.saved") }); };
  const fail = (e: unknown) => setMsg({ tone: "danger", text: e instanceof ApiError && e.status === 403 ? t("organizer.errors.forbidden") : t("organizer.errors.generic") });
  const save = async (picker?: () => Promise<PickedFile | string | null>) => {
    if (!title.trim()) return setMsg({ tone: "danger", text: t("organizer.add.needTitle") });
    if (TEXT.includes(category)) return add.mutate({ category, title: title.trim(), text, clientRequestId: reqId.current }, { onSuccess: done, onError: fail });
    const f = await picker!();
    if (f === null) return;
    if (typeof f === "string") return setMsg({ tone: "danger", text: t(f === "size" ? "organizer.add.tooBig" : "organizer.add.badType") });
    add.mutate({ category, title: title.trim(), fileName: f.fileName, mimeType: f.mimeType, contentBase64: f.contentBase64, clientRequestId: reqId.current }, { onSuccess: done, onError: fail });
  };
  const items = list.data?.items ?? [];
  return (
    <Stack>
      <Row style={{ justifyContent: "space-between" }}><Field testID="organizer-search" label={t("organizer.search")} value={q} onChangeText={setQ} style={{ flex: 1 }} /><Button testID="organizer-add" small icon="plus" title={t("organizer.empty.addDoc")} onPress={() => { setMsg(null); setSheet(true); }} /></Row>
      {msg ? <Banner tone={msg.tone} body={msg.text} testID="organizer-message" /> : null}
      {list.isLoading ? <LoadingState /> : list.isError ? <ErrorState onRetry={() => list.refetch()} /> : items.length === 0 ? <EmptyState icon="folder" title={t("organizer.empty.title")} hint={t("organizer.empty.hint")} action={<Button title={t("organizer.empty.addDoc")} onPress={() => setSheet(true)} />} /> : items.map((it) => (
        <Card key={it.id} testID="organizer-item">
          <T weight="semibold">{it.title}</T>
          <T muted variant="small">{t(`organizer.cat.${it.category}`)}{it.contactName ? ` · ${it.contactName}` : ""}</T>
          <Row style={{ flexWrap: "wrap" }}>
            <Badge label={t(`organizer.origin.${it.label.origin}`)} tone="muted" /><Badge label={t(`organizer.verify.${it.label.verification}`)} tone={it.label.verification === "UNVERIFIED" ? "warning" : "success"} />
            {it.status !== "ACTIVE" ? <Badge label={t(`organizer.status.${it.status}`)} tone="danger" /> : null}
          </Row>
          {it.quarantineReason ? <T variant="small">{t(`organizer.quarantine.${it.quarantineReason}`, { defaultValue: t("organizer.status.QUARANTINED") })}</T> : null}
          <Row style={{ flexWrap: "wrap" }}>
            {it.status === "ACTIVE" || it.status === "ARCHIVED" ? <Button small variant="secondary" title={it.status === "ARCHIVED" ? t("organizer.item.restore") : t("organizer.item.archive")} onPress={() => archive.mutate({ id: it.id, archived: it.status !== "ARCHIVED" }, { onError: fail })} /> : null}
            {it.deletable ? <Button small variant="secondary" title={t("organizer.item.delete")} onPress={() => del.mutate(it.id, { onError: fail })} /> : null}
          </Row>
        </Card>
      ))}
      <Sheet visible={sheet} onClose={() => setSheet(false)} title={t("organizer.add.title")} testID="organizer-sheet">
        <Row style={{ flexWrap: "wrap" }}>{CATS.map((c) => <Chip key={c} label={t(`organizer.cat.${c}`)} selected={category === c} onPress={() => setCategory(c)} />)}</Row>
        <Field label={t("organizer.add.titleField")} value={title} onChangeText={setTitle} maxLength={160} />
        {TEXT.includes(category) ? (<><Field label={t("organizer.add.text")} value={text} onChangeText={setText} multiline /><Button title={t("organizer.add.save")} loading={add.isPending} onPress={() => void save()} /></>) : (
          <Row style={{ flexWrap: "wrap" }}><Button title={t("organizer.add.file")} icon="plus" onPress={() => void save(pickDocument)} /><Button variant="secondary" title="📷" accessibilityLabel={t("organizer.add.file")} onPress={() => void save(pickPhoto)} /></Row>
        )}
      </Sheet>
    </Stack>
  );
}

function Doctors() {
  const { t } = useTranslation();
  const list = useOrganizerDoctors(); const add = useAddDoctor(); const reverse = useReverseConnection();
  const [sheet, setSheet] = useState(false); const [name, setName] = useState(""); const [spec, setSpec] = useState(""); const [phone, setPhone] = useState("");
  const rows = list.data?.contacts ?? [];
  return (
    <Stack>
      <Row style={{ justifyContent: "flex-end" }}><Button testID="organizer-add-doctor" small icon="plus" title={t("organizer.doc.add")} onPress={() => setSheet(true)} /></Row>
      {list.isLoading ? <LoadingState /> : list.isError ? <ErrorState onRetry={() => list.refetch()} /> : rows.length === 0 ? <EmptyState icon="user" title={t("organizer.doc.emptyTitle")} hint={t("organizer.doc.emptyHint")} /> : rows.map((c) => (
        <Card key={c.id} testID="organizer-doctor">
          <Row style={{ justifyContent: "space-between" }}><T weight="semibold" style={{ flex: 1 }}>{c.name}</T><Badge label={t(`organizer.conn.${c.connection}`)} tone={c.connection === "VERIFIED_CONNECTION" ? "success" : "muted"} /></Row>
          <T muted variant="small">{[c.specialty, c.phone].filter(Boolean).join(" · ")}</T>
          <T variant="small">{t(`organizer.conn.explain.${c.connection}`)}</T>
          {c.connection !== "SAVED_PRIVATELY" ? <Button small variant="secondary" title={t("organizer.conn.reverse")} onPress={() => reverse.mutate(c.id)} /> : null}
        </Card>
      ))}
      <Sheet visible={sheet} onClose={() => setSheet(false)} title={t("organizer.doc.add")}>
        <Field label={t("organizer.doc.name")} value={name} onChangeText={setName} /><Field label={t("organizer.doc.specialty")} value={spec} onChangeText={setSpec} /><Field label={t("organizer.doc.phone")} value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
        <Button title={t("organizer.add.save")} disabled={!name.trim()} loading={add.isPending} onPress={() => add.mutate({ name: name.trim(), specialty: spec || undefined, phone: phone || undefined }, { onSuccess: () => { setSheet(false); setName(""); setSpec(""); setPhone(""); } })} />
      </Sheet>
    </Stack>
  );
}

function Appts() {
  const { t, i18n } = useTranslation();
  const list = useOrganizerAppts(); const add = useAddAppt(); const update = useUpdateAppt();
  const [sheet, setSheet] = useState(false); const [title, setTitle] = useState(""); const [when, setWhen] = useState("");
  const rows = list.data?.appointments ?? [];
  const valid = !!title.trim() && !Number.isNaN(new Date(when).getTime());
  return (
    <Stack>
      <T muted variant="small">{t("organizer.appt.explain")}</T>
      <Row style={{ justifyContent: "flex-end" }}><Button testID="organizer-add-appt" small icon="plus" title={t("organizer.appt.add")} onPress={() => setSheet(true)} /></Row>
      {list.isLoading ? <LoadingState /> : list.isError ? <ErrorState onRetry={() => list.refetch()} /> : rows.length === 0 ? <EmptyState icon="calendar" title={t("organizer.appt.emptyTitle")} hint={t("organizer.appt.emptyHint")} /> : rows.map((a) => (
        <Card key={a.id} testID="organizer-appt">
          <T weight="semibold">{a.title}</T><T muted variant="small">{new Date(a.startsAt).toLocaleString(i18n.language, { timeZone: "Africa/Cairo" })}</T>
          <Row><Badge label={t("organizer.appt.badge")} tone="ink" /><Badge label={t(`organizer.appt.status.${a.status}`)} tone="muted" /></Row>
          {a.status === "PLANNED" ? <Row><Button small variant="secondary" title={t("organizer.appt.done")} onPress={() => update.mutate({ id: a.id, status: "DONE" })} /><Button small variant="secondary" title={t("organizer.appt.cancel")} onPress={() => update.mutate({ id: a.id, status: "CANCELLED" })} /></Row> : null}
        </Card>
      ))}
      <Sheet visible={sheet} onClose={() => setSheet(false)} title={t("organizer.appt.add")}>
        <Field label={t("organizer.appt.title")} value={title} onChangeText={setTitle} /><Field label={`${t("organizer.appt.starts")} (YYYY-MM-DD HH:mm)`} value={when} onChangeText={setWhen} placeholder="2027-01-15 10:30" />
        <Button title={t("organizer.add.save")} disabled={!valid} loading={add.isPending} onPress={() => add.mutate({ title: title.trim(), startsAt: new Date(when.replace(" ", "T")).toISOString() }, { onSuccess: () => { setSheet(false); setTitle(""); setWhen(""); } })} />
      </Sheet>
    </Stack>
  );
}

function Organizer() {
  const { t } = useTranslation();
  const ov = useOrganizerOverview();
  const [tab, setTab] = useState<Tab>("docs");
  if (ov.isLoading) return <LoadingState />;
  if (ov.isError) return ov.error instanceof ApiError && ov.error.status === 403 ? <UnavailableState /> : <ErrorState onRetry={() => ov.refetch()} />;
  return (
    <Stack>
      <T variant="large" accessibilityRole="header">{t("organizer.title")}</T>
      <T muted>{t("organizer.hint")}</T>
      <Row style={{ flexWrap: "wrap" }}>{(["docs", "doctors", "appts"] as Tab[]).map((k) => <Chip key={k} testID={`organizer-tab-${k}`} label={t(`organizer.tab.${k}`)} selected={tab === k} onPress={() => setTab(k)} />)}</Row>
      <View>{tab === "docs" ? <Docs /> : tab === "doctors" ? <Doctors /> : <Appts />}</View>
    </Stack>
  );
}

export default function OrganizerScreen() { return <Screen><RequireAuth><Organizer /></RequireAuth></Screen>; }
