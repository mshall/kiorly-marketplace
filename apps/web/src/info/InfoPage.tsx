// Every patient information page. Words come from content.{en,ar}.json; availability comes from the control plane.
import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, ExternalLink } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useLiveFlags } from "@/components/landing/CareDirectory";
import { useAuth } from "@/auth/AuthProvider";
import { kiorlyJoinUrl } from "@/lib/hosts";
import { cn } from "@/lib/utils";
import en from "./content.en.json";
import ar from "./content.ar.json";
import { INFO_PAGES, infoPage, type InfoPageDef } from "./pages";
import { EXTRAS } from "./extras";
import { useCmsInfoPage } from "./useCmsInfoPage";
import { pfLang, pfPage } from "./patient-first";

interface Copy { title: string; lead: string; points: { t: string; b: string }[]; steps: string[]; note: string }

export function useInfoCopy() {
  const { i18n } = useTranslation();
  const c = i18n.language.startsWith("ar") ? ar : en;
  const lang = pfLang(i18n.language);
  // French and Spanish have the prelaunch patient pages in their own words; every other page keeps its existing English fallback
  return { common: c.common, page: (slug: string) => (lang === "fr" || lang === "es" ? pfPage(lang, slug) as Copy | null : null) ?? (c.pages as Record<string, Copy>)[slug]! };
}

function Tile({ def, title }: { def: InfoPageDef; title: string }) {
  const Icon = def.icon;
  return (
    <li>
      <Link to={`/${def.slug}`} className="flex min-h-14 items-center gap-3 rounded-2xl border bg-card p-4 font-semibold transition-colors hover:bg-accent" data-testid={`info-link-${def.slug}`}>
        <span className="kx-lp-icon-well shrink-0" aria-hidden="true"><Icon className="h-5 w-5" /></span>
        {title}
      </Link>
    </li>
  );
}

function Actions({ def }: { def: InfoPageDef }) {
  const { common } = useInfoCopy();
  const { i18n } = useTranslation();
  const on = useLiveFlags();
  const { status } = useAuth();
  const signedIn = status === "signedIn";
  const open = !def.soon && !!def.to && (!def.flag || on(def.flag));
  // a trust page has one action: reach us (the contact page itself keeps its own)
  if (def.trust) return <div className="flex flex-col gap-3 sm:flex-row"><Link to="/contact" className={buttonVariants({ size: "lg" })} data-testid="info-contact">{common.contact}</Link></div>;
  const primary = buttonVariants({ size: "lg" });
  const outline = buttonVariants({ size: "lg", variant: "outline" });
  // the search is public; every other destination is private, so a signed-out visitor goes through the entry page and comes back
  const href = def.to && (signedIn || def.to === "/search") ? def.to : `/signin?returnTo=${encodeURIComponent(def.to ?? "/")}`;
  // join is drawn while the session is still being checked, so the cards do not move when it settles
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
      {open && <Link to={href} className={primary} data-testid="info-continue">{def.slug === "help" ? common.helpCase : def.to === "/search" ? common.search : common.start}</Link>}
      {!signedIn && <Link to="/join" className={open ? outline : primary} data-testid="info-join">{common.join}</Link>}
      {def.slug === "contact" && (
        <>
          <Link to="/help" className={outline}>{common.helpCase}</Link>
          <a href={kiorlyJoinUrl(i18n.language)} target="_blank" rel="noopener noreferrer" className={outline}>{common.providers}<ExternalLink aria-hidden="true" /></a>
        </>
      )}
      {def.slug === "help" && <Link to="/preferences" className={outline}>{common.privacy}</Link>}
    </div>
  );
}

export default function InfoPage({ slug }: { slug: string }) {
  const def = infoPage(slug);
  const { common, page } = useInfoCopy();
  const cms = useCmsInfoPage(slug);
  const copy = page(slug);
  const title = cms?.title ?? copy.title;
  const lead = cms?.seoDescription ?? copy.lead;
  const on = useLiveFlags();
  const state = def.soon ? "soon" : def.flag ? (on(def.flag) ? "open" : "soon") : null;
  const Icon = def.icon;
  const Extra = EXTRAS[slug];

  useEffect(() => {
    const tag = document.querySelector('meta[name="description"]');
    const before = tag?.getAttribute("content");
    tag?.setAttribute("content", lead);
    return () => { if (before != null) tag?.setAttribute("content", before); };
  }, [lead]);

  return (
    <article className="kx-lp mx-auto max-w-5xl space-y-14" data-testid={`info-${slug}`}>
      <header className="max-w-3xl space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="kx-lp-icon-well kx-lp-icon-well-lg" aria-hidden="true"><Icon className="h-6 w-6" /></span>
          {state && <span className={cn(state === "open" ? "rounded-full border border-success/35 bg-success-soft px-3 py-1 text-xs font-semibold" : "kxm-demo-tag")} data-testid="info-state">{common[state]}</span>}
        </div>
        <h1 className="kx-lp-display text-balance text-3xl sm:text-5xl">{title}</h1>
        <p className="text-lg leading-relaxed text-muted-foreground sm:text-xl">{lead}</p>
        {cms?.effectiveDate && (
          <p className="text-sm text-muted-foreground" data-testid="info-cms-effective">
            {cms.effectiveDate}
          </p>
        )}
        <Actions def={def} />
      </header>

      {cms?.bodyHtml && (
        <section
          className="prose prose-neutral dark:prose-invert max-w-3xl"
          data-testid="info-cms-body"
          // CMS bodyHtml is sanitized server-side before staging (ENT-02).
          dangerouslySetInnerHTML={{ __html: cms.bodyHtml }}
        />
      )}

      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {copy.points.map((p) => (
          <li key={p.t} className="kx-lp-glass space-y-2 p-5">
            <h2 className="text-lg font-semibold tracking-tight">{p.t}</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">{p.b}</p>
          </li>
        ))}
      </ul>

      {copy.steps.length > 0 && (
        <section aria-labelledby="info-how" className="space-y-5">
          <h2 id="info-how" className="kx-lp-section-title">{common.how}</h2>
          <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {copy.steps.map((s, i) => (
              <li key={s} className="space-y-2 rounded-2xl border p-5">
                <span className="kx-label-num text-sm font-semibold text-primary">{i + 1}</span>
                <p className="font-medium">{s}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {Extra && <Extra />}

      <aside className="space-y-1 rounded-2xl border border-warning/35 bg-warning-soft p-5">
        <h2 className="font-semibold">{common.good}</h2>
        <p className="leading-relaxed">{copy.note}</p>
      </aside>

      {(slug === "discover" || def.related.length > 0) && (
        <nav aria-labelledby="info-related" className="space-y-4">
          <h2 id="info-related" className="kx-lp-section-title">{slug === "discover" ? common.all : common.related}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(slug === "discover" ? INFO_PAGES.filter((p) => p.slug !== "discover") : def.related.map(infoPage)).map((d) => <Tile key={d.slug} def={d} title={page(d.slug).title} />)}
          </ul>
          {slug !== "discover" && (
            <Link to="/discover" className="inline-flex min-h-11 items-center gap-1 font-semibold text-primary underline underline-offset-4">
              {common.all}<ArrowRight className="rtl-flip h-4 w-4" aria-hidden="true" />
            </Link>
          )}
        </nav>
      )}
    </article>
  );
}
