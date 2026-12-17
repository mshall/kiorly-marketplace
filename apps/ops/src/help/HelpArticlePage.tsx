import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, LoadingState } from "@/components/states";
import { HelpBody } from "./Markdown";
import { fetchHelpMedia, useHelpArticle, useHelpFeedback, useHelpLang, type HelpArticle } from "./useHelp";
import { readWalk, stepCount, walkthroughOffered, writeWalk } from "./walkthrough";

function Media({ url, alt, callouts }: { url: string; alt: string; callouts: Array<{ n: number; label: string }> }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let off = false; let obj: string | null = null; void fetchHelpMedia(url).then((b) => { if (!off) { obj = URL.createObjectURL(b); setSrc(obj); } }).catch(() => undefined); return () => { off = true; if (obj) URL.revokeObjectURL(obj); }; }, [url]);
  return (
    <figure className="space-y-2">
      {src ? <img src={src} alt={alt} className="max-w-full rounded-lg border" /> : null}
      <figcaption className="text-sm text-muted-foreground"><ol className="space-y-0.5">{callouts.map((c) => <li key={c.n}><span className="me-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">{c.n}</span>{c.label}</li>)}</ol></figcaption>
    </figure>
  );
}

function Walkthrough({ a }: { a: HelpArticle }) {
  const { t } = useTranslation();
  const steps = a.sections.find((s) => s.id === "steps");
  const total = steps ? stepCount(steps.body) : 0;
  const [w, setW] = useState(() => readWalk(a.articleId));
  const [active, setActive] = useState<number | null>(null);
  if (!steps || !walkthroughOffered(a.availability.state, total)) return a.availability.state === "disabled" || a.availability.state === "planned" ? <p className="text-sm text-muted-foreground" data-testid="walk-unavailable">{t("help.walk.unavailable")}</p> : null;
  const save = (s: typeof w) => { setW(s); writeWalk(a.articleId, s); };
  const go = (n: number) => { setActive(n); save({ step: n, skipped: false, done: n > total }); };
  return (
    <section className="kx-card space-y-3 p-4" aria-label={t("help.walk.title")} data-testid="help-walkthrough">
      <h2 className="text-base font-semibold">{t("help.walk.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("help.walk.note")}</p>
      {w.skipped ? <Button size="sm" variant="outline" onClick={() => go(1)}>{t("help.walk.restart")}</Button> : active == null ? (
        <div className="flex flex-wrap gap-2">
          {w.step > 1 && !w.done ? <Button size="sm" onClick={() => go(w.step)} data-testid="walk-resume">{t("help.walk.resume", { n: w.step })}</Button> : <Button size="sm" onClick={() => go(1)} data-testid="walk-start">{t("help.walk.start")}</Button>}
          {w.step > 0 ? <Button size="sm" variant="outline" onClick={() => go(1)}>{t("help.walk.restart")}</Button> : null}
          <Button size="sm" variant="ghost" onClick={() => save({ step: 0, skipped: true, done: false })} data-testid="walk-skip">{t("help.walk.skip")}</Button>
        </div>
      ) : active > total ? <p role="status">{t("help.walk.done")}</p> : (
        <div className="space-y-2">
          <p role="status" className="text-sm font-medium">{t("help.walk.of", { n: active, total })}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={active <= 1} onClick={() => go(active - 1)}>{t("help.walk.prev")}</Button>
            <Button size="sm" onClick={() => go(active + 1)} data-testid="walk-next">{t("help.walk.next")}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setActive(null); save({ step: 0, skipped: true, done: false }); }}>{t("help.walk.skip")}</Button>
          </div>
        </div>
      )}
      {active != null && active <= total ? <div className="rounded-lg border p-3" data-testid="walk-steps"><HelpBody text={steps.body} activeStep={active} /></div> : null}
    </section>
  );
}

