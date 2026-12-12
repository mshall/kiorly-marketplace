import { useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { pushMarketingEvent } from "@/lib/marketing-events";
import { useLaunchInterest } from "@/api/services";
import { regionName, useMarket } from "@/components/MarketSelector";
import { StateArt } from "@/components/kit";

/** The ONE prelaunch view of the search page (the global strip above is the only other place that mentions the closed market). It never prints a count and never promises a booking.
 *  Its single local action is the consented launch notification; the secondary action explores services. Only a contact and a consent are collected: no medical data. */
export function PrelaunchPanel({ service = "any", kind = "LAUNCH", district }: { service?: string; kind?: "LAUNCH" | "COVERAGE"; district?: string }) {
  const { t, i18n } = useTranslation();
  const market = useMarket();
  const country = regionName(market, i18n.language);
  const [open, setOpen] = useState(false);
  const [contact, setContact] = useState("");
  const [consent, setConsent] = useState(false);
  const [marketing, setMarketing] = useState(false); // a separate, optional tick, never bundled with the launch notice
  const [invalid, setInvalid] = useState(false);
  const m = useLaunchInterest();
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setInvalid(false);
    if (!consent || !contact.trim()) { setInvalid(true); return; }
    m.mutate({ market, service, district, kind, contact: contact.trim(), consent: true, marketingConsent: marketing, locale: i18n.language.startsWith("ar") ? "ar" : "en" }, { onSuccess: () => pushMarketingEvent("waitlist_optin", { surface: "search", platform: "web", locale: i18n.language.startsWith("ar") ? "ar" : "en" }), onError: (err) => { if ((err as Error).message === "400") setInvalid(true); } });
  };
  return (
    <section className="kx-card flex flex-col items-center gap-4 px-6 py-10 text-center" aria-labelledby={`${id}-t`} data-testid="prelaunch-panel">
      <StateArt kind="empty" />
      <h2 id={`${id}-t`} className="text-xl">{t("sr.prelaunch.title", { country })}</h2>
      <p className="max-w-md text-sm text-muted-foreground">{t("sr.prelaunch.body")}</p>
      {m.isSuccess ? (
        <p role="status" className="rounded-xl border border-success/40 bg-success-soft px-4 py-3 text-sm" data-testid="prelaunch-done">{t("sr.prelaunch.done", { country })} <span className="block text-xs text-muted-foreground">{t("sr.prelaunch.withdraw")}</span></p>
      ) : open ? (
        <form onSubmit={submit} className="w-full max-w-sm space-y-3 text-start" noValidate data-testid="prelaunch-form">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-c`}>{t("sr.prelaunch.contact")}</Label>
            <Input id={`${id}-c`} value={contact} onChange={(e) => setContact(e.target.value)} inputMode="email" autoComplete="email tel" dir="ltr" aria-invalid={invalid || undefined} aria-describedby={`${id}-h`} data-testid="prelaunch-contact" />
            <p id={`${id}-h`} className="text-xs text-muted-foreground">{t("sr.prelaunch.contactHint")}</p>
          </div>
          <label className="flex min-h-11 items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5" data-testid="prelaunch-consent" /><span>{t("sr.prelaunch.consent", { country })}</span></label>
          <label className="flex min-h-11 items-start gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} className="mt-1 h-5 w-5" data-testid="prelaunch-marketing" /><span>{t("sr.prelaunch.marketing")}</span></label>
          {(invalid || m.isError) && <p role="alert" className="text-sm text-destructive" data-testid="prelaunch-error">{invalid ? t("sr.prelaunch.invalid") : t("sr.prelaunch.failed")}</p>}
          <Button type="submit" className="w-full" disabled={m.isPending} data-testid="prelaunch-submit">{m.isPending ? t("sr.prelaunch.sending") : t("sr.prelaunch.submit")}</Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button onClick={() => setOpen(true)} data-testid="prelaunch-notify"><BellRing className="h-4 w-4" aria-hidden="true" />{t("sr.prelaunch.notify")}</Button>
          <Button asChild variant="outline"><Link to="/services" data-testid="prelaunch-explore">{t("sr.prelaunch.explore")}</Link></Button>
        </div>
      )}
      {open && !m.isSuccess && <Button asChild variant="ghost"><Link to="/services">{t("sr.prelaunch.explore")}</Link></Button>}
    </section>
  );
}
