// Trust Center, service status board and guest support path (Depth Master 03.3). Every figure on these screens comes from the API or is absent;
// nothing is estimated, and an unmeasured component reads "unknown".
import { useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, CircleHelp, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLookupGuestTicket, useOpenGuestTicket, usePublicStatus, useSupportPolicy, type ComponentState, type GuestTicketBody } from "@/api/services";
import { useMarket } from "@/components/MarketSelector";
import { cn } from "@/lib/utils";
import { trustCopy } from "./trust-copy";

const useCopy = () => { const { i18n } = useTranslation(); return { c: trustCopy(i18n.language), ar: i18n.language.startsWith("ar"), lang: i18n.language }; };

const TONE: Record<ComponentState, string> = {
  OPERATIONAL: "border-success/40 bg-success-soft text-foreground",
  DEGRADED: "border-warning/40 bg-warning-soft text-foreground",
  OUTAGE: "border-destructive/40 bg-destructive/10 text-foreground",
  MAINTENANCE: "border-info/30 bg-info-soft text-foreground",
  UNKNOWN: "border-border bg-muted text-foreground",
};
function StateChip({ state, label }: { state: ComponentState; label: string }) {
  const Icon = state === "OPERATIONAL" ? ShieldCheck : state === "MAINTENANCE" ? Wrench : state === "UNKNOWN" ? CircleHelp : ShieldAlert;
  return <span className={cn("inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold", TONE[state])} data-state={state}><Icon className="h-4 w-4" aria-hidden="true" />{label}</span>;
}

const ago = (secs: number, lang: string) => {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  if (secs < 90) return rtf.format(-Math.max(1, Math.round(secs)), "second");
  if (secs < 5400) return rtf.format(-Math.round(secs / 60), "minute");
  if (secs < 129600) return rtf.format(-Math.round(secs / 3600), "hour");
  return rtf.format(-Math.round(secs / 86400), "day");
};

