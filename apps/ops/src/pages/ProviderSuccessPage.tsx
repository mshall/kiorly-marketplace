import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { HeartPulse, Play, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatCard, StatusChip, type Tone } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { useEffectiveness, useEvaluate, useSetPreference, useSuccess, type Rate, type SuccessOrg } from "@/api/onboardingKpis";

const healthTone = (s: number): Tone => (s >= 80 ? "success" : s >= 50 ? "warning" : "danger");

function RateCell({ r }: { r: Rate }) {
  const { t } = useTranslation();
  return <span className="kx-label-num">{r.resolvedPct === null ? <span className="text-muted-foreground">{r.n ? t("ps.tooFew") : "—"}</span> : `${r.resolvedPct}%`} <span className="text-xs text-muted-foreground">(n={r.n})</span></span>;
}

function ConsentDialog({ org, onClose }: { org: SuccessOrg | null; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useSetPreference(); const [source, setSource] = useState("");
  return (
    <Dialog open={!!org} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="ps-consent-dialog">
        <DialogHeader><DialogTitle>{t("ps.recordConsent")}</DialogTitle><DialogDescription><bdi>{org?.name ?? org?.orgRef}</bdi></DialogDescription></DialogHeader>
        <div className="space-y-1"><Label htmlFor="ps-source">{t("ps.source")}</Label><Textarea id="ps-source" value={source} maxLength={200} onChange={(e) => setSource(e.target.value)} /></div>
        <DialogFooter className="gap-2"><Button variant="outline" onClick={onClose}>{t("ps.cancel")}</Button>
          <Button disabled={m.isPending || source.trim().length < 5} onClick={() => org && m.mutate({ orgRef: org.orgRef, consent: true, source: source.trim() }, { onSuccess: () => { setSource(""); onClose(); }, onError: (e) => toast.error(e instanceof ApiError ? e.code : String(e)) })}>{t("ps.save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** `/provider-success`: OB-36 setup gaps after activation, reminders with consent, caps and opt-out, and whether reminders help. */
export default function ProviderSuccessPage() {
  const { t, i18n } = useTranslation();
  const q = useSuccess(); const eff = useEffectiveness(); const ev = useEvaluate(); const pref = useSetPreference();
  const [consentFor, setConsentFor] = useState<SuccessOrg | null>(null);
  const off = q.error instanceof ApiError && q.error.code === "FEATURE_DISABLED";
  const d = q.data;
  return (
    <div className="space-y-6" data-testid="ops-provider-success">
      <PageHeader title={t("ps.title")} hint={t("ps.hint")} icon={<HeartPulse />} actions={<Button onClick={() => ev.mutate(undefined, { onSuccess: () => toast.success(t("ps.evaluated")) })} disabled={ev.isPending || off} data-testid="ps-evaluate"><Play className="h-4 w-4" aria-hidden="true" />{t("ps.evaluate")}</Button>} />
      {q.isLoading ? <CardSkeleton rows={4} /> : off ? <UnavailableState featureKey="kiorly.provider_success" /> : !d ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (<>
        <div className="flex flex-wrap items-center gap-2">
          <p data-testid="ps-nudges-state" className={d.nudgesEnabled ? "rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100" : "rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100"}>{d.nudgesEnabled ? t("ps.nudgesOn") : t("ps.nudgesOff")}</p>
          <span className="text-xs text-muted-foreground">{t("ps.rules", { cooldown: d.config.perSignalCooldownDays, max: d.config.maxPerOrgPer30Days, holdout: d.config.holdoutPct })}</span>
        </div>
        <section aria-labelledby="ps-sig-h" className="space-y-3">
          <h2 id="ps-sig-h" className="text-base font-semibold">{t("ps.signals")}</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">{d.bySignal.map((s) => <StatCard key={s.signal} label={t(`ps.sig.${s.signal}`)} value={s.open} tone={s.open ? "warn" : undefined} />)}</div>
          {d.nudges30d.length > 0 && <p className="text-xs text-muted-foreground">{t("ps.nudges30d")}: {d.nudges30d.map((n) => `${t(`ps.status.${n.status}`)} ${n.count}`).join(" · ")}</p>}
        </section>
        <section aria-labelledby="ps-orgs-h" className="space-y-3">
          <h2 id="ps-orgs-h" className="text-base font-semibold">{t("ps.orgs")}</h2>
          {d.organisations.length === 0 ? <p className="text-sm text-muted-foreground">{t("ps.none")}</p> : (
            <ul className="grid gap-3 md:grid-cols-2" data-testid="ps-orgs">{d.organisations.map((o) => (
              <li key={o.orgRef} className="kx-card space-y-3 p-4" data-testid="ps-org">
                <div className="flex items-start gap-3">
                  <div className="grid h-12 w-12 shrink-0 place-items-center rounded-full border-4 border-current text-sm font-semibold" style={{ color: `hsl(var(--${healthTone(o.healthScore) === "success" ? "success" : healthTone(o.healthScore) === "warning" ? "warning" : "destructive"}))` }} aria-label={`${t("ps.col.health")}: ${o.healthScore}`}><span className="kx-label-num text-foreground">{o.healthScore}</span></div>
                  <div className="min-w-0 flex-1"><p className="font-semibold"><bdi>{(i18n.language.startsWith("ar") ? o.nameAr : o.name) ?? o.name ?? o.orgRef}</bdi></p><p className="text-xs text-muted-foreground">{o.name ? <><code>{o.orgRef}</code> · </> : null}{o.product}</p></div>
                  <StatusChip tone={o.optedOut ? "neutral" : o.consent ? "success" : "warning"}>{o.optedOut ? t("ps.consent.out") : o.consent ? t("ps.consent.yes") : t("ps.consent.no")}</StatusChip>
                </div>
                <div className="flex flex-wrap gap-1.5">{o.signals.map((s) => <StatusChip key={s.id} tone="warning" dot={false}>{t(`ps.sig.${s.signal}`)}{s.cohort === "HOLDOUT" ? ` · ${t("ps.holdout")}` : ""}{s.nudges ? ` · ${s.nudges}×` : ""}</StatusChip>)}</div>
                <div className="flex flex-wrap gap-2">
                  {!o.consent && !o.optedOut && <Button size="sm" variant="outline" onClick={() => setConsentFor(o)}>{t("ps.recordConsent")}</Button>}
                  {!o.optedOut && <Button disabled={pref.isPending} size="sm" variant="ghost" onClick={() => pref.mutate({ orgRef: o.orgRef, optOut: true })}>{t("ps.optOut")}</Button>}
                </div>
              </li>))}</ul>
          )}
        </section>
        {eff.data && (
          <section aria-labelledby="ps-eff-h" className="kx-card space-y-3 p-5" data-testid="ps-effect">
            <h2 id="ps-eff-h" className="flex items-center gap-2 text-base font-semibold"><Sparkles className="h-4 w-4" aria-hidden="true" />{t("ps.effect")}</h2>
            <p className="text-xs text-muted-foreground">{t("ps.effectHint", { d: eff.data.resolveWithinDays })}</p>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("ps.effect")}><table className="w-full text-sm">
              <caption className="sr-only">{t("ps.effect")}</caption>
              <thead><tr className="border-b text-xs text-muted-foreground"><th scope="col" className="px-3 py-2 text-start font-medium"></th><th scope="col" className="px-3 py-2 text-start font-medium">{t("ps.nudged")}</th><th scope="col" className="px-3 py-2 text-start font-medium">{t("ps.control")}</th><th scope="col" className="px-3 py-2 text-start font-medium">{t("ps.uplift")}</th></tr></thead>
              <tbody>{[{ signal: "ALL", ...eff.data.overall }, ...eff.data.bySignal].map((r) => (
                <tr key={r.signal} className="border-b last:border-0"><th scope="row" className="px-3 py-2 text-start font-medium">{r.signal === "ALL" ? t("obk.all") : t(`ps.sig.${r.signal}`)}</th><td className="px-3 py-2"><RateCell r={r.nudged} /></td><td className="px-3 py-2"><RateCell r={r.holdout} /></td><td className="kx-label-num px-3 py-2">{r.upliftPoints === null ? "—" : t("ps.points", { v: r.upliftPoints })}</td></tr>))}</tbody>
            </table></div>
          </section>
        )}
      </>)}
      <ConsentDialog key={consentFor?.orgRef ?? "none"} org={consentFor} onClose={() => setConsentFor(null)} />
    </div>
  );
}
