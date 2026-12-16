import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { HeartPulse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CardSkeleton, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatusBanner, StatusChip } from "@/components/kit";
import { useCareCalendar, useExpenses, useGuide, useLoops, useReminderActions, useReminders, type CalItem, type CareLoop, type Reminder } from "@/api/careHub";
import { useFeature } from "@/hooks/useFeature";
import { formatDate, formatTime } from "@/lib/format";
import { downloadIcs } from "@/lib/ics";
import { reminderIcs } from "@/lib/reminder-ics";

const FLAG = "kiorly.patient_care_hub";
const amount = (minor: number, currency: string, lang: string) => new Intl.NumberFormat(lang.startsWith("ar") ? "ar-EG-u-nu-latn" : "en-EG", { style: "currency", currency }).format(minor / 100);
const LOOP_LINK: Record<string, string> = { LAB_ORDER_UNSCHEDULED: "/lab/orders", IMAGING_REPORT_DELAYED: "/imaging", APPOINTMENT_CANCELLED: "/appointments", IMAGING_REFERRAL_UNSCHEDULED: "/imaging", RESULT_DELAYED: "/lab/bookings", RESULT_HELD: "/lab/bookings", HANDOFF_FAILED: "/account/payments", PRESCRIPTION_NOT_ORDERED: "/records", FOLLOWUP_MISSED: "/appointments", APPROVAL_PENDING: "/passport", CARE_PLAN_UNCONFIRMED: "/care-plans" };

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section className="kx-card space-y-3 p-4 sm:p-5" aria-labelledby={id} data-testid={id}><h2 id={id} className="text-lg font-semibold">{title}</h2>{children}</section>;
}

/** A daily medicine would bury the appointments: each medicine time is listed once, at its next occurrence. */
const nextOnly = (items: CalItem[]) => {
  const seen = new Set<string>();
  return items.filter((x) => { if (x.kind !== "MEDICINE") return true; const k = `${x.title}|${x.at.slice(11)}`; if (seen.has(k)) return false; seen.add(k); return true; });
};

function GuideBox() {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const m = useGuide();
  const r = m.data;
  return (
    <Section id="guide" title={t("careHub.guide.title")}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); if (text.trim().length > 1) m.mutate(text.trim()); }}>
        <div className="min-w-0 flex-1 space-y-1"><Label htmlFor="guide-text">{t("careHub.guide.label")}</Label><Input id="guide-text" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} aria-describedby="guide-note" /></div>
        <Button type="submit" disabled={m.isPending}>{t("careHub.guide.send")}</Button>
      </form>
      <p id="guide-note" className="text-xs text-muted-foreground">{t("careHub.guide.note")}</p>
      <div aria-live="polite">
        {r?.emergency && <StatusBanner tone="danger" role="alert"><p className="font-semibold">{t("careHub.emergency", { number: r.emergencyNumber })}</p></StatusBanner>}
        {r && !r.emergency && <p className="flex flex-wrap items-center gap-2 text-sm">{t(`careHub.guide.intent.${r.intent}`)}{r.route && <Button asChild size="sm" variant="outline"><Link to={r.route} data-testid="guide-go">{t("careHub.guide.go")}</Link></Button>}</p>}
        {r?.intent === "CLINICAL_QUESTION" && !r.emergency && (
          <div className="mt-2 text-sm" data-testid="guide-questions">
            <p className="font-medium">{t("careHub.guide.questionsTitle")}</p>
            <ul className="list-disc ps-5">{[1, 2, 3, 4, 5].map((n) => <li key={n}>{t(`careHub.guide.q${n}`)}</li>)}</ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function Loop({ l }: { l: CareLoop }) {
  const { t, i18n } = useTranslation();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 first:border-0 first:pt-0" data-testid={`loop-${l.kind}`}>
      <div className="min-w-0"><p className="font-medium">{t(`careHub.loops.kind.${l.kind}`)}</p><p className="text-xs text-muted-foreground">{t("careHub.loops.due", { date: formatDate(l.dueAt, i18n.language) })}</p></div>
      <div className="flex items-center gap-2">
        {l.overdue && <StatusChip tone="warning">{t("careHub.loops.overdue")}</StatusChip>}
        {l.caseId ? <Button asChild size="sm" variant="outline"><Link to={`/help/cases/${l.caseId}`}>{t("careHub.loops.case")}</Link></Button> : <Button asChild size="sm" variant="outline"><Link to={LOOP_LINK[l.kind] ?? "/account"}>{t("careHub.loops.open")}</Link></Button>}
      </div>
    </li>
  );
}

function Medicines({ on }: { on: boolean }) {
  const { t } = useTranslation();
  const list = useReminders(on);
  const { add, stop } = useReminderActions();
  const today = new Date().toLocaleDateString("en-CA");
  const [f, setF] = useState({ name: "", times: "09:00", startsOn: today, endsOn: "" });
  const [bad, setBad] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const times = f.times.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
    if (!f.name.trim() || !times.length || !times.every((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x))) { setBad(true); return; }
    setBad(false);
    add.mutate({ name: f.name.trim(), times, startsOn: f.startsOn, ...(f.endsOn ? { endsOn: f.endsOn } : {}) }, { onSuccess: () => setF({ ...f, name: "" }), onError: () => setBad(true) });
  };
  const save = (r: Reminder) => downloadIcs("medicine.ics", reminderIcs(r));
  return (
    <Section id="medicines" title={t("careHub.med.title")}>
      <p className="text-xs text-muted-foreground">{t("careHub.med.hint")}</p>
      {list.data?.length === 0 && <p className="text-sm text-muted-foreground">{t("careHub.med.empty")}</p>}
      <ul className="space-y-2">
        {list.data?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0"><bdi className="font-medium">{r.name}</bdi> <bdi dir="ltr" className="text-sm text-muted-foreground">{r.times.join(", ")}</bdi></p>
            <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => save(r)}>{t("careHub.med.ics")}</Button><Button size="sm" variant="ghost" aria-label={t("careHub.med.stopLabel", { name: r.name })} onClick={() => stop.mutate(r.id)}>{t("careHub.med.stop")}</Button></div>
          </li>
        ))}
      </ul>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} noValidate>
        <div className="space-y-1"><Label htmlFor="med-name">{t("careHub.med.name")}</Label><Input id="med-name" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="space-y-1"><Label htmlFor="med-times">{t("careHub.med.times")}</Label><Input id="med-times" dir="ltr" value={f.times} onChange={(e) => setF({ ...f, times: e.target.value })} /></div>
        <div className="space-y-1"><Label htmlFor="med-start">{t("careHub.med.start")}</Label><Input id="med-start" type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></div>
        <div className="space-y-1"><Label htmlFor="med-end">{t("careHub.med.end")}</Label><Input id="med-end" type="date" value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></div>
        {bad && <p role="alert" className="text-sm font-medium text-destructive sm:col-span-2">{t("careHub.med.invalid")}</p>}
        <Button type="submit" disabled={add.isPending} className="sm:col-span-2 sm:justify-self-start">{t("careHub.med.add")}</Button>
      </form>
    </Section>
  );
}

