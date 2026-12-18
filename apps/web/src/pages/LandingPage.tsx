import { pushMarketingEvent } from "@/lib/marketing-events";
import { sessionChannel } from "@/lib/provider-links";
import { useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  BadgeCheck,
  CalendarClock,
  ChevronDown,
  ExternalLink,
  Lock,
  MessageSquareText,
  Search,
  Shield,
  ShieldCheck,
  UserRoundCheck,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Premium } from "@/components/landing/Premium";
import { PhoneMockup } from "@/components/landing/PhoneMockup";
import { CareDirectory } from "@/components/landing/CareDirectory";
import { Assistant, Ecosystem, Glance, HealthStory, HeroFigure, Overview, Surgical } from "@/components/landing/Chapters";
import { Scene } from "@/components/landing/Scene";
import { HeroSearch } from "@/components/landing/HeroSearch";
import { HeroJourney, HeroNearby, useHomeVariant, useNearbySlots } from "@/components/landing/HeroVariants";
import { useMarkets } from "@/api/services";
import { PrelaunchPanel } from "@/components/search/PrelaunchPanel";
import { useMarket } from "@/components/MarketSelector";
import { useReveal } from "@/hooks/useReveal";
import { resolveLandingNotice, type MarketAvailabilitySlice } from "@/lib/availability";
import { cn } from "@/lib/utils";
import { formatMinutes, useHoldMinutes } from "@/hooks/useHoldMinutes";
import { kiorlyBusinessUrl, kiorlyJoinUrl } from "@/lib/hosts";
import { HEADLINE, pfLang } from "@/info/patient-first";

const CLAIMS: { icon: LucideIcon; k: "verified" | "slots" | "fees" }[] = [
  { icon: BadgeCheck, k: "verified" },
  { icon: CalendarClock, k: "slots" },
  { icon: Wallet, k: "fees" },
];
const STEPS: { icon: LucideIcon; k: "find" | "pick" | "confirm" }[] = [
  { icon: Search, k: "find" },
  { icon: CalendarClock, k: "pick" },
  { icon: ShieldCheck, k: "confirm" },
];
function Reveal({
  children,
  i = 0,
  className,
  as: Tag = "div",
}: {
  children: React.ReactNode;
  i?: number;
  className?: string;
  as?: "div" | "li" | "ul" | "section" | "article";
}) {
  const [ref, seen] = useReveal<HTMLDivElement>();
  const Comp = Tag as "div";
  return (
    <Comp ref={ref} className={cn("kx-reveal", className)} data-in={seen} style={{ ["--i" as string]: i }}>
      {children}
    </Comp>
  );
}

/** The licensed cell field where there is room and power for it; the page's own molecule everywhere else. Variants B and C replace only this visual: the search column is identical in all three. */
function HeroVisual({ live }: { live: boolean }) {
  const { t } = useTranslation();
  const { variant, exposed } = useHomeVariant();
  const nearby = useNearbySlots(variant === "C" && live);
  const rendered: "A" | "B" | "C" = variant === "B" && live ? "B" : variant === "C" && live && nearby.items.length > 0 ? "C" : "A";
  useEffect(() => { exposed(rendered); }, [rendered]); // eslint-disable-line react-hooks/exhaustive-deps
  const rich = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1024px) and (prefers-reduced-motion: no-preference)").matches;
  const options = useMemo(() => ({ label: t("lp.hero.cellNote") }), [t]);
  if (rendered === "B") return <HeroJourney />;
  if (rendered === "C") return <HeroNearby items={nearby.items} />;
  // a fixed box: the molecule and the field that replaces it differ in height, and both exist for one frame as it mounts (layout shift 0.31 without it)
  return rich ? <div className="relative flex h-[28rem] min-w-0 flex-col justify-center overflow-hidden" data-testid="hero-visual"><Premium family="cell-core" options={options} className="absolute inset-0"><HeroFigure /></Premium></div> : <HeroFigure />;
}

