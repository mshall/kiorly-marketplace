import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Activity, CalendarCheck2, Check, ChevronRight, ClipboardList, Dumbbell, FileSignature, HeartPulse, House, ScanLine, TriangleAlert } from "lucide-react";
import { ToothIcon } from "@/components/icons/care";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconTile, StatusBanner, StatusChip, type Tone } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { adherenceTone, careErrorKey, CARE_PRODUCTS, loc, sessionsText, useAcceptPlan, useReleaseCare, useTickExercise, type CareBooking, type CarePlan, type CareProduct, type CareProgramme, type FormDue, type PerProvider, type ScorePoint } from "@/api/care";
import { formatDate, formatDayLong, formatMinor, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export const PRODUCT_ICON: Record<CareProduct, ReactNode> = { DENTAL: <ToothIcon />, RADIOLOGY: <ScanLine />, NURSE: <HeartPulse />, PHYSIO: <Activity /> };

/** The error a provider (or a Kiorly gate) answered, in the patient's words. */
export function CareError({ error, testId = "care-error" }: { error: unknown; testId?: string }) {
  const { t } = useTranslation();
  if (!error) return null;
  const code = error instanceof ApiError ? error.code : undefined;
  return <StatusBanner tone="danger" icon={<TriangleAlert />} data-testid={testId} role="alert"><p>{t(`care.errors.${careErrorKey(code)}`)}</p></StatusBanner>;
}
function Unavailable({ name, code }: { name: string; code: string }) {
  const { t } = useTranslation();
  return <p className="flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground" data-testid="care-provider-unavailable"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{code === "NOT_YET_AVAILABLE" ? t("care.notYet", { provider: name }) : code === "FEATURE_DISABLED" ? <span><bdi>{name}</bdi>: {t("care.errors.OFF")}</span> : t("care.unavailable", { provider: name })}</p>;
}
export function Section({ title, icon, id, children, action }: { title: string; icon: ReactNode; id: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="kx-card space-y-4 p-5" aria-labelledby={id + "-h"} data-testid={id}>
      <header className="flex items-center gap-3"><IconTile>{icon}</IconTile><h2 id={id + "-h"} className="min-w-0 flex-1 text-lg">{title}</h2>{action}</header>
      {children}
    </section>
  );
}

/** Four product tiles: where online booking starts. */
export function ProductTiles() {
  const { t } = useTranslation();
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="care-products">
      {CARE_PRODUCTS.map((p) => (
        <li key={p}>
          <Link to={`/care/book/${p}`} className="kx-card flex h-full min-h-28 flex-col gap-2 p-4 transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-primary" data-testid={`care-book-${p}`}>
            <IconTile>{PRODUCT_ICON[p]}</IconTile>
            <span className="font-semibold">{t(`care.product.${p}`)}</span>
            <span className="text-xs text-muted-foreground">{t(`care.productHint.${p}`)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function BookingsList({ items }: { items: CareBooking[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const release = useReleaseCare();
  const [target, setTarget] = useState<CareBooking | null>(null);
  if (!items.length) return <p className="text-sm text-muted-foreground" data-testid="care-bookings-none">{t("care.bookings.none")}</p>;
  return (
    <>
      <ul className="divide-y" data-testid="care-bookings-list">
        {items.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 py-3" data-testid="care-booking">
            <span className="text-primary" aria-hidden="true">{PRODUCT_ICON[b.product]}</span>
            <div className="min-w-0 flex-1">
              <p className="font-medium"><bdi>{b.serviceName}</bdi> · <span className="text-muted-foreground"><bdi>{b.providerName}</bdi></span></p>
              <p className="text-sm text-muted-foreground">{formatDayLong(b.startsAt, lang)} · <span className="kx-label-num" dir="ltr">{formatTime(b.startsAt, lang)}</span></p>
            </div>
            <StatusChip tone={b.status === "CONFIRMED" ? "success" : "warning"}>{t(b.status === "CONFIRMED" ? "care.bookings.confirmed" : "care.bookings.held")}</StatusChip>
            {b.status === "HELD" && <Button asChild size="sm"><Link to={`/care/book/${b.product}?booking=${encodeURIComponent(b.id)}`}>{t("care.bookings.finish")}</Link></Button>}
            <Button size="sm" variant="outline" onClick={() => setTarget(b)} data-testid="care-booking-cancel">{t("care.bookings.cancel")}<span className="sr-only">: {b.serviceName}</span></Button>
          </li>
        ))}
      </ul>
      <Dialog open={!!target} onOpenChange={(o) => !o && setTarget(null)}>
        <DialogContent data-testid="care-cancel-dialog">
          <DialogHeader><DialogTitle>{t("care.bookings.cancelTitle")}</DialogTitle><DialogDescription>{t("care.bookings.cancelBody", { provider: target?.providerName ?? "" })}</DialogDescription></DialogHeader>
          <CareError error={release.error} />
          <DialogFooter><Button variant="outline" onClick={() => setTarget(null)}>{t("care.bookings.keep")}</Button><Button variant="destructive" disabled={release.isPending} onClick={() => target && release.mutate(target.id, { onSuccess: () => setTarget(null) })} data-testid="care-cancel-confirm">{t("care.bookings.cancel")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Outcome scores over time as a small line chart with an accessible summary (the numbers are also in the list). */
export function ScoreChart({ points }: { points: ScorePoint[] }) {
  const { t, i18n } = useTranslation();
  if (points.length < 2) return null;
  const W = 240, H = 64, max = Math.max(...points.map((p) => p.max), 1);
  const x = (i: number) => 8 + (i * (W - 16)) / (points.length - 1);
  const y = (s: number) => H - 8 - (s / max) * (H - 16);
  return (
    <figure className="space-y-1" data-testid="care-score-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full max-w-xs" role="img" aria-label={points.map((p) => `${formatDate(p.at, i18n.language)}: ${p.score}/${p.max}`).join(", ")} style={{ direction: "ltr" }}>
        <polyline fill="none" strokeWidth="2.5" className="stroke-primary" points={points.map((p, i) => `${x(i)},${y(p.score)}`).join(" ")} />
        {points.map((p, i) => <circle key={p.at + i} cx={x(i)} cy={y(p.score)} r="3.5" className="fill-primary" />)}
      </svg>
      <figcaption className="text-xs text-muted-foreground">{t("care.forms.scores")}</figcaption>
    </figure>
  );
}

export function FormsList({ items }: { items: PerProvider<{ forms: FormDue[] }>[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const rows = items.flatMap((p) => (p.unavailable ? [] : (p.forms ?? []).map((f) => ({ p, f }))));
  return (
    <div className="space-y-3">
      {items.filter((p) => p.unavailable).map((p) => <Unavailable key={p.providerId} name={p.providerName} code={p.unavailable!} />)}
      {!rows.length && !items.some((p) => p.unavailable) && <p className="text-sm text-muted-foreground" data-testid="care-forms-none">{t("care.forms.none")}</p>}
      <ul className="space-y-3">
        {rows.map(({ p, f }) => {
          const tr = f.trend;
          return (
            <li key={p.providerId + f.templateRef} className="space-y-2 rounded-xl border p-4" data-testid="care-form-due">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-primary" aria-hidden="true">{f.kind === "CONSENT" ? <FileSignature className="h-5 w-5" /> : <ClipboardList className="h-5 w-5" />}</span>
                <p className="min-w-0 flex-1 font-medium"><bdi>{loc(lang, f.title, f.titleAr)}</bdi> · <span className="text-sm text-muted-foreground"><bdi>{p.providerName}</bdi></span></p>
                <StatusChip tone="info">{t(`care.forms.reason.${f.reason}`)}</StatusChip>
              </div>
              {f.lastSubmittedAt && <p className="text-xs text-muted-foreground">{t("care.forms.lastDone", { date: formatDate(f.lastSubmittedAt, lang) })}</p>}
              {tr && tr.points.length > 0 && <>
                <ScoreChart points={tr.points} />
                {tr.change !== null && <p className="text-sm font-medium" data-testid="care-score-change">{tr.change === 0 ? t("care.forms.same") : tr.improved ? t("care.forms.better", { n: Math.abs(tr.change) }) : t("care.forms.worse", { n: Math.abs(tr.change) })}</p>}
              </>}
              <Button asChild size="sm" variant={f.lastSubmittedAt ? "outline" : "default"}><Link to={`/care/forms/${encodeURIComponent(p.providerId)}/${encodeURIComponent(f.templateRef)}`} data-testid="care-form-open">{t(f.lastSubmittedAt ? "care.forms.again" : "care.forms.fill")}<ChevronRight className="rtl-flip" aria-hidden="true" /></Link></Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const planTone = (s: string): Tone => (s === "PRESENTED" ? "warning" : s === "COMPLETED" || s === "ACCEPTED" ? "success" : "info");
function PlanCard({ p, providerId, providerName, dependantId }: { p: CarePlan; providerId: string; providerName: string; dependantId?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [open, setOpen] = useState(false);
  const accept = useAcceptPlan();
  const s = sessionsText(p.sessions);
  const money = (m: number | null) => (m === null ? t("care.plans.unpriced") : formatMinor(m, lang, p.estimate.currency));
  return (
    <article className="space-y-3 rounded-xl border p-4" data-testid="care-plan">
      <div className="flex flex-wrap items-center gap-2"><h3 className="min-w-0 flex-1 font-semibold"><bdi>{loc(lang, p.title, p.titleAr)}</bdi> · <span className="text-sm font-normal text-muted-foreground"><bdi>{providerName}</bdi></span></h3><StatusChip tone={planTone(p.state)} data-testid="care-plan-state">{t(`care.plans.state.${p.state}`, { defaultValue: p.state })}</StatusChip></div>
      {s && <div className="space-y-1" data-testid="care-plan-sessions"><p className="text-sm font-medium">{t("care.plans.sessionsLeft", { left: s.left, planned: s.planned })}</p><div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.pct} aria-label={t("care.plans.sessionsLeft", { left: s.left, planned: s.planned })}><div className="h-full bg-primary" style={{ width: `${s.pct}%` }} /></div></div>}
      {p.phases.length > 1 && p.phases.map((ph) => (
        <div key={ph.phase} className="space-y-1"><h4 className="text-sm font-semibold">{t("care.plans.phase", { n: ph.phase })} · <bdi>{loc(lang, ph.title, ph.titleAr)}</bdi></h4>
          <ul className="text-sm text-muted-foreground">{ph.items.map((i) => <li key={i.ref}><bdi>{loc(lang, i.label, i.labelAr)}</bdi></li>)}</ul></div>
      ))}
      <details className="rounded-lg bg-muted/50 p-3 text-sm"><summary className="cursor-pointer font-medium">{t("care.plans.estimate")}</summary>
        <ul className="mt-2 divide-y">{p.estimate.lines.map((l) => <li key={l.code} className="flex justify-between gap-3 py-1.5"><span><bdi>{loc(lang, l.label, l.labelAr)}</bdi> × <span className="kx-label-num">{l.quantity}</span></span><span className="kx-label-num">{l.unitMinor === null ? t("care.plans.unpriced") : formatMinor(l.unitMinor * l.quantity, lang, p.estimate.currency)}</span></li>)}</ul>
        <p className="mt-2 flex justify-between border-t pt-2 font-semibold"><span>{t("care.plans.yourShare")}</span><span className="kx-label-num" data-testid="care-plan-total">{money(p.estimate.patientShareMinor ?? p.estimate.totalMinor)}</span></p>
        {p.estimate.validUntil && <p className="mt-1 text-xs text-muted-foreground">{t("care.plans.validUntil", { date: formatDate(p.estimate.validUntil, lang) })}</p>}
      </details>
      {p.state === "PRESENTED" && (p.acceptable === "OK"
        ? <Button onClick={() => { accept.reset(); setOpen(true); }} data-testid="care-plan-accept"><Check aria-hidden="true" />{t("care.plans.accept")}</Button>
        : p.acceptable !== "NOT_PRESENTED" && <p className="text-sm text-muted-foreground" data-testid="care-plan-why">{t(`care.plans.why.${p.acceptable}`)}</p>)}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="care-accept-dialog">
          <DialogHeader><DialogTitle>{t("care.plans.acceptTitle")}</DialogTitle><DialogDescription><bdi>{loc(lang, p.title, p.titleAr)}</bdi> · {money(p.estimate.patientShareMinor ?? p.estimate.totalMinor)}</DialogDescription></DialogHeader>
          {p.acceptanceWording && <p className="rounded-lg bg-muted/60 p-3 text-sm" data-testid="care-accept-wording">{loc(lang, p.acceptanceWording.text, p.acceptanceWording.textAr)}</p>}
          <CareError error={accept.error} />
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>{t("care.bookings.keep")}</Button>
            <Button disabled={accept.isPending} onClick={() => accept.mutate({ providerId, planRef: p.planRef, planVersion: p.version, estimateSha256: p.estimateSha256, dependantId }, { onSuccess: () => setOpen(false) })} data-testid="care-accept-confirm">{t("care.plans.acceptCta")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
export function PlansList({ items, dependantId }: { items: PerProvider<{ plans: CarePlan[] }>[]; dependantId?: string }) {
  const { t } = useTranslation();
  const rows = items.flatMap((p) => (p.unavailable ? [] : (p.plans ?? []).map((plan) => ({ p, plan }))));
  return (
    <div className="space-y-3">
      {items.filter((p) => p.unavailable).map((p) => <Unavailable key={p.providerId} name={p.providerName} code={p.unavailable!} />)}
      {!rows.length && !items.some((p) => p.unavailable) && <p className="text-sm text-muted-foreground" data-testid="care-plans-none">{t("care.plans.none")}</p>}
      {rows.map(({ p, plan }) => <PlanCard key={p.providerId + plan.planRef} p={plan} providerId={p.providerId} providerName={p.providerName} dependantId={dependantId} />)}
    </div>
  );
}

function ProgrammeCard({ p, providerId, dependantId }: { p: CareProgramme; providerId: string; dependantId?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const tick = useTickExercise();
  const a = p.adherence;
  return (
    <article className="space-y-3 rounded-xl border p-4" data-testid="care-programme">
      <div className="flex flex-wrap items-center gap-2"><h3 className="min-w-0 flex-1 font-semibold"><bdi>{loc(lang, p.title, p.titleAr)}</bdi></h3>
        <StatusChip tone={adherenceTone(a.rate)} data-testid="care-adherence">{a.rate === null ? t("care.hep.noRate") : `${t("care.hep.adherence")}: ${t("care.hep.rate", { rate: a.rate })}`}</StatusChip></div>
      <h4 className="text-sm font-semibold">{t("care.hep.today")}</h4>
      {!p.today.length ? <p className="text-sm text-muted-foreground">{t("care.hep.nothingToday")}</p> : (
        <ul className="space-y-2">
          {p.today.map(({ exercise: e, due, done }) => {
            const finished = done >= due;
            return (
              <li key={e.ref} className={cn("flex flex-wrap items-center gap-3 rounded-lg p-3", finished ? "bg-success-soft" : "bg-muted/50")} data-testid="care-exercise">
                <Dumbbell className="h-5 w-5 text-primary" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium"><bdi>{loc(lang, e.name, e.nameAr)}</bdi></p>
                  <p className="text-xs text-muted-foreground">{e.reps ? t("care.hep.sets", { sets: e.sets, reps: e.reps }) : e.holdSeconds ? t("care.hep.hold", { n: e.holdSeconds }) : null} · {t("care.hep.perDay", { n: e.perDay })}{e.notes ? <> · <bdi>{loc(lang, e.notes, e.notesAr)}</bdi></> : null}</p>
                  {e.mediaUrl && e.mediaKind === "IMAGE" && <img src={e.mediaUrl} alt="" className="mt-2 max-h-40 rounded-lg" loading="lazy" />}
                  {e.mediaUrl && e.mediaKind === "VIDEO" && <video src={e.mediaUrl} controls preload="none" className="mt-2 max-h-48 w-full rounded-lg" />}
                </div>
                <span className="text-sm kx-label-num" data-testid="care-exercise-done">{t("care.hep.done", { done, due })}</span>
                {finished ? <StatusChip tone="success">{t("care.hep.allDone")}</StatusChip>
                  : <Button size="sm" disabled={tick.isPending} onClick={() => tick.mutate({ providerId, programmeRef: p.programmeRef, date: p.date, exerciseRef: e.ref, done: 1, dependantId })} data-testid="care-exercise-tick"><Check aria-hidden="true" />{t("care.hep.tick")}<span className="sr-only">: {e.name}</span></Button>}
              </li>
            );
          })}
        </ul>
      )}
      <CareError error={tick.error} />
      <div role="img" aria-label={`${t("care.hep.adherence")}: ${a.rate === null ? t("care.hep.noRate") : t("care.hep.rate", { rate: a.rate })}`} className="flex items-end gap-1.5" data-testid="care-adherence-days">
        {a.byDay.map((d) => { const pct = d.due ? Math.round((d.done / d.due) * 100) : 0; return <span key={d.date} title={`${formatDate(d.date, lang)}: ${d.done}/${d.due}`} className="flex w-6 flex-col items-center gap-1"><span className="flex h-10 w-3 items-end overflow-hidden rounded bg-muted"><span className="w-full bg-primary" style={{ height: `${pct}%` }} /></span><span className="text-[11px] text-muted-foreground" aria-hidden="true">{new Intl.DateTimeFormat(lang.startsWith("ar") ? "ar-EG-u-nu-latn" : "en-GB", { weekday: "narrow", timeZone: "UTC" }).format(new Date(`${d.date}T12:00:00Z`))}</span></span>; })}
      </div>
    </article>
  );
}
export function ProgrammesList({ items, dependantId }: { items: PerProvider<{ programmes: CareProgramme[] }>[]; dependantId?: string }) {
  const { t } = useTranslation();
  const rows = items.flatMap((p) => (p.unavailable ? [] : (p.programmes ?? []).map((g) => ({ p, g }))));
  return (
    <div className="space-y-3">
      {items.filter((p) => p.unavailable).map((p) => <Unavailable key={p.providerId} name={p.providerName} code={p.unavailable!} />)}
      {!rows.length && !items.some((p) => p.unavailable) && <p className="text-sm text-muted-foreground" data-testid="care-hep-none">{t("care.hep.none")}</p>}
      {rows.map(({ p, g }) => <ProgrammeCard key={p.providerId + g.programmeRef} p={g} providerId={p.providerId} dependantId={dependantId} />)}
    </div>
  );
}
export const ICONS = { calendar: <CalendarCheck2 />, forms: <ClipboardList />, plans: <FileSignature />, hep: <Dumbbell />, home: <House /> };
