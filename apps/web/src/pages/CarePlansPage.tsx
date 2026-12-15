import { districtLabel, localizeAddressSummary } from "@/lib/districts";
import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ArrowLeft, Building2, CalendarCheck, CalendarDays, Check, ClipboardList, Home, Repeat } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAddresses, useCarePlans, useCreateCarePlan, usePlanAvailability } from "@/api/home";
import { useSearchDoctors } from "@/api/hooks";
import { ApiError } from "@/api/errors";
import { CardSkeleton, EmptyState, ErrorState, UnavailableState } from "@/components/states";
import { useFeature } from "@/hooks/useFeature";
import { formatDay, formatTime, pick } from "@/lib/format";
import { FormField, PageHeader, StatusChip, type Tone } from "@/components/kit";
import { blocked, needsPerWeek, PLAN_CHOICES, planOf, selectionOf, weeksOf, type PlanAvailability, type PlanChoice } from "@/lib/visit-plans";

const STATUS_TONE: Record<string, Tone> = { REQUESTED: "warning", CONFIRMED: "success", ENDED: "neutral", REJECTED: "danger" };
const WEEKDAYS = [6, 7, 1, 2, 3, 4, 5]; // Saturday first (Egypt); ISO numbers
const tomorrow = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date(Date.now() + 86_400_000));
const selectCls = "h-11 w-full rounded-xl border border-input bg-card px-3 text-sm";

/**
 * Book a nurse (independent or agency) or a physiotherapist: one visit, 1-3 weeks with N visits a week, a monthly subscription, or a number of sessions,
 * at home or (physiotherapy) at the clinic. The times come from the provider's calendar; the suggested times are pre-selected and can be changed.
 * "Let the provider propose" keeps the classic care-plan request. Locked until the plan flags are effective (403 FEATURE_DISABLED -> "awaiting approval").
 */