/** Trust Center: links only, each marked published or awaiting approval. */
export function TrustCenter() {
  const { c } = useCopy();
  return (
    <section aria-label="Trust Center" className="space-y-5" data-testid="trust-center">
      <ul className="grid gap-4 sm:grid-cols-2">
        {c.trust.sections.map((s) => (
          <li key={s.id} className="kx-lp-glass space-y-2 p-5" data-testid={`trust-${s.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-semibold">{s.t}</h3>
              <span className={cn("rounded-full border px-2.5 py-0.5 text-xs font-semibold", s.state === "published" ? "border-success/35 bg-success-soft" : "border-warning/40 bg-warning-soft")}>{s.state === "published" ? c.trust.published : c.trust.pending}</span>
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">{s.b}</p>
            <Link to={s.to} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary underline underline-offset-4">{c.trust.open}<ArrowRight className="rtl-flip h-4 w-4" aria-hidden="true" /></Link>
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">{c.trust.foot}</p>
    </section>
  );
}

/** Measured component health with freshness and history. */
export function StatusBoard() {
  const { c, ar, lang } = useCopy();
  const market = useMarket();
  const q = usePublicStatus(market);
  if (q.isLoading) return <p role="status" className="text-muted-foreground" data-testid="status-loading">{c.status.loading}</p>;
  if (q.isError || !q.data) return <p role="alert" className="rounded-xl border border-warning/40 bg-warning-soft p-4" data-testid="status-failed">{c.status.failed}</p>;
  const d = q.data;
  const fmt = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Cairo" });
  const comp = c.status.components as Record<string, string>;
  return (
    <div className="space-y-10" data-testid="status-board">
      <section aria-labelledby="st-overall" className="space-y-3">
        <h2 id="st-overall" className="kx-lp-section-title">{c.status.componentTitle}</h2>
        <p className="flex flex-wrap items-center gap-3"><StateChip state={d.overall} label={c.status.overall[d.overall]} /><span className="text-sm text-muted-foreground">{c.status.asOf}: {fmt.format(new Date(d.asOf))}</span></p>
        <ul className="divide-y rounded-2xl border bg-card" data-testid="status-components">
          {d.components.map((x) => (
            <li key={x.component} className="grid gap-2 p-4 sm:grid-cols-[1fr_auto] sm:items-center" data-testid={`status-${x.component}`}>
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">{comp[x.component] ?? x.component}</p>
                <p className="text-sm text-muted-foreground">
                  {x.lastMeasuredAt === null ? c.status.never : <>{c.status.measuredAgo}: {ago(x.freshnessSeconds ?? 0, lang)}{!x.fresh && <> · {c.status.stale}</>}</>}
                </p>
                {x.sampledAvailability !== null
                  ? <p className="text-sm text-muted-foreground">{c.status.sampled}: <span className="kx-label-num font-semibold">{x.sampledAvailability}%</span> ({x.sampleCount} {c.status.samples})</p>
                  : x.lastMeasuredAt !== null && <p className="text-sm text-muted-foreground">{c.status.fewSamples}</p>}
                {x.activeEvent && <p className="text-sm font-medium">{ar ? x.activeEvent.titleAr : x.activeEvent.titleEn}</p>}
              </div>
              <StateChip state={x.state} label={c.status.state[x.state]} />
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="st-market" className="space-y-2 rounded-2xl border bg-card p-5" data-testid="status-market">
        <h2 id="st-market" className="text-lg font-semibold">{c.status.marketTitle}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{c.status.marketBody}</p>
        {d.market && <p className="text-sm font-medium">{(c.status.marketNow as Record<string, string>)[d.market.state] ?? ""}</p>}
      </section>

      <section id="incidents" aria-labelledby="st-history" className="scroll-mt-24 space-y-3">
        <h2 id="st-history" className="kx-lp-section-title">{c.status.historyTitle}</h2>
        {d.history.length === 0 ? <p className="text-muted-foreground" data-testid="status-history-empty">{c.status.historyEmpty}</p> : (
          <ol className="space-y-3" data-testid="status-history">
            {d.history.map((e) => (
              <li key={e.id} className="space-y-1 rounded-2xl border bg-card p-4">
                <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><span className="font-semibold text-foreground">{e.kind === "MAINTENANCE" ? c.status.maintenance : c.status.incident}</span>·<span>{comp[e.component] ?? e.component}</span>·<span>{fmt.format(new Date(e.startsAt))}</span>·<span>{e.resolvedAt ? c.status.resolved : c.status.ongoing}</span></p>
                <p className="font-semibold">{ar ? e.titleAr : e.titleEn}</p>
                {(ar ? e.bodyAr : e.bodyEn) && <p className="text-sm leading-relaxed text-muted-foreground">{ar ? e.bodyAr : e.bodyEn}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>
      <p><Link to="/support" className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary underline underline-offset-4">{c.status.report}<ArrowRight className="rtl-flip h-4 w-4" aria-hidden="true" /></Link></p>
    </div>
  );
}

/** What the public may be told about support: approved values, or "not announced yet". */
export function SupportFacts({ only }: { only?: "complaint" | "refund" }) {
  const { c, ar } = useCopy();
  const market = useMarket();
  const q = useSupportPolicy(market);
  const p = q.data;
  const hours = p?.approved ? (ar ? p.hoursAr : p.hoursEn) : null;
  const val = (n: number | null | undefined, unit: string) => (p?.approved && n != null ? `${n} ${unit}` : c.support.notAnnounced);
  const rows: [string, string, string][] = only === "refund" ? [["refund", c.support.refund, val(p?.refundDays, c.support.daysUnit)]]
    : only === "complaint" ? [["complaint", c.support.complaint, val(p?.complaintDays, c.support.daysUnit)]]
    : [["owner", c.support.owner, c.support.ownerValue], ["escalation", c.support.escalation, c.support.escalationValue], ["hours", c.support.hours, hours ?? c.support.notAnnounced], ["response", c.support.response, val(p?.firstResponseHours, c.support.hoursUnit)], ["complaint", c.support.complaint, val(p?.complaintDays, c.support.daysUnit)], ["refund", c.support.refund, val(p?.refundDays, c.support.daysUnit)]];
  return (
    <section aria-labelledby="sf-title" className="space-y-3" data-testid="support-facts">
      <h2 id="sf-title" className="kx-lp-section-title">{c.support.facts}</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        {rows.map(([k, t, v]) => <div key={k} className="rounded-2xl border bg-card p-4" data-testid={`fact-${k}`}><dt className="text-sm text-muted-foreground">{t}</dt><dd className="mt-1 font-semibold">{v}</dd></div>)}
      </dl>
    </section>
  );
}

/** A guest who cannot sign in opens a request and follows it with the reference. No account, no free text, no health data. */
export function GuestSupport() {
  const { c, lang } = useCopy();
  const id = useId();
  const open = useOpenGuestTicket();
  const look = useLookupGuestTicket();
  const [category, setCategory] = useState<GuestTicketBody["category"]>("LOCKED_OUT");
  const [contact, setContact] = useState("");
  const [consent, setConsent] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [lref, setLref] = useState("");
  const [lcontact, setLcontact] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!consent || !contact.trim()) { setInvalid(true); return; }
    setInvalid(false);
    open.mutate({ category, contact: contact.trim(), consent: true, locale: lang.startsWith("ar") ? "ar" : "en" }, { onError: (err) => { if ((err as Error).message === "400") setInvalid(true); } });
  };
  const view = look.data;
  return (
    <div className="space-y-10" data-testid="guest-support">
      <SupportFacts />
      <section aria-labelledby={`${id}-t`} className="kx-card space-y-4 p-5 sm:p-6">
        <h2 id={`${id}-t`} className="text-xl font-semibold">{c.support.title}</h2>
        <p className="text-muted-foreground">{c.support.lead}</p>
        {open.isSuccess ? (
          <div role="status" className="space-y-2 rounded-xl border border-success/40 bg-success-soft p-4" data-testid="guest-done">
            <p className="font-semibold">{c.support.done}</p>
            <p>{c.support.ref}: <span className="kx-label-num font-mono text-lg font-bold" dir="ltr" data-testid="guest-ref">{open.data.ref}</span></p>
            <p className="text-sm text-muted-foreground">{c.support.keep}</p>
          </div>
        ) : (
          <form onSubmit={submit} className="max-w-md space-y-4" noValidate data-testid="guest-form">
            <fieldset className="space-y-2"><legend className="text-sm font-medium">{c.support.category}</legend>
              <div className="grid gap-2">{(Object.keys(c.support.cats) as GuestTicketBody["category"][]).map((k) => (
                <label key={k} className="flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm"><input type="radio" name={`${id}-cat`} checked={category === k} onChange={() => setCategory(k)} className="h-4 w-4" data-testid={`guest-cat-${k}`} />{c.support.cats[k]}</label>
              ))}</div>
            </fieldset>
            <div className="space-y-1.5"><Label htmlFor={`${id}-c`}>{c.support.contact}</Label>
              <Input id={`${id}-c`} value={contact} onChange={(e) => setContact(e.target.value)} dir="ltr" inputMode="email" autoComplete="email tel" aria-invalid={invalid || undefined} aria-describedby={`${id}-h`} data-testid="guest-contact" />
              <p id={`${id}-h`} className="text-xs text-muted-foreground">{c.support.contactHint}</p></div>
            <label className="flex min-h-11 items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5" data-testid="guest-consent" /><span>{c.support.consent}</span></label>
            {(invalid || open.isError) && <p role="alert" className="text-sm text-destructive" data-testid="guest-error">{invalid ? c.support.invalid : (open.error as Error).message === "429" ? c.support.tooMany : c.support.failed}</p>}
            <Button type="submit" disabled={open.isPending} data-testid="guest-submit">{open.isPending ? c.support.sending : c.support.submit}</Button>
          </form>
        )}
        <p className="text-sm font-medium">{c.support.emergency}</p>
      </section>

      <section aria-labelledby={`${id}-l`} className="space-y-3">
        <h2 id={`${id}-l`} className="kx-lp-section-title">{c.support.lookupTitle}</h2>
        <form onSubmit={(e) => { e.preventDefault(); look.mutate({ ref: lref.trim(), contact: lcontact.trim() }); }} className="grid max-w-md gap-3" data-testid="lookup-form">
          <div className="space-y-1.5"><Label htmlFor={`${id}-lr`}>{c.support.lookupRef}</Label><Input id={`${id}-lr`} value={lref} onChange={(e) => setLref(e.target.value)} dir="ltr" placeholder="KS-XXXX-XXXX" data-testid="lookup-ref" /></div>
          <div className="space-y-1.5"><Label htmlFor={`${id}-lc`}>{c.support.lookupContact}</Label><Input id={`${id}-lc`} value={lcontact} onChange={(e) => setLcontact(e.target.value)} dir="ltr" data-testid="lookup-contact" /></div>
          <Button type="submit" variant="outline" disabled={look.isPending || !lref.trim() || !lcontact.trim()} data-testid="lookup-submit">{c.support.lookup}</Button>
        </form>
        {look.isError && <p role="alert" className="text-sm text-destructive" data-testid="lookup-miss">{c.support.lookupMiss}</p>}
        {view && (
          <dl className="grid max-w-md gap-2 rounded-2xl border bg-card p-4 text-sm" data-testid="lookup-result">
            <div><dt className="text-muted-foreground">{c.support.lookupRef}</dt><dd className="kx-label-num font-mono font-semibold" dir="ltr">{view.ref}</dd></div>
            <div><dt className="text-muted-foreground">{c.support.category}</dt><dd className="font-semibold">{(c.support.cats as Record<string, string>)[view.category] ?? view.category}</dd></div>
            <div><dt className="text-muted-foreground">{c.support.statusLabel}</dt><dd className="font-semibold" data-testid="lookup-status">{(c.support.status as Record<string, string>)[view.status] ?? view.status}</dd></div>
            <div><dt className="text-muted-foreground">{c.support.owner}</dt><dd className="font-semibold">{(c.support.owners as Record<string, string>)[view.owner] ?? view.owner}</dd></div>
            <div><dt className="text-muted-foreground">{c.support.level}</dt><dd className="kx-label-num font-semibold">{view.escalationLevel}</dd></div>
            {view.complaintStatus && <div><dt className="text-muted-foreground">{c.support.complaint}</dt><dd className="font-semibold">{(c.support.complaintStatus as Record<string, string>)[view.complaintStatus] ?? view.complaintStatus}</dd></div>}
            {view.refundStatus && <div><dt className="text-muted-foreground">{c.support.refund}</dt><dd className="font-semibold">{(c.support.refundStatus as Record<string, string>)[view.refundStatus] ?? view.refundStatus}{view.refundTimelineDays != null && ` · ${c.support.refundTimeline}: ${view.refundTimelineDays} ${c.support.daysUnit}`}</dd></div>}
          </dl>
        )}
      </section>
    </div>
  );
}
