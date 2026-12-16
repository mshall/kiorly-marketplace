import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Award, CalendarCheck2, CalendarX2, ChevronLeft, CircleDollarSign, Clock3, Eye, Gavel, Info, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { IconTile, PageHeader, StatusBanner, StatusChip, type Tone } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { bi, DISPUTE_REASONS, useAppeal, useBadgeConsent, useDispute, useMyReliability, type RelEntry, type RelSanction } from "@/api/reliability";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const errKey = (e: unknown) => (e instanceof ApiError && ["NOTE_LOOKS_SENSITIVE", "ALREADY_HANDLED", "APPEAL_TOO_SHORT"].includes(e.code) ? e.code : "generic");
const INDICATOR_TONE: Record<string, Tone> = { RELIABLE: "success", NEW: "info", NOTE: "warning" };
const KIND_ICON = { ATTENDED: CalendarCheck2, NO_SHOW: CalendarX2, LATE_CANCEL: Clock3, PAYMENT_SETTLED: CircleDollarSign, PAYMENT_OVERDUE: CircleDollarSign } as const;
const NEGATIVE = new Set(["NO_SHOW", "LATE_CANCEL", "PAYMENT_OVERDUE"]);

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <div className={cn("rounded-2xl border bg-card p-3 text-center", tone === "warn" && value > 0 && "border-amber-300 bg-amber-50 dark:border-amber-700/60 dark:bg-amber-950/30")}>
      <p className="kx-label-num text-2xl font-semibold" dir="ltr">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function DisputeDialog({ entry, onClose }: { entry: RelEntry | null; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useDispute();
  const [reason, setReason] = useState<string>("DID_ATTEND");
  const [note, setNote] = useState("");
  return (
    <Dialog open={!!entry} onOpenChange={(o) => { if (!o) { m.reset(); setNote(""); onClose(); } }}>
      <DialogContent data-testid="rel-dispute-dialog">
        <DialogHeader><DialogTitle>{t("rel.dispute.title")}</DialogTitle><DialogDescription>{t("rel.dispute.body")}</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (entry && !m.isPending) m.mutate({ id: entry.id, reasonCode: reason, note: note.trim() || undefined }, { onSuccess: () => { setNote(""); onClose(); } }); }}>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("rel.dispute.reason")}</legend>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("rel.dispute.reason")}>
              {DISPUTE_REASONS.map((r) => (
                <button key={r} type="button" role="radio" aria-checked={reason === r} data-active={reason === r} className="kx-chip min-h-11 justify-start px-4 text-start" onClick={() => setReason(r)} data-testid={`rel-reason-${r}`}>{t(`rel.dispute.reasons.${r}`)}</button>
              ))}
            </div>
          </fieldset>
          <div className="space-y-1">
            <label htmlFor="rel-note" className="text-sm font-medium">{t("rel.dispute.note")}</label>
            <Textarea id="rel-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} aria-describedby="rel-note-hint" data-testid="rel-dispute-note" />
            <p id="rel-note-hint" className="text-xs text-muted-foreground">{t("rel.dispute.noteHint")}</p>
          </div>
          {m.error && <StatusBanner tone="danger" role="alert"><p>{t(`rel.errors.${errKey(m.error)}`)}</p></StatusBanner>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>{t("rel.dispute.cancel")}</Button>
            <Button type="submit" disabled={m.isPending} data-testid="rel-dispute-send">{t("rel.dispute.send")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AppealDialog({ sanction, onClose }: { sanction: RelSanction | null; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useAppeal();
  const [note, setNote] = useState("");
  return (
    <Dialog open={!!sanction} onOpenChange={(o) => { if (!o) { m.reset(); onClose(); } }}>
      <DialogContent data-testid="rel-appeal-dialog">
        <DialogHeader><DialogTitle>{t("rel.appeal.title")}</DialogTitle><DialogDescription>{sanction?.reason}</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (sanction) m.mutate({ id: sanction.id, note }, { onSuccess: () => { setNote(""); onClose(); } }); }}>
          <label htmlFor="rel-appeal" className="text-sm font-medium">{t("rel.appeal.note")}</label>
          <Textarea id="rel-appeal" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} aria-describedby="rel-appeal-hint" />
          <p id="rel-appeal-hint" className="text-xs text-muted-foreground">{t("rel.dispute.noteHint")}</p>
          {m.error && <StatusBanner tone="danger" role="alert"><p>{t(`rel.errors.${errKey(m.error)}`)}</p></StatusBanner>}
          <DialogFooter className="gap-2"><Button type="button" variant="outline" onClick={onClose}>{t("rel.dispute.cancel")}</Button><Button type="submit" disabled={m.isPending || note.trim().length < 10}>{t("rel.appeal.send")}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EntryRow({ e, onDispute }: { e: RelEntry; onDispute: (e: RelEntry) => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const Icon = KIND_ICON[e.kind];
  const neg = NEGATIVE.has(e.kind);
  const counted = e.status === "ACTIVE" && !e.urgent;
  const statusText = e.urgent ? t("rel.status.URGENT") : e.status === "EXCUSED" && e.excuseCode ? t(`rel.excuse.${e.excuseCode}`) : t(`rel.status.${e.status}`);
  return (
    <li className="flex flex-wrap items-start gap-3 py-4" data-testid="rel-entry" data-kind={e.kind} data-status={e.status}>
      <IconTile tone={neg && counted ? "warning" : neg ? "neutral" : "success"}><Icon /></IconTile>
      <div className="min-w-0 flex-1 space-y-1">
        <p className={cn("font-semibold", !counted && neg && "text-muted-foreground line-through decoration-1")}>{t(`rel.kind.${e.kind}`)}</p>
        <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
          <span>{e.providerName ? <bdi>{e.providerName}</bdi> : t(`rel.type.${e.providerType}`, { defaultValue: e.providerType })}</span>
          <span aria-hidden="true">·</span>
          <bdi className="whitespace-nowrap">{formatDate(e.occurredAt, lang)}</bdi>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={counted ? (neg ? "warning" : "success") : "neutral"}>{statusText}</StatusChip>
          {e.dispute && <StatusChip tone={e.dispute.status === "UPHELD" ? "success" : e.dispute.status === "REJECTED" ? "danger" : "info"} data-testid="rel-dispute-state">{t(`rel.dispute.state.${e.dispute.status}`)}</StatusChip>}
          <span className="text-xs text-muted-foreground">{t("rel.until", { date: formatDate(e.expiresAt, lang) })}</span>
        </div>
        {e.dispute?.resolutionReason && <p className="text-sm"><bdi>{e.dispute.resolutionReason}</bdi></p>}
      </div>
      {e.disputable && <Button size="sm" variant="outline" className="min-h-11" onClick={() => onDispute(e)} data-testid="rel-dispute-open">{t("rel.dispute.open")}</Button>}
    </li>
  );
}

/** `/account/reliability`: the patient's own, private booking record (kiorly.patient_reliability). Facts only; disputable; never public. */
export default function ReliabilityPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const q = useMyReliability();
  const badge = useBadgeConsent();
  const [disputing, setDisputing] = useState<RelEntry | null>(null);
  const [appealing, setAppealing] = useState<RelSanction | null>(null);
  const header = (
    <>
      <Button asChild variant="ghost" size="sm"><Link to="/account"><ChevronLeft className="rtl-flip" aria-hidden="true" />{t("rel.back")}</Link></Button>
      <PageHeader title={t("rel.title")} hint={t("rel.hint")} icon={<ShieldCheck />} badge={<StatusChip tone="neutral"><Lock className="h-3 w-3" aria-hidden="true" />{t("rel.privacy.title")}</StatusChip>} />
    </>
  );
  if (q.isLoading) return <div className="mx-auto max-w-3xl space-y-6">{header}<CardSkeleton rows={4} /></div>;
  if (q.error) return <div className="mx-auto max-w-3xl space-y-6">{header}{q.error instanceof ApiError && q.error.isFeatureDisabled ? <UnavailableState featureKey="kiorly.patient_reliability" awaiting /> : <ErrorState error={q.error} onRetry={() => void q.refetch()} />}</div>;
  const d = q.data!;
  const s = d.summary;
  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="reliability-page">
      {header}

      <section className="kx-card space-y-4 p-5" aria-labelledby="rel-sees-h" data-testid="rel-summary">
        <header className="flex items-start gap-3">
          <IconTile><Eye /></IconTile>
          <div className="min-w-0 flex-1"><h2 id="rel-sees-h" className="text-lg">{t("rel.providerSees")}</h2><p className="text-sm text-muted-foreground">{t("rel.providerSeesHint")}</p></div>
        </header>
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-muted/50 p-4" data-testid="rel-indicator" data-indicator={s.indicator}>
          {s.indicator === "NOTE" ? (<>
            <StatusChip tone={INDICATOR_TONE[s.indicator]} className="text-sm">{t("rel.indicator.NOTE")}</StatusChip>
            <p className="min-w-0 flex-1 font-semibold"><bdi>{bi(lang, s.label)}</bdi></p>
          </>) : <StatusChip tone={INDICATOR_TONE[s.indicator]} className="me-auto text-sm"><bdi>{bi(lang, s.label)}</bdi></StatusChip>}
          {d.badge.visible && <StatusChip tone="brand" data-testid="rel-badge-chip"><Award className="h-3.5 w-3.5" aria-hidden="true" />{bi(lang, d.badgeLabel)}</StatusChip>}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label={t("rel.stat.attended")} value={s.attended} />
          <Stat label={t("rel.stat.noShows")} value={s.noShows} tone="warn" />
          <Stat label={t("rel.stat.late")} value={s.lateCancellations} tone="warn" />
          <Stat label={t("rel.stat.overdue")} value={s.overduePayments} tone="warn" />
        </div>
        <p className="text-xs text-muted-foreground">{t("rel.basedOn", { bookings: d.window.bookings, months: d.window.months })}</p>
        {d.depositMayApply && <StatusBanner tone="info" icon={<Info />} data-testid="rel-deposit-note"><p>{t("rel.deposit")}</p></StatusBanner>}
      </section>

      {d.badge.available && (
        <section className="kx-card space-y-3 p-5" aria-labelledby="rel-badge-h" data-testid="rel-badge">
          <header className="flex items-start gap-3">
            <IconTile tone={d.badge.earned || d.badge.granted ? "brand" : "neutral"}><Sparkles /></IconTile>
            <div className="min-w-0 flex-1">
              <h2 id="rel-badge-h" className="text-lg">{t("rel.badge.title")}</h2>
              <p className="text-sm text-muted-foreground">{d.badge.earned ? t("rel.badge.earned") : d.badge.granted ? t("rel.badge.granted") : t("rel.badge.notYet", { n: d.badge.minAttended })}</p>
            </div>
          </header>
          {(d.badge.earned || d.badge.granted) && (
            <div className="flex items-center gap-3 rounded-2xl border p-4">
              <div className="min-w-0 flex-1"><label htmlFor="rel-badge-switch" className="font-medium">{t("rel.badge.toggle")}</label><p className="text-xs text-muted-foreground">{t("rel.badge.toggleHint")}</p></div>
              <Switch id="rel-badge-switch" checked={d.badge.consent} disabled={badge.isPending} onCheckedChange={(v) => badge.mutate(v)} data-testid="rel-badge-switch" />
            </div>
          )}
        </section>
      )}

      <section className="kx-card space-y-2 p-5" aria-labelledby="rel-entries-h" data-testid="rel-entries">
        <header><h2 id="rel-entries-h" className="text-lg">{t("rel.entries")}</h2><p className="text-sm text-muted-foreground">{t("rel.entriesHint")}</p></header>
        {d.entries.length === 0 ? <EmptyState title={t("rel.empty")} hint={t("rel.emptyHint")} /> : <ul className="divide-y">{d.entries.map((e) => <EntryRow key={e.id} e={e} onDispute={setDisputing} />)}</ul>}
      </section>

      {d.sanctions.length > 0 && (
        <section className="kx-card space-y-3 p-5" aria-labelledby="rel-sx-h" data-testid="rel-sanctions">
          <header className="flex items-center gap-3"><IconTile tone="warning"><Gavel /></IconTile><h2 id="rel-sx-h" className="text-lg">{t("rel.sanctions")}</h2></header>
          <ul className="divide-y">
            {d.sanctions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-start gap-3 py-3" data-testid="rel-sanction">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-semibold">{t(`rel.sanctionKind.${x.kind}`)}</p>
                  <p className="text-sm"><bdi>{x.reason}</bdi></p>
                  <div className="flex flex-wrap gap-2"><StatusChip tone={x.status === "LIFTED" ? "success" : "warning"}>{t(`rel.sanctionStatus.${x.status}`)}</StatusChip>{x.endsAt && <span className="text-xs text-muted-foreground">{t("rel.endsOn", { date: formatDate(x.endsAt, lang) })}</span>}</div>
                  {x.kind === "SUSPENSION" && <p className="text-xs text-muted-foreground">{t("rel.sanctionNote")}</p>}
                  {x.appealReason && <p className="text-sm text-muted-foreground"><bdi>{x.appealReason}</bdi></p>}
                </div>
                {x.appealable && <Button size="sm" variant="outline" className="min-h-11" onClick={() => setAppealing(x)}>{t("rel.appeal.open")}</Button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rounded-2xl border border-dashed p-5 text-sm" aria-labelledby="rel-why-h">
        <h2 id="rel-why-h" className="mb-1 flex items-center gap-2 font-semibold"><Lock className="h-4 w-4" aria-hidden="true" />{t("rel.privacy.title")}</h2>
        <p className="text-muted-foreground">{t("rel.privacy.body")}</p>
        <p className="mt-2 text-muted-foreground">{t("rel.privacy.rights")}</p>
      </section>

      <DisputeDialog entry={disputing} onClose={() => setDisputing(null)} />
      <AppealDialog sanction={appealing} onClose={() => setAppealing(null)} />
    </div>
  );
}