export default function MyCarePage() {
  const { t, i18n } = useTranslation();
  const flag = useFeature(FLAG);
  const on = !flag.isLoading && flag.enabled;
  const loops = useLoops(on);
  const cal = useCareCalendar(on);
  const money = useExpenses(on);
  if (flag.isLoading) return <CardSkeleton />;
  if (!flag.enabled) return <UnavailableState featureKey={FLAG} awaiting={flag.awaiting} />;
  if (loops.error) return <ErrorState error={loops.error} onRetry={() => void loops.refetch()} />;
  const when = (at: string) => `${formatDate(at, i18n.language)} · ${formatTime(at, i18n.language)}`;
  return (
    <div className="space-y-4">
      <PageHeader title={t("careHub.title")} hint={t("careHub.hint")} icon={<HeartPulse />} actions={<Button asChild variant="outline"><Link to="/help/cases">{t("careHub.casesNav")}</Link></Button>} />
      <GuideBox />
      <Section id="loops" title={t("careHub.loops.title")}>
        {loops.isLoading ? <CardSkeleton rows={2} /> : loops.data?.length ? <ul className="space-y-3">{loops.data.map((l) => <Loop key={l.id} l={l} />)}</ul> : <p className="text-sm text-muted-foreground">{t("careHub.loops.empty")}</p>}
      </Section>
      <Section id="calendar" title={t("careHub.cal.title")}>
        {cal.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t("careHub.cal.empty")}</p>}
        <ul className="space-y-2">
          {nextOnly(cal.data?.items ?? []).slice(0, 40).map((x, i) => (
            <li key={`${x.at}-${i}`} className="flex flex-wrap justify-between gap-2 text-sm"><Link to={x.link} className="underline-offset-2 hover:underline"><span className="font-medium">{t(`careHub.cal.kind.${x.kind}`)}</span>{x.title && <> · <bdi>{x.title}</bdi></>}</Link><span className="text-muted-foreground">{when(x.at)}</span></li>
          ))}
        </ul>
      </Section>
      <Medicines on={on} />
      <Section id="money" title={t("careHub.money.title")}>
        {money.data && Object.keys(money.data.totals).length === 0 && <p className="text-sm text-muted-foreground">{t("careHub.money.empty")}</p>}
        {Object.entries(money.data?.totals ?? {}).map(([cur, v]) => (
          <dl key={cur} className="grid grid-cols-3 gap-3">
            <div><dt className="text-xs text-muted-foreground">{t("careHub.money.paid")}</dt><dd className="kx-label-num font-semibold">{amount(v.paidMinor, cur, i18n.language)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("careHub.money.refunded")}</dt><dd className="kx-label-num font-semibold">{amount(v.refundedMinor, cur, i18n.language)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("careHub.money.pending")}</dt><dd className="kx-label-num font-semibold">{amount(v.pendingRefundMinor, cur, i18n.language)}</dd></div>
          </dl>
        ))}
        <p className="text-xs text-muted-foreground">{t("careHub.money.note")}</p>
      </Section>
    </div>
  );
}