/** Kiorly signed-out landing — patient-first redesign (Dec 2026). Proof points only: no testimonials, prices, doctor names or invented numbers (pilot). */
export default function LandingPage() {
  useEffect(() => { pushMarketingEvent("home_viewed", { surface: "home", platform: "web", channel: sessionChannel(), locale: document.documentElement.lang.startsWith("ar") ? "ar" : "en" }); }, []);
  const { t, i18n } = useTranslation();
  const holdMinutes = useHoldMinutes();
  const market = useMarket();
  const markets = useMarkets();
  const row = markets.data?.find((m) => m.code === market);
  const live = !!(row && row.live);
  const known = !!markets.data;
  const availability = (row as { availability?: MarketAvailabilitySlice } | undefined)?.availability;
  const notice = resolveLandingNotice({ known, marketLive: known ? live : undefined, availability });

  return (
    <div className="kx-lp relative" data-testid="landing" data-notice={notice.kind} data-cta={notice.cta}>
      {/* One composition: what Kiorly is, the care search, and a person at the centre */}
      <section aria-labelledby="hero-title">
        <div className="grid items-center gap-6 pb-10 pt-3 lg:grid-cols-[1.15fr_0.85fr] lg:gap-10 lg:pb-16 lg:pt-8">
          <div className="min-w-0 space-y-5 sm:space-y-7">
            <div className="kx-rise-soft space-y-3 sm:space-y-5" style={{ ["--i" as string]: 0 }}>
              {/* ONE status: live badge, or launch/coverage notice. Never a pilot chip beside the global pause strip. */}
              {notice.kind === "live" && (
                <p className="inline-flex max-w-xl items-start gap-2 rounded-lg border border-success/35 bg-success-soft/90 px-3 py-1.5 text-xs font-medium text-foreground sm:text-sm" data-testid="hero-status">
                  <span className="mt-1 h-2 w-2 shrink-0 animate-pulse rounded-full bg-success motion-reduce:animate-none sm:mt-1.5" aria-hidden="true" />
                  {t("lp.hero.badgeLive")}
                </p>
              )}
              {(notice.cta === "notify" || notice.cta === "coverage") && (
                <div className="max-w-xl" data-testid="hero-launch-notice">
                  <PrelaunchPanel variant="inline" kind={notice.cta === "coverage" ? "COVERAGE" : "LAUNCH"} />
                </div>
              )}
              <h1 id="hero-title" className="kx-lp-display max-w-[22ch] text-balance text-[2rem] leading-[1.1] tracking-tight sm:text-5xl lg:text-[3.5rem]">
                {HEADLINE[pfLang(i18n.language)]}
              </h1>
              <p className="max-w-xl text-base leading-relaxed text-muted-foreground sm:text-xl">{t("lp.hero.subtitle")}</p>
            </div>

            <div className="kx-rise-soft" style={{ ["--i" as string]: 1 }}>
              <HeroSearch />
            </div>

            <p className="text-sm text-muted-foreground">
              {t("lp.business.ask")}{" "}
              <a href={kiorlyBusinessUrl(i18n.language)} className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4" data-testid="hero-business">
                {t("lp.business.link")}<span className="sr-only"> ({t("lp.kiorly.external")})</span>
              </a>
            </p>

            <ul className="kx-rise kx-lp-proof flex flex-wrap gap-2" style={{ ["--i" as string]: 3 }} aria-label={t("lp.claims.kicker")}>
              {(
                [
                  [BadgeCheck, "proofVerified"],
                  [CalendarClock, "proofSlots"],
                  [Wallet, "proofFees"],
                ] as const
              ).map(([Icon, k]) => (
                <li key={k} className="kx-lp-proof-chip inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/90 px-3 py-1.5 text-xs font-semibold text-foreground shadow-sm sm:text-sm">
                  <Icon className="h-3.5 w-3.5 text-ocean" aria-hidden="true" />
                  {t(`lp.hero.${k}`)}
                </li>
              ))}
            </ul>
          </div>

          <HeroVisual live={live} />
        </div>
      </section>

      {/* In-page navigation — scanability without crowding the hero */}
      <nav aria-label={t("lp.nav.page")} className="kx-lp-toc -mx-4 mb-14 border-y bg-background/90 px-4 py-2 backdrop-blur-md md:-mx-0 md:rounded-2xl md:border md:px-3">
        <ul className="flex flex-wrap justify-center gap-1">
          {(
            [
              ["#care", "care"],
              ["#surgical", "surgical"],
              ["#twin", "twin"],
              ["#assistant", "assistant"],
              ["#connected", "connected"],
              ["#how", "how"],
              ["#trust", "trust"],
              ["#faq", "faq"],
            ] as const
          ).map(([href, k]) => (
            <li key={k} className="shrink-0">
              <a href={href} className="kx-lp-toc-link inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                {t(`lp.nav.${k}`)}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="space-y-24 md:space-y-28">
        {/* Promise strip — readable, dense, not a sparse card grid */}
        <section id="promises" aria-labelledby="claims-title" className="scroll-mt-28">
          <Reveal className="mb-8 max-w-2xl space-y-3">
            <p className="kx-lp-kicker">{t("lp.claims.kicker")}</p>
            <h2 id="claims-title" className="kx-lp-section-title">
              {t("lp.claims.title")}
            </h2>
            <p className="text-base leading-relaxed text-muted-foreground sm:text-lg">{t("lp.claims.lead")}</p>
          </Reveal>
          <ul className="kx-lp-promise-rail" data-testid="claims">
            {CLAIMS.map(({ icon: Icon, k }, i) => (
              <Reveal as="li" key={k} i={i} className="kx-lp-promise-item">
                <span className="kx-lp-icon-well" aria-hidden="true">
                  <Icon className="h-5 w-5" />
                </span>
                <div className="min-w-0 space-y-2">
                  <h3 className="text-lg font-semibold tracking-tight">{t(`lp.claims.${k}.title`)}</h3>
                  <p className="text-[0.95rem] leading-relaxed text-muted-foreground">{t(`lp.claims.${k}.body`)}</p>
                </div>
              </Reveal>
            ))}
          </ul>
        </section>

        <section id="care" aria-labelledby="care-title" className="scroll-mt-28 space-y-8">
          <Reveal className="max-w-2xl space-y-3">
            <p className="kx-lp-kicker">{t("lp.care.eyebrow")}</p>
            <h2 id="care-title" className="kx-lp-section-title">
              {t("lp.care.title")}
            </h2>
            <p className="text-base leading-relaxed text-muted-foreground sm:text-lg">{t("lp.care.lead")}</p>
          </Reveal>
          <CareDirectory />
          <Link to="/anatomy" className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary underline underline-offset-4" data-testid="landing-anatomy">
            {t("lp.care.explore")}
            <ArrowRight className="rtl-flip h-4 w-4" aria-hidden="true" />
          </Link>
        </section>

        <Surgical />
        <HealthStory />
        <Glance />
        <Assistant />
        <Ecosystem />
        <Overview />

        {/* How it works */}
        <section aria-labelledby="how-title" className="scroll-mt-28 space-y-8" id="how">
          <Reveal className="max-w-2xl space-y-3">
            <p className="kx-lp-kicker">{t("lp.how.eyebrow")}</p>
            <h2 id="how-title" className="kx-lp-section-title">
              {t("lp.how.title")}
            </h2>
            <p className="text-base leading-relaxed text-muted-foreground sm:text-lg">{t("lp.how.lead")}</p>
          </Reveal>
          <div className="mx-auto w-full max-w-xs">
            <PhoneMockup className="kx-lp-phone" />
          </div>
          <ol className="kx-lp-steps relative" data-testid="how-it-works">
            <div className="kx-lp-how-line pointer-events-none absolute start-[16.5%] end-[16.5%] top-11 hidden h-px md:block" aria-hidden="true" />
            {STEPS.map(({ icon: Icon, k }, i) => (
              <Reveal as="li" key={k} i={i} className="kx-lp-step">
                <span className="kx-lp-step-num relative z-10 kx-label-num">{i + 1}</span>
                <h3 className="flex items-center gap-2 text-lg font-semibold">
                  <Icon className="h-5 w-5 text-ocean" aria-hidden="true" />
                  {t(`lp.how.${k}.title`)}
                </h3>
                <p className="text-sm leading-relaxed text-muted-foreground sm:text-[0.95rem]">{t(`lp.how.${k}.body`, { duration: formatMinutes(holdMinutes, i18n.language) })}</p>
              </Reveal>
            ))}
          </ol>
        </section>

        {/* Trust */}
        <section id="trust" aria-labelledby="trust-title" className="kx-lp-trust scroll-mt-28 relative overflow-hidden">
          <Reveal className="relative max-w-2xl space-y-3">
            <p className="kx-lp-kicker">{t("lp.trust.eyebrow")}</p>
            <h2 id="trust-title" className="kx-lp-section-title">
              {t("lp.trust.title")}
            </h2>
            <p className="text-base leading-relaxed text-muted-foreground sm:text-lg">{t("lp.trust.lead")}</p>
          </Reveal>
          <ul className="relative mt-10 grid gap-6 sm:grid-cols-2">
            {(
              [
                [UserRoundCheck, "verified"],
                [MessageSquareText, "reviews"],
                [Shield, "privacy"],
                [Lock, "nomedical"],
              ] as [LucideIcon, string][]
            ).map(([Icon, k], i) => (
              <Reveal as="li" key={k} i={i} className="flex items-start gap-4">
                <span className="kx-lp-icon-well shrink-0">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="space-y-1.5">
                  <h3 className="text-lg font-semibold">{t(`lp.trust.${k}.title`)}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{t(`lp.trust.${k}.body`)}</p>
                </div>
              </Reveal>
            ))}
          </ul>
          <p className="relative mt-8">
            <Link to="/preferences" className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4">
              {t("lp.trust.prefs")}
            </Link>
          </p>
        </section>

        {/* Kiorly / Kiorly */}
        <section aria-labelledby="kiorly-title" className="grid items-center gap-8 md:grid-cols-[1.15fr_0.85fr]">
          <Reveal className="space-y-3">
            <p className="kx-lp-kicker">{t("lp.kiorly.eyebrow")}</p>
            <h2 id="kiorly-title" className="kx-lp-section-title">
              {t("lp.kiorly.title")}
            </h2>
            <p className="max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">{t("lp.kiorly.body")}</p>
          </Reveal>
          <Reveal i={1} className="kx-lp-split-card min-w-0 space-y-5 p-6">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <span className="h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
              Kiorly <span className="font-normal text-muted-foreground">{t("lp.kiorly.patient")}</span>
            </p>
            <p className="flex items-center gap-2 text-sm font-semibold">
              <span className="h-2.5 w-2.5 rounded-full bg-ocean" aria-hidden="true" />
              Kiorly for Business <span className="font-normal text-muted-foreground">{t("lp.kiorly.provider")}</span>
            </p>
            <a
              href={kiorlyJoinUrl(i18n.language)}
              className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-auto min-h-12 w-full whitespace-normal py-3 text-center")}
              data-testid="landing-providers"
            >
              {t("lp.kiorly.cta")}
              <ExternalLink aria-hidden="true" />
              <span className="sr-only"> ({t("lp.kiorly.external")})</span>
            </a>
          </Reveal>
        </section>

        {/* FAQ */}
        <section aria-labelledby="faq-title" className="mx-auto w-full max-w-3xl scroll-mt-28 space-y-6" id="faq">
          <Reveal className="space-y-2">
            <h2 id="faq-title" className="kx-lp-section-title">
              {t("lp.faq.title")}
            </h2>
            <p className="text-base leading-relaxed text-muted-foreground">{t("lp.faq.lead")}</p>
          </Reveal>
          <div className="kx-lp-faq divide-y overflow-hidden" data-testid="faq">
            {(["f1", "f2", "f3", "f7", "f4", "f5", "f6"] as const).map((f) => (
              <details key={f} className="group px-5 transition-colors open:bg-accent/25">
                <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-lg py-4 text-start text-base font-semibold focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  {t(`lp.faq.items.${f}.q`)}
                  <ChevronDown className="h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-300 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                </summary>
                <p className="kx-lp-faq-a pb-5 leading-relaxed text-muted-foreground">{t(`lp.faq.items.${f}.a`)}</p>
              </details>
            ))}
          </div>
        </section>

        {/* Closing CTA — primary follows the same availability decision as the hero */}
        <section className="kx-gradient-brand kx-lp-cta relative overflow-hidden rounded-[1.75rem] px-6 py-16 text-center text-white shadow-float md:py-20" aria-labelledby="cta-title">
          <Scene name="beam" className="kxm-backdrop kxm-on-dark" />
          <div className="relative space-y-5">
            <h2 id="cta-title" className="text-balance text-3xl font-semibold tracking-tight text-white md:text-4xl">
              {t("lp.cta.title")}
            </h2>
            <p className="mx-auto max-w-xl text-base leading-relaxed text-white/90 sm:text-lg">{t("lp.cta.body")}</p>
            <div className="flex flex-col items-stretch justify-center gap-3 pt-2 sm:flex-row sm:items-center">
              {notice.cta === "booking" ? (
                <>
                  <Link to="/search" className={cn(buttonVariants({ size: "lg", variant: "pulse" }), "kxm-glow sm:w-auto")} data-testid="cta-book">
                    {t("lp.cta.browse")}
                  </Link>
                  <Link to="/join" className={cn(buttonVariants({ size: "lg", variant: "outline" }), "border-white/55 bg-transparent text-white hover:bg-white/10 hover:text-white sm:w-auto")} data-testid="cta-join">
                    {t("lp.hero.joinUs")}
                  </Link>
                </>
              ) : (
                <>
                  <Link to={notice.cta === "coverage" ? "/search?serviceLocation=HOME" : "/#hero-title"} className={cn(buttonVariants({ size: "lg", variant: "pulse" }), "kxm-glow sm:w-auto")} data-testid="cta-primary" onClick={(e) => {
                    if (notice.cta === "notify" || notice.cta === "coverage") {
                      e.preventDefault();
                      document.querySelector<HTMLElement>("[data-testid=prelaunch-notify]")?.click();
                    }
                  }}>
                    {notice.cta === "coverage" ? t("sr.coverage.notify") : t("sr.prelaunch.notify")}
                  </Link>
                  <Link to="/discover" className={cn(buttonVariants({ size: "lg", variant: "outline" }), "border-white/55 bg-transparent text-white hover:bg-white/10 hover:text-white sm:w-auto")} data-testid="cta-explore">
                    {t("sr.prelaunch.explore")}
                  </Link>
                </>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
