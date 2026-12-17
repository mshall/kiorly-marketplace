import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { BookOpen, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, LoadingState } from "@/components/states";
import { useHelpCatalogue, useHelpLang, useHelpSearch, type HelpSummary } from "./useHelp";

const REFERENCE = ["faq", "glossary", "troubleshooting", "release-notes"];

function Card({ a, lang }: { a: HelpSummary; lang: string }) {
  const { t } = useTranslation();
  return (
    <li>
      <Link to={`/help/articles/${a.articleId}?lang=${lang}`} className="kx-card block min-h-11 space-y-1 p-4 hover:bg-accent" data-testid={`help-card-${a.articleId}`} dir={a.dir}>
        <span className="text-xs uppercase tracking-wide text-muted-foreground rtl:tracking-normal">{t(`help.kind.${a.kind}`)}</span>
        <span className="block font-medium">{a.title}</span>
        <span className="block text-sm text-muted-foreground">{a.summary}</span>
        {a.availability.state === "disabled" ? <span className="block text-xs text-amber-700 dark:text-amber-300">{t("help.availDisabled")}</span> : null}
        {a.availability.state === "planned" ? <span className="block text-xs text-muted-foreground">{t("help.availPlanned")}</span> : null}
      </Link>
    </li>
  );
}

export default function HelpCenterPage() {
  const { t } = useTranslation(); const consoleLang = useHelpLang();
  const [params, setParams] = useSearchParams();
  const lang = params.get("lang") || consoleLang;
  const [q, setQ] = useState("");
  const cat = useHelpCatalogue(lang);
  const found = useHelpSearch(q, lang);
  const setLang = (code: string) => { const p = new URLSearchParams(params); p.set("lang", code); setParams(p, { replace: true }); };

  const dir = cat.data?.languages.find((l) => l.code === (cat.data?.language ?? lang))?.dir ?? "ltr";
  const articles = cat.data?.articles ?? [];
  const guides = cat.data?.guides ?? [];
  const reference = articles.filter((a) => REFERENCE.includes(a.articleId));
  const features = articles.filter((a) => a.kind === "feature");

  return (
    <div className="space-y-6" data-testid="help-center" dir={dir}>
      <PageHeader title={t("help.title")} hint={t("help.hint")} actions={
        cat.data ? (
          <label className="flex items-center gap-2 text-sm">{t("help.language")}
            <select className="min-h-11 rounded-lg border bg-background px-2" value={cat.data.language} onChange={(e) => setLang(e.target.value)} data-testid="help-language">
              {cat.data.languages.map((l) => <option key={l.code} value={l.code}>{l.code}{l.review === "SOURCE_UNREVIEWED" ? "" : " (draft)"}</option>)}
            </select>
          </label>
        ) : null
      } />
      <div className="relative max-w-xl">
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input className="min-h-11 ps-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("help.searchPlaceholder")} aria-label={t("help.searchLabel")} data-testid="help-search" />
      </div>

      {cat.isLoading ? <LoadingState /> : cat.isError ? (
        <EmptyState title={t("help.loadError")} action={<Button variant="outline" onClick={() => void cat.refetch()}>{t("help.retry")}</Button>} />
      ) : q.trim().length >= 2 ? (
        <section aria-live="polite" data-testid="help-search-matches" className="space-y-3">
          {found.isLoading ? <LoadingState /> : (found.data?.matches.length ?? 0) === 0 ? <EmptyState art="search" title={t("help.noMatches")} /> : (
            <>
              <p className="text-sm text-muted-foreground">{t("help.matches", { count: found.data!.matches.length })}</p>
              <ul className="grid gap-3 md:grid-cols-2">
                {found.data!.matches.map((m) => (
                  <li key={m.articleId}><Link className="kx-card block min-h-11 space-y-1 p-4 hover:bg-accent" to={`/help/articles/${m.articleId}?lang=${lang}`}><span className="block font-medium">{m.title}</span><span className="block text-sm text-muted-foreground">{m.snippet}</span></Link></li>
                ))}
              </ul>
            </>
          )}
        </section>
      ) : (
        <>
          <section className="space-y-3" aria-labelledby="help-gs">
            <h2 id="help-gs" className="flex items-center gap-2 text-lg"><BookOpen className="h-5 w-5" aria-hidden="true" />{t("help.gettingStarted")}</h2>
            <p className="text-sm text-muted-foreground">{t("help.gettingStartedHint")}</p>
            {guides.length === 0 ? <p className="text-sm" data-testid="help-no-guide">{t("help.noGuide")}</p> : <ul className="grid gap-3 md:grid-cols-2" data-testid="help-guides">{guides.map((g) => <Card key={g.articleId} a={g} lang={lang} />)}</ul>}
          </section>
          <section className="space-y-3" aria-labelledby="help-art">
            <h2 id="help-art" className="text-lg">{t("help.articles")}</h2>
            <ul className="grid gap-3 md:grid-cols-2" data-testid="help-articles">{features.map((a) => <Card key={a.articleId} a={a} lang={lang} />)}</ul>
          </section>
          {reference.length > 0 ? (
            <section className="space-y-3" aria-labelledby="help-ref">
              <h2 id="help-ref" className="text-lg">{t("help.reference")}</h2>
              <ul className="grid gap-3 md:grid-cols-2">{reference.map((a) => <Card key={a.articleId} a={a} lang={lang} />)}</ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
