import { useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { pushMarketingEvent } from "@/lib/marketing-events";
import { useLaunchInterest } from "@/api/services";
import { useSpecialties } from "@/api/hooks";
import { regionName, useMarket } from "@/components/MarketSelector";
import { StateArt } from "@/components/kit";
import { areaLabel } from "@/lib/areas";
import { specialtyLabel } from "@/lib/specialties";

/** The ONE prelaunch / coverage view. It never prints a count and never promises a booking.
 *  Closed market → launch notification (`kind=LAUNCH`); limited pilot → coverage discovery (`kind=COVERAGE`).
 *  `inline`: compact home-page lead (no art, no heading level), same form and same consent. */
export function PrelaunchPanel({
  service = "any",
  kind = "LAUNCH",
  district,
  specialty,
  area,
  variant = "card",
  /** When the global market strip already states availability, hide title/body so one message paints on search. */
  companionStrip = false,
}: {
  service?: string;
  kind?: "LAUNCH" | "COVERAGE";
  district?: string;
  specialty?: string;
  area?: string;
  variant?: "card" | "inline";
  companionStrip?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const market = useMarket();
  const country = regionName(market, i18n.language);
  const specialties = useSpecialties();
  const intentParts: string[] = [];
  if (specialty) intentParts.push(specialtyLabel(specialty, i18n.language, specialties.data)); // never the raw code, even before GET /specialties answers
  if (area) intentParts.push(areaLabel(area, i18n.language));
  const intent = intentParts.length ? intentParts.join(i18n.language.startsWith("ar") ? " · " : " · ") : undefined;
  const [open, setOpen] = useState(false);
  const [contact, setContact] = useState("");
  const [consent, setConsent] = useState(false);
  const [marketing, setMarketing] = useState(false); // a separate, optional tick, never bundled with the launch notice
  const [invalid, setInvalid] = useState(false);
  const m = useLaunchInterest();
  const id = useId();
  const inline = variant === "inline";
  const stripTwin = companionStrip && !inline;
  const copy = kind === "COVERAGE" ? "sr.coverage" : "sr.prelaunch";
  const exploreTo = "/discover";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setInvalid(false);
    if (!consent || !contact.trim()) { setInvalid(true); return; }
    m.mutate(
      { market, service, district, kind, contact: contact.trim(), consent: true, marketingConsent: marketing, locale: i18n.language.startsWith("ar") ? "ar" : "en" },
      {
        onSuccess: () => pushMarketingEvent("waitlist_optin", { surface: "search", platform: "web", locale: i18n.language.startsWith("ar") ? "ar" : "en" }),
        onError: (err) => { if ((err as Error).message === "400") setInvalid(true); },
      },
    );
  };
  return (
    <section
      className={inline ? "flex flex-col items-start gap-3" : "kx-card flex flex-col items-center gap-4 px-6 py-10 text-center"}
      aria-labelledby={`${id}-t`}
      data-testid={inline ? "prelaunch-inline" : "prelaunch-panel"}
      data-kind={kind}
    >
      {!inline && <StateArt kind="empty" />}
      {stripTwin
        ? <h2 id={`${id}-t`} className="sr-only">{t(`${copy}.actionOnly`)}</h2>
        : inline
          ? <p id={`${id}-t`} className="text-lg font-semibold sm:text-xl">{t(`${copy}.title`, { country })}</p>
          : <h2 id={`${id}-t`} className="text-xl">{t(`${copy}.title`, { country })}</h2>}
      {!inline && !stripTwin && <p className="max-w-md text-sm text-muted-foreground">{t(`${copy}.body`)}</p>}
      {intent && !inline && !m.isSuccess && (
        <div className="max-w-md space-y-1" data-testid="prelaunch-intent">
          <p className="text-sm font-medium">{t(`${copy}.intentLine`, { intent })}</p>
          <p className="text-xs text-muted-foreground">{t(`${copy}.intentNote`, { country })}</p>
        </div>
      )}
      {m.isSuccess ? (
        <p role="status" className="rounded-xl border border-success/40 bg-success-soft px-4 py-3 text-sm" data-testid="prelaunch-done">
          {t(intent ? `${copy}.doneIntent` : `${copy}.done`, { country, intent: intent ?? "" })} <span className="block text-xs text-muted-foreground">{t(`${copy}.withdraw`)}</span>
        </p>
      ) : open ? (
        <form onSubmit={submit} className="w-full max-w-sm space-y-3 text-start" noValidate data-testid="prelaunch-form">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-c`}>{t(`${copy}.contact`)}</Label>
            <Input id={`${id}-c`} value={contact} onChange={(e) => setContact(e.target.value)} inputMode="email" autoComplete="email tel" dir="ltr" aria-invalid={invalid || undefined} aria-describedby={`${id}-h`} data-testid="prelaunch-contact" />
            <p id={`${id}-h`} className="text-xs text-muted-foreground">{t(`${copy}.contactHint`)}</p>
          </div>
          <fieldset className="space-y-1">
            <legend className="text-xs font-medium text-muted-foreground">{t(`${copy}.consentGroup`)}</legend>
            <label className="flex min-h-11 items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5" data-testid="prelaunch-consent" /><span>{t(`${copy}.consent`, { country })}</span></label>
          </fieldset>
          <fieldset className="space-y-1 border-t pt-2">
            <legend className="text-xs font-medium text-muted-foreground">{t(`${copy}.marketingGroup`)}</legend>
            <label className="flex min-h-11 items-start gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} className="mt-1 h-5 w-5" data-testid="prelaunch-marketing" /><span>{t(`${copy}.marketing`)}</span></label>
          </fieldset>
          {(invalid || m.isError) && <p role="alert" className="text-sm text-destructive" data-testid="prelaunch-error">{invalid ? t(`${copy}.invalid`) : t(`${copy}.failed`)}</p>}
          <Button type="submit" className="w-full" disabled={m.isPending} data-testid="prelaunch-submit">{m.isPending ? t(`${copy}.sending`) : t(`${copy}.submit`)}</Button>
        </form>
      ) : (
        <div className={`flex flex-wrap items-center gap-3${inline ? "" : " justify-center"}`}>
          <Button onClick={() => setOpen(true)} data-testid="prelaunch-notify"><BellRing className="h-4 w-4" aria-hidden="true" />{t(`${copy}.notify`)}</Button>
          <Button asChild variant="outline"><Link to={exploreTo} data-testid="prelaunch-explore">{t(`${copy}.explore`)}</Link></Button>
        </div>
      )}
      {open && !m.isSuccess && <Button asChild variant="ghost"><Link to={exploreTo}>{t(`${copy}.explore`)}</Link></Button>}
    </section>
  );
}