function Feedback({ a, lang }: { a: HelpArticle; lang: string }) {
  const { t } = useTranslation();
  const fb = useHelpFeedback();
  const [comment, setComment] = useState("");
  const [sent, setSent] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const send = (kind: string) => { setRefused(null); fb.mutate({ articleId: a.articleId, kind, comment: comment.trim() || undefined, language: lang }, { onSuccess: () => { setSent(true); setComment(""); }, onError: (e) => setRefused((e as Error).message) }); };
  return (
    <section className="kx-card space-y-3 p-4" aria-label={t("help.fb.title")} data-testid="help-feedback">
      <h2 className="text-base font-semibold">{t("help.fb.title")}</h2>
      {sent ? <p role="status">{t("help.fb.thanks")}</p> : (
        <>
          <label className="block text-sm">{t("help.fb.comment")}
            <textarea className="mt-1 block min-h-20 w-full rounded-lg border bg-background p-2" maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} data-testid="help-feedback-comment" />
          </label>
          <div className="flex flex-wrap gap-2">
            {(["helpful", "unclear", "wrong", "outdated", "missing"] as const).map((k) => <Button key={k} size="sm" variant="outline" disabled={fb.isPending} onClick={() => send(k)} data-testid={`help-feedback-${k}`}>{t(`help.fb.${k}`)}</Button>)}
          </div>
          {refused ? <p role="alert" className="text-sm text-destructive">{t("help.fb.refused", { reason: refused })}</p> : null}
        </>
      )}
    </section>
  );
}

export default function HelpArticlePage() {
  const { t } = useTranslation(); const consoleLang = useHelpLang();
  const { articleId = "" } = useParams(); const [params] = useSearchParams();
  const lang = params.get("lang") || consoleLang;
  const q = useHelpArticle(articleId, lang);

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <EmptyState title={t("help.notFound")} action={<Link className="inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium hover:bg-accent" to="/help">{t("help.back")}</Link>} />;
  const a = q.data;
  const note = a.translation.notice === "MACHINE_DRAFT_HUMAN_REVIEW_REQUIRED" ? t("help.draftReview") : a.translation.notice === "MACHINE_DRAFT" ? t("help.draft") : null;
  return (
    <article className="space-y-5" data-testid="help-article" dir={a.dir} lang={a.language}>
      <Link to="/help" className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4 rtl-flip" aria-hidden="true" />{t("help.back")}</Link>
      <PageHeader title={a.title} hint={a.summary} actions={a.route && a.availability.state !== "planned" && !a.route.includes(":") ? <Link to={a.route} className="inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium hover:bg-accent">{t("help.openPage")}</Link> : null} />
      {note ? <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm" data-testid="help-translation-notice">{note}</p> : null}
      {a.translation.fallback ? <p className="text-sm text-muted-foreground">{t("help.fallback", { lang: a.language })}</p> : null}
      {a.availability.state === "disabled" ? <p role="note" className="rounded-lg border p-3 text-sm" data-testid="help-availability">{t("help.availDisabled")}{a.availability.envFlag ? ` (${a.availability.envFlag})` : ""}</p> : null}
      {a.availability.state === "partial" ? <p role="note" className="rounded-lg border p-3 text-sm" data-testid="help-availability">{t("help.availPartial")}</p> : null}
      {a.availability.state === "planned" ? <p role="note" className="rounded-lg border p-3 text-sm" data-testid="help-availability">{t("help.availPlanned")}</p> : null}
      <Walkthrough a={a} />
      {a.media.map((m) => <Media key={m.id} url={m.url} alt={m.alt} callouts={m.callouts} />)}
      {a.sections.map((s) => (
        <section key={s.id} id={s.id} className="space-y-2" aria-labelledby={`h-${s.id}`}>
          <h2 id={`h-${s.id}`} className="text-lg">{s.heading}</h2>
          <HelpBody text={s.body} />
        </section>
      ))}
      {a.related.length > 0 ? (
        <section className="space-y-2" aria-label={t("help.related")}>
          <h2 className="text-lg">{t("help.related")}</h2>
          <ul className="flex flex-wrap gap-2">{a.related.map((r) => <li key={r.articleId}><Link className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm hover:bg-accent" to={`/help/articles/${r.articleId}?lang=${lang}`}>{r.title}</Link></li>)}</ul>
        </section>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("help.version", { v: a.version })} · {t("help.verified", { date: a.lastVerified, build: a.lastVerifiedAppVersion })}</p>
      <Feedback a={a} lang={lang} />
    </article>
  );
}
