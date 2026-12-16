import { usePageTitle } from "@/hooks/usePageTitle";
import { useEffect, useSyncExternalStore } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Bell, CalendarCheck, FolderHeart, Grid2x2, Home, Languages, LogIn, LogOut, Moon, Sun, User, UserPlus, WifiOff } from "lucide-react";
import { useOnline } from "@/hooks/useOnline";
import { MarketNotLiveBanner, MarketSelector } from "@/components/MarketSelector";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/Logo";
import { PulseDivider } from "@/components/PulseLine";
import { useAuth } from "@/auth/AuthProvider";
import { useNotifications } from "@/api/engagement";
import { useTheme } from "@/hooks/useTheme";
import { kiorlyBusinessUrl, kiorlyJoinUrl } from "@/lib/hosts";
import { cn } from "@/lib/utils";
import { chooseLanguage } from "@/i18n/LangRouter";
import { AUTONYMS, selectableLangs, toRouteLang } from "@/i18n/langRoute";
import { getLangSupport, subscribeLangSupport } from "@/i18n/support";
import { useHeldContent } from "@/i18n/held";

/**
 * Language switcher. With two languages on (today) it is the single toggle it always was; once fr and/or es are ON (flags) it lists every selectable language by
 * its own name, no flags. A pick is a deliberate choice: it is stored as the device preference and the URL follows (chooseLanguage). Nothing else writes it.
 */
export function LanguageSwitcher() {
  const { i18n, t } = useTranslation();
  const support = useSyncExternalStore(subscribeLangSupport, getLangSupport, getLangSupport);
  const langs = selectableLangs(support);
  const current = toRouteLang(i18n.language);
  if (langs.length <= 2) {
    const next = current === "ar" ? "en" : "ar";
    return (
      <Button variant="ghost" size="sm" onClick={() => void chooseLanguage(next)} aria-label={`${t("nav.switchLanguage")}: ${AUTONYMS[next]}`} data-testid="lang-toggle">
        <Languages aria-hidden="true" />
        <span lang={next} className="hidden sm:inline">{AUTONYMS[next]}</span>
      </Button>
    );
  }
  return (
    <label className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-sm hover:bg-accent">
      <Languages className="h-4 w-4" aria-hidden="true" />
      <span className="sr-only">{t("nav.switchLanguage")}</span>
      <select value={current} onChange={(e) => void chooseLanguage(e.target.value)} className="min-h-11 bg-transparent text-sm font-medium" data-testid="lang-select" aria-label={t("nav.switchLanguage")}>
        {langs.map((l) => <option key={l} value={l} lang={l}>{AUTONYMS[l]}</option>)}
      </select>
    </label>
  );
}

/** French and Spanish never show a machine draft of consent, price, result or emergency wording: the approved source is shown instead, and this says so in the reader's language. */
function HeldNotice() {
  const { t, i18n } = useTranslation();
  const used = useHeldContent();
  const l = toRouteLang(i18n.language);
  if (!used || (l !== "fr" && l !== "es")) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b bg-warning-soft px-4 py-2 text-center text-sm text-warning" data-testid="held-notice">
      <span>{t("lang.heldNotice")}</span>
      <button type="button" className="min-h-11 font-medium underline" onClick={() => void chooseLanguage("en")} data-testid="held-use-english">{t("lang.useEnglish")}</button>
    </div>
  );
}

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const { t } = useTranslation();
  return (
    <Button variant="ghost" size="icon" className={className} onClick={toggle} aria-label={theme === "dark" ? t("nav.lightMode") : t("nav.darkMode")}>
      {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </Button>
  );
}

const navCls = ({ isActive }: { isActive: boolean }) =>
  cn("inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-medium transition-colors hover:bg-accent", isActive && "text-primary underline decoration-pulse decoration-2 underline-offset-8");

/** Slim, announced banner while the browser has no connection (the pages keep showing cached data). */
function OfflineBanner() {
  const { t } = useTranslation();
  const online = useOnline();
  if (online) return null;
  return <div role="status" className="flex items-center justify-center gap-2 bg-warning-soft px-4 py-2 text-center text-sm font-medium text-warning" data-testid="offline-banner"><WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />{t("p3.offlineBanner")}</div>;
}