export default function CarePlansPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const homeFlag = useFeature("kiorly.home_visits");
  const plans = useCarePlans();
  const addrs = useAddresses();
  const [care, setCare] = useState<"HOME_NURSING" | "PHYSIOTHERAPY">("HOME_NURSING");
  const providers = useSearchDoctors({ careType: care, sort: "rating" });
  const create = useCreateCarePlan();
  const avail = usePlanAvailability();
  const [providerId, setProviderId] = useState(""); const [addressId, setAddressId] = useState(""); const [notes, setNotes] = useState("");
  const [where, setWhere] = useState<"HOME" | "IN_CLINIC">("HOME");
  const [choice, setChoice] = useState<PlanChoice>("ONE_TIME");
  const [start, setStart] = useState(tomorrow()); const [perWeek, setPerWeek] = useState(3); const [sessions, setSessions] = useState(6);
  const [weekdays, setWeekdays] = useState<number[]>([]); const [timeOfDay, setTimeOfDay] = useState("");
  const [times, setTimes] = useState<PlanAvailability | null>(null); const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [locked, setLocked] = useState<{ awaiting: boolean } | null>(null);
  const lockedFromList = plans.error instanceof ApiError && plans.error.isFeatureDisabled ? { awaiting: plans.error.isAwaitingApproval } : null;
  const lock = locked ?? lockedFromList ?? (care === "HOME_NURSING" && !homeFlag.enabled ? { awaiting: homeFlag.awaiting } : null);

  const provider = providers.data?.items.find((p) => p.id === providerId);
  const locations = provider?.serviceLocations ?? [];
  const home = where === "HOME";
  const plan = planOf({ choice, startDate: start, perWeek, sessions, weekdays, timeOfDay });
  const reset = () => { setTimes(null); setPicked(new Map()); };
  const wanted = times?.plan.visitsWanted ?? 0;
  const ready = Boolean(providerId && (!home || addressId) && (plan === null || (times && picked.size === wanted)));
  const onFault = (err: unknown) => {
    if (err instanceof ApiError && err.isFeatureDisabled) setLocked({ awaiting: err.isAwaitingApproval });
    else if (err instanceof ApiError && err.code === "OUT_OF_COVERAGE") toast.error(t("hv.outOfCoverageTitle"));
    else toast.error(err instanceof ApiError ? err.message : t("hv.planFailed"));
  };
  const showTimes = () => {
    if (!plan) return;
    avail.mutate({ providerId, location: where, plan } as never, {
      onSuccess: (a) => { const x = a as unknown as PlanAvailability; setTimes(x); setPicked(selectionOf(x, x.suggestion)); },
      onError: onFault,
    });
  };
  const toggle = (date: string, s: string) => setPicked((m) => {
    const n = new Map(m);
    if (n.get(date) === s) n.delete(date); else if (n.has(date)) n.set(date, s); else if (times && !blocked(times, m, date)) n.set(date, s);
    return n;
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { providerId, ...(home ? { addressId } : {}), ...(plan ? { location: where, plan, selectedStarts: [...picked.values()].sort() } : { ...(start ? { preferredStartDate: start } : {}) }), ...(notes.trim() ? { notes: notes.trim() } : {}) };
    create.mutate(body as never, { onSuccess: () => { toast.success(t("hv.planRequested")); setNotes(""); reset(); }, onError: onFault });
  };
  const wd = useMemo(() => new Intl.DateTimeFormat(lang.startsWith("ar") ? "ar-EG" : "en-GB", { weekday: "short", timeZone: "UTC" }), [lang]);
  const chip = (on: boolean) => (on ? "border-primary bg-primary/10 text-primary" : "border-input bg-card hover:bg-muted");

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link to="/account" className="inline-flex min-h-11 items-center gap-2 text-sm text-ocean underline underline-offset-4"><ArrowLeft className="h-4 w-4 rtl-flip" aria-hidden="true" />{t("nav.account")}</Link>
      <PageHeader icon={<ClipboardList />} title={t("hv.carePlans")} badge={<StatusChip tone="info" dot={false}>{t("hv.draftBadge")}</StatusChip>} hint={t("hv.vp.intro")} />
      {lock ? <UnavailableState featureKey={care === "PHYSIOTHERAPY" ? "clinic.session_plans" : "nurse.care_plans"} awaiting={lock.awaiting} /> : (
        <form onSubmit={submit} className="kx-card space-y-5 p-5 sm:p-6" aria-label={t("hv.planRequest")} data-testid="plan-form">
          <h2 className="text-lg">{t("hv.planRequest")}</h2>

          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("hv.vp.careType")}>
            {(["HOME_NURSING", "PHYSIOTHERAPY"] as const).map((c) => (
              <button key={c} type="button" role="radio" aria-checked={care === c} data-testid={`plan-care-${c}`} onClick={() => { setCare(c); setProviderId(""); setWhere("HOME"); reset(); }}
                className={`min-h-12 rounded-xl border px-3 text-sm font-medium transition-colors ${chip(care === c)}`}>{t(`hv.vp.care.${c}`)}</button>
            ))}
          </div>

          <div className="space-y-1"><Label htmlFor="cp-prov">{care === "PHYSIOTHERAPY" ? t("hv.vp.physio") : t("hv.planProvider")}</Label>
            <select id="cp-prov" value={providerId} onChange={(e) => { const p = providers.data?.items.find((x) => x.id === e.target.value); setProviderId(e.target.value); setWhere(care === "HOME_NURSING" || !p || (p.serviceLocations ?? ["IN_CLINIC"]).includes("HOME") ? "HOME" : "IN_CLINIC"); reset(); }} className={selectCls} data-testid="plan-provider">
              <option value="">{t("hv.choose")}</option>{(providers.data?.items ?? []).map((n) => <option key={n.id} value={n.id}>{pick(n, "name", lang)}</option>)}</select>
            {providers.data && providers.data.items.length === 0 && <p className="text-xs text-muted-foreground">{care === "PHYSIOTHERAPY" ? t("hv.vp.noPhysio") : t("hv.noNurses")}</p>}</div>

          {provider && care === "PHYSIOTHERAPY" && locations.includes("HOME") && locations.includes("IN_CLINIC") ? (
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("hv.vp.where")}>
              {(["HOME", "IN_CLINIC"] as const).map((w) => (
                <button key={w} type="button" role="radio" aria-checked={where === w} data-testid={`plan-where-${w}`} onClick={() => { setWhere(w); reset(); }}
                  className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-medium ${chip(where === w)}`}>
                  {w === "HOME" ? <Home className="h-4 w-4" aria-hidden="true" /> : <Building2 className="h-4 w-4" aria-hidden="true" />}{t(`hv.vp.at.${w}`)}</button>
              ))}
            </div>
          ) : null}

          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold">{t("hv.vp.howMany")}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("hv.vp.howMany")}>
              {PLAN_CHOICES.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={choice === c} data-testid={`plan-choice-${c}`} onClick={() => { setChoice(c); reset(); }}
                  className={`min-h-14 rounded-xl border px-3 py-2 text-start text-sm transition-colors ${chip(choice === c)} ${c === "PROPOSE" ? "col-span-2 sm:col-span-3" : ""}`}>
                  <span className="block font-medium">{t(`hv.vp.choice.${c}`)}</span><span className="block text-xs text-muted-foreground">{t(`hv.vp.hint.${c}`)}</span></button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <FormField label={plan ? t("hv.vp.startFrom") : t("hv.planStart")}><Input type="date" value={start} min={tomorrow()} onChange={(e) => { setStart(e.target.value); reset(); }} /></FormField>
              {needsPerWeek(choice) || choice === "SESSIONS" ? (
                <FormField label={choice === "SESSIONS" ? t("hv.vp.maxPerWeek") : t("hv.vp.perWeek")}>
                  <select value={perWeek} onChange={(e) => { setPerWeek(Number(e.target.value)); reset(); }} className={selectCls} data-testid="plan-per-week">
                    {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{t("hv.vp.perWeekN", { count: n })}</option>)}</select>
                </FormField>
              ) : null}
              {choice === "SESSIONS" ? <FormField label={t("hv.vp.sessions")}><Input type="number" min={1} max={60} value={sessions} onChange={(e) => { setSessions(Math.max(1, Math.min(60, Number(e.target.value) || 1))); reset(); }} /></FormField> : null}
            </div>
            {plan && choice !== "ONE_TIME" ? (
              <div className="space-y-2"><p className="text-sm text-muted-foreground">{t("hv.vp.days")}</p>
                <div className="flex flex-wrap gap-2">{WEEKDAYS.map((d) => (
                  <button key={d} type="button" aria-pressed={weekdays.includes(d)} onClick={() => { setWeekdays((w) => (w.includes(d) ? w.filter((x) => x !== d) : [...w, d])); reset(); }}
                    className={`min-h-11 min-w-14 rounded-full border px-3 text-sm ${weekdays.includes(d) ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card hover:bg-muted"}`}>{wd.format(new Date(Date.UTC(2024, 0, d)))}</button>
                ))}</div></div>
            ) : null}
            {plan ? <FormField label={t("hv.vp.time")}><Input type="time" value={timeOfDay} onChange={(e) => { setTimeOfDay(e.target.value); reset(); }} className="sm:max-w-48" /></FormField> : null}
            {choice === "MONTHLY" ? <p className="flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-sm"><Repeat className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("hv.vp.monthlyNote")}</p> : null}
            {plan ? <Button type="button" variant="outline" disabled={!providerId || avail.isPending} onClick={showTimes} data-testid="plan-times"><CalendarDays className="h-4 w-4" aria-hidden="true" />{t("hv.vp.showTimes")}</Button> : null}
          </fieldset>

          {times ? (
            <section className="space-y-3" aria-labelledby="cp-times-h" data-testid="plan-calendar">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="cp-times-h" className="text-sm font-semibold">{t("hv.vp.pick")}</h3>
                <span className={`rounded-full px-3 py-1 text-sm font-semibold tabular-nums ${picked.size === wanted ? "bg-primary/10 text-primary" : "bg-muted"}`} aria-live="polite">{t("hv.vp.chosen", { n: picked.size, total: wanted })}</span>
              </div>
              {times.shortfall > 0 ? <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="status">{t("hv.vp.shortfall", { count: times.shortfall })}</p> : null}
              {times.plan.perWeek ? <p className="text-sm text-muted-foreground">{t("hv.vp.weekRule", { count: times.plan.perWeek })}</p> : null}
              {weeksOf(times).map((w, _i, all) => (
                <div key={w.index} className="space-y-2">
                  {all.length > 1 ? <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("hv.vp.week", { n: w.index + 1 })}</p> : null}
                  <ul className="grid gap-2 sm:grid-cols-2">{w.days.map((d) => {
                    const chosen = picked.get(d.date); const why = blocked(times, picked, d.date); const label = formatDay(`${d.date}T10:00:00Z`, lang);
                    return (
                      <li key={d.date} className={`rounded-xl border p-2.5 ${chosen ? "border-primary bg-primary/5" : "bg-card"}`}>
                        <p className="mb-1.5 flex items-center justify-between text-sm font-medium"><span>{label}</span>{chosen ? <Check className="h-4 w-4 text-primary" aria-label={t("hv.vp.dayChosen")} /> : null}</p>
                        {d.slots.length === 0 ? <p className="text-xs text-muted-foreground">{t("hv.vp.full")}</p> : (
                          <div className="flex flex-wrap gap-1.5">{d.slots.map((s) => {
                            const on = chosen === s.startsAt;
                            return <button key={s.startsAt} type="button" aria-pressed={on} disabled={!on && !chosen && why !== null} onClick={() => toggle(d.date, s.startsAt)} aria-label={`${label} ${formatTime(s.startsAt, lang)}`}
                              className={`min-h-10 rounded-lg border px-2.5 text-sm tabular-nums ${on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:bg-muted"} disabled:cursor-not-allowed disabled:opacity-40`}>{formatTime(s.startsAt, lang)}</button>;
                          })}</div>
                        )}
                      </li>
                    );
                  })}</ul>
                </div>
              ))}
            </section>
          ) : null}

          {home ? (
            <div className="space-y-1"><Label htmlFor="cp-addr">{t("hv.visitAddress")}</Label>
              <select id="cp-addr" value={addressId} onChange={(e) => setAddressId(e.target.value)} className={selectCls} data-testid="plan-address">
                <option value="">{t("hv.choose")}</option>{(addrs.data ?? []).map((a) => <option key={a.id} value={a.id}>{localizeAddressSummary(a.summary, i18n.language)}</option>)}</select>
              {addrs.data && addrs.data.length === 0 && <Link to="/account/addresses" className="text-xs text-ocean underline underline-offset-4">{t("hv.addAddress")}</Link>}</div>
          ) : null}
          <FormField label={t("hv.planNotes")}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></FormField>
          <Button type="submit" disabled={!ready || create.isPending} data-testid="plan-submit">{plan ? t("hv.vp.request", { count: wanted || 1 }) : t("hv.planSubmit")}</Button>
        </form>
      )}
      <h2 className="text-lg">{t("hv.myPlans")}</h2>
      {plans.isLoading ? <CardSkeleton rows={1} /> : lockedFromList ? null : plans.error ? <ErrorState error={plans.error} onRetry={() => void plans.refetch()} /> : plans.data!.length === 0 ? (
        <EmptyState icon={<ClipboardList className="h-10 w-10" aria-hidden="true" />} title={t("hv.noPlans")} />
      ) : (
        <ul className="space-y-3">{plans.data!.map((p) => (
          <li key={p.id} className="kx-card space-y-3 p-4" data-testid="plan-row"><div className="flex items-center justify-between gap-3"><p className="flex items-center gap-2 font-semibold"><CalendarCheck className="h-4 w-4 text-primary" aria-hidden="true" />{p.planKind ? t(`hv.vp.kind.${p.planKind}`) : districtLabel(p.district, i18n.language)}</p><StatusChip tone={STATUS_TONE[p.status] ?? "neutral"}>{t(`hv.planStatus.${p.status}`)}</StatusChip></div>
            {p.location ? <p className="text-xs text-muted-foreground">{t(`hv.vp.at.${p.location}`)}{p.district ? ` · ${districtLabel(p.district, i18n.language)}` : ""}</p> : null}
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="presentation" aria-hidden="true"><div className="h-full rounded-full bg-linear-to-r from-primary to-ocean" style={{ width: `${p.visits.length ? Math.round((p.completedVisits / p.visits.length) * 100) : 0}%` }} /></div>
            <p className="text-sm text-muted-foreground">{t("hv.planVisits", { done: p.completedVisits, total: p.visits.length })}{p.visits[0] && ` · ${formatDay(p.visits[0].startsAt, lang)}`}</p></li>
        ))}</ul>
      )}
    </div>
  );
}