/** Inbox bell with the unread count; polls lightly (KXM-NT-01). */
function NotificationBell() {
  const { t } = useTranslation();
  const q = useNotifications();
  const unread = (q.data ?? []).filter((n) => !n.readAt).length;
  return (
    <Button asChild variant="ghost" size="icon" className="relative" aria-label={unread ? t("notifications.bellUnread", { count: unread }) : t("notifications.title")}>
      <Link to="/notifications" data-testid="notification-bell"><Bell aria-hidden="true" />{unread > 0 && <span className="absolute end-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-pulse px-1 text-[10px] font-semibold leading-none text-pulse-foreground" data-testid="notification-count">{unread > 9 ? "9+" : unread}</span>}</Link>
    </Button>
  );
}

export function AppLayout() {
  const { t, i18n: pageI18n } = useTranslation();
  usePageTitle(pageI18n.language.startsWith("ar") ? "كيورلي" : "Kiorly");
  const { status, logout } = useAuth();
  const nav = useNavigate();
  const signedIn = status === "signedIn";
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior }); }, [pathname]); // new screen starts at the top (booking flow lands on the confirmation moment)
  // pages that carry their own closed-market message or are the sign-in form itself: no second strip, no repeated sign-in / join buttons
  const entryPage = pathname === "/signin" || pathname === "/join";
  const ownNotice = entryPage || (pathname === "/" && !signedIn);
  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:inset-s-4 focus:top-4 focus:z-60 focus:rounded-xl focus:bg-primary focus:px-4 focus:py-3 focus:text-primary-foreground">{t("nav.skip")}</a>
      {!ownNotice && <MarketNotLiveBanner />}
      <OfflineBanner />
      <HeldNotice />
      {/* The six-link nav plus sign out only fit from 1024 px in English (they overflowed 768 to 907 px signed in); below that the bottom tab bar carries the same destinations and Account carries sign out. */}
      <header className="sticky top-0 z-40 border-b bg-card/85 backdrop-blur-md kx-hairline">
        <div className="container flex min-h-16 items-center justify-between gap-2 sm:gap-3">
          <Link to="/" aria-label={`Kiorly, ${t("nav.home")}`} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg"><Logo className="hidden sm:inline-flex" height={64} /><Logo className="sm:hidden max-[359px]:hidden" height={44} /><Logo className="min-[360px]:hidden" height={34} /></Link>
          <nav aria-label={t("nav.main")} className="hidden items-center gap-1 lg:flex">
            <NavLink to="/" end className={navCls}>{t("nav.home")}</NavLink>
            <NavLink to="/search" className={navCls}>{t("nav.search")}</NavLink>
            {signedIn && <NavLink to="/appointments" className={navCls}>{t("nav.appointments")}</NavLink>}
            <NavLink to={signedIn ? "/services" : "/discover"} className={navCls}>{t("nav.services")}</NavLink>
            {!signedIn && status !== "loading" && <a href={kiorlyBusinessUrl(pageI18n.language)} className={navCls({ isActive: false })} data-testid="nav-providers">{t("lp.nav.providers")}<span className="sr-only"> ({t("lp.kiorly.external")})</span></a>}
            {signedIn && <NavLink to="/records" className={navCls}>{t("nav.records")}</NavLink>}
            {signedIn && <NavLink to="/account" className={navCls}>{t("nav.account")}</NavLink>}
          </nav>
          <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
            <MarketSelector />
            {signedIn && <NotificationBell />}
            <LanguageSwitcher />
            <ThemeToggle className="shrink-0" />
            {status !== "loading" && !(entryPage && !signedIn) && (signedIn ? (
              <Button variant="outline" size="sm" className="hidden lg:inline-flex" onClick={() => void logout()}><LogOut className="rtl-flip" aria-hidden="true" />{t("nav.signOut")}</Button>
            ) : (
              <>
                <Button variant="ghost" size="sm" className="px-2 sm:border sm:px-3" onClick={() => nav("/signin")} data-testid="sign-in"><LogIn className="rtl-flip min-[420px]:hidden sm:block" aria-hidden="true" /><span className="max-[419px]:sr-only">{t("nav.signIn")}</span></Button>
                <Button size="sm" className="px-2.5 max-[359px]:px-2 sm:px-3" onClick={() => nav("/join")} data-testid="join-us"><UserPlus className="rtl-flip hidden sm:block" aria-hidden="true" /><span>{t("lp.nav.joinUs")}</span></Button>
              </>
            ))}
          </div>
        </div>
      </header>

      {/* min height of one screen below the 4rem header: while a route chunk loads the footer stays below the fold instead of showing and then jumping down (mobile CLS 0.48 on /welcome and /signin, Lighthouse 3 Dec 2026) */}
      <main id="main" key={pathname} className="kx-page container min-h-[calc(100dvh-4rem)] flex-1 py-8 pb-28 lg:pb-12" tabIndex={-1}>
        <Outlet />
      </main>

      <footer className="border-t bg-card">
        <div className="container space-y-6 py-10">
          <PulseDivider />
          <div className="grid gap-8 text-sm text-muted-foreground md:grid-cols-[1.4fr_1fr_1fr]">
            <div className="space-y-3"><Logo height={56} /><p>{t("footer.tagline")}</p><p>{t("footer.emergency")}</p></div>
            <nav aria-label={t("lp.footer.product")} className="flex flex-col items-start">
              <Link to="/search" className="inline-flex min-h-11 items-center hover:underline">{t("nav.search")}</Link>
              <Link to={signedIn ? "/services" : "/discover"} className="inline-flex min-h-11 items-center hover:underline">{t("nav.services")}</Link>
              {!signedIn && !entryPage && <Link to="/join" className="inline-flex min-h-11 items-center hover:underline">{t("lp.nav.joinUs")}</Link>}
              <a href={kiorlyJoinUrl(pageI18n.language)} className="inline-flex min-h-11 items-center hover:underline" data-testid="footer-providers">{t("lp.footer.providers")}<span className="sr-only"> ({t("lp.kiorly.external")})</span></a>
            </nav>
            <nav aria-label={t("lp.footer.legal")} className="flex flex-col items-start">
              <Link to="/preferences" className="inline-flex min-h-11 items-center hover:underline" data-testid="footer-preferences">{t("consent.banner.preferences")}</Link>
              {(["trust", "privacy", "terms", "support", "complaints", "refunds", "data-access", "status"] as const).map((s) => (
                <Link key={s} to={`/${s}`} className="inline-flex min-h-11 items-center hover:underline" data-testid={`footer-${s}`}>{t(`lp.footer.pages.${s}`)}</Link>
              ))}
            </nav>
          </div>
          <nav aria-label={t("lp.footer.explore")} className="flex flex-wrap gap-x-5 border-t pt-4 text-sm text-muted-foreground">
            {(["discover", "doctors", "pharmacy", "laboratory", "radiology", "dental", "nursing", "surgery", "medical-tourism", "health-passport", "family", "help", "about", "contact"] as const).map((s) => (
              <Link key={s} to={`/${s}`} className="inline-flex min-h-11 items-center hover:underline">{t(`lp.footer.pages.${s}`)}</Link>
            ))}
          </nav>
        </div>
      </footer>

      {signedIn && (
        <nav aria-label={t("nav.main")} className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-card lg:hidden">
          {[{ to: "/", icon: Home, label: t("nav.home"), end: true }, { to: "/appointments", icon: CalendarCheck, label: t("nav.appointments") }, { to: "/services", icon: Grid2x2, label: t("nav.services") }, { to: "/records", icon: FolderHeart, label: t("nav.records") }, { to: "/account", icon: User, label: t("nav.account") }].map(({ to, icon: Icon, label, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => cn("flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium", isActive ? "text-primary" : "text-muted-foreground")}>
              {({ isActive }) => (<><Icon className="h-5 w-5" aria-hidden="true" /><span className={cn(isActive && "border-b-2 border-pulse")}>{label}</span></>)}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}
