import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, CheckCircle2, Clock, Info, Lock, PencilLine, ShieldCheck, ThumbsDown, ThumbsUp, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBanner, StatusChip } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { checkComment, labelOf, type ReviewForm, type ReviewInput, type SubmitResult } from "@/api/feedback";
import { formatDay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { StarScale } from "./Stars";

const NPS = Array.from({ length: 11 }, (_, i) => i);
/** 0-10 "would recommend" also fills the recommend stars (0-2 → 1 … 9-10 → 5). */
const npsToStars = (n: number) => Math.max(1, Math.ceil(n / 2));

/**
 * The one Kiorly review form, for every provider type (doctor, nurse, physio, pharmacy, lab, radiology, dental). Questions and tags come from the provider type's
 * configuration (AR/EN). Overall is required; every detail, the tags and the comment are optional. The comment is checked as the patient types: a kind note asks to
 * rephrase offensive wording or leave out health details, and says personal data will be hidden.
 */
export function FeedbackForm({ form, invite, pending, onSubmit, error }: { form: ReviewForm; invite: boolean; pending: boolean; onSubmit: (b: ReviewInput) => void; error?: unknown }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const r = form.review;
  const [overall, setOverall] = useState(r?.overall ?? 0);
  const [dims, setDims] = useState<Record<string, number>>(() => Object.fromEntries(Object.entries(r?.dimensions ?? {}).filter(([k]) => k !== "overall")));
  const [tags, setTags] = useState<string[]>(r?.tags ?? []);
  const [comment, setComment] = useState(r?.comment ?? "");
  const [nps, setNps] = useState<number | null>(r?.recommendNps ?? null);
  const [touched, setTouched] = useState(false);
  const [check, setCheck] = useState<{ outcome: string; categories: string[]; stripped: string[] } | null>(null);
  const name = (lang.startsWith("ar") ? form.providerName.ar : form.providerName.en) ?? t(`fb.type.${form.providerType}`);
  const details = useMemo(() => form.config.dimensions.filter((d) => d.key !== "overall" && !(form.askRecommend && d.key === "recommend")), [form]);
  const max = form.config.maxComment;

  // live check, debounced; the server decides again on submit
  useEffect(() => {
    const text = comment.trim();
    if (text.length < 3) return; // a short comment shows no note (see `shown` below)
    const h = setTimeout(() => { checkComment(text).then(setCheck).catch(() => setCheck(null)); }, 500);
    return () => clearTimeout(h);
  }, [comment]);

  const toggleTag = (k: string) => setTags((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : cur.length >= form.config.maxTags ? cur : [...cur, k]));
  const submit = () => {
    setTouched(true);
    if (!overall) return;
    const d = { ...dims, ...(form.askRecommend && nps !== null && form.config.dimensions.some((x) => x.key === "recommend") ?{ recommend: npsToStars(nps) } : {}) };
    onSubmit({ overall, dimensions: d, tags, ...(comment.trim() ? { comment: comment.trim() } : {}), ...(nps !== null ? { recommendNps: nps } : {}), locale: lang.startsWith("ar") ? "ar" : "en" });
  };
  const shown = comment.trim().length >= 3 ? check : null;
  const health = shown?.categories.includes("HEALTH_DETAIL") && shown.categories.length === 1;
  const errCode = error instanceof ApiError ? error.code : undefined;

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate data-testid="feedback-form">
      <header className="kx-card overflow-hidden">
        <div className="bg-linear-to-br from-primary/10 via-ocean/5 to-transparent p-5 sm:p-6">
          <StatusChip tone="brand" className="mb-3" data-testid="feedback-type">{t(`fb.type.${form.providerType}`)}</StatusChip>
          <h1 className="text-2xl leading-tight sm:text-3xl">{t("fb.form.title")}</h1>
          <p className="mt-1 text-muted-foreground" data-testid="feedback-provider"><bdi>{name}</bdi></p>
        </div>
      </header>

      <section className="kx-card space-y-3 p-5 sm:p-6" aria-labelledby="fb-overall">
        <h2 id="fb-overall" className="text-lg font-semibold">{t("fb.form.overallQ")} <span className="text-destructive" aria-hidden="true">*</span></h2>
        <StarScale value={overall} onChange={(n) => { setOverall(n); setTouched(true); }} label={t("fb.form.overallQ")} describedBy={touched && !overall ? "fb-overall-err" : undefined} testId="fb-overall" />
        {touched && !overall && <p id="fb-overall-err" role="alert" className="text-sm font-medium text-destructive">{t("fb.form.needOverall")}</p>}
      </section>

      {details.length > 0 && (
        <section className="kx-card space-y-1 p-5 sm:p-6" aria-labelledby="fb-details">
          <h2 id="fb-details" className="text-lg font-semibold">{t("fb.form.detailsTitle")}</h2>
          <p className="pb-2 text-sm text-muted-foreground">{t("fb.form.detailsHint")}</p>
          <ul className="divide-y">
            {details.map((d) => (
              <li key={d.key} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6" data-testid={`fb-dim-${d.key}`}>
                <span id={`fb-dim-l-${d.key}`} className="text-sm font-medium">{labelOf(d, lang)}</span>
                <StarScale size="md" value={dims[d.key] ?? 0} onChange={(n) => setDims((c) => ({ ...c, [d.key]: n }))} label={labelOf(d, lang)} testId={`fb-dim-${d.key}-stars`} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {form.config.tags.length > 0 && (
        <section className="kx-card space-y-3 p-5 sm:p-6" aria-labelledby="fb-tags">
          <div><h2 id="fb-tags" className="text-lg font-semibold">{t("fb.form.tagsTitle")}</h2><p className="text-sm text-muted-foreground">{t("fb.form.tagsHint", { max: form.config.maxTags })}</p></div>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="fb-tags">
            {form.config.tags.map((tag) => {
              const on = tags.includes(tag.key);
              const Icon = on ? Check : tag.tone === "NEGATIVE" ? ThumbsDown : ThumbsUp;
              return (
                <button key={tag.key} type="button" aria-pressed={on} onClick={() => toggleTag(tag.key)} data-testid={`fb-tag-${tag.key}`}
                  className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? (tag.tone === "NEGATIVE" ? "border-warning bg-warning-soft text-foreground" : "border-primary bg-primary text-primary-foreground") : "border-border bg-card hover:border-primary/60 hover:bg-accent")}>
                  <Icon className="h-4 w-4" aria-hidden="true" />{labelOf(tag, lang)}
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section className="kx-card space-y-2 p-5 sm:p-6">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="fb-comment" className="text-lg font-semibold">{t("fb.form.commentLabel")} <span className="text-sm font-normal text-muted-foreground">({t("fb.form.commentOptional")})</span></label>
          <span className="kx-label-num text-xs text-muted-foreground" aria-live="polite">{t("fb.form.counter", { n: comment.length, max })}</span>
        </div>
        <textarea id="fb-comment" value={comment} onChange={(e) => setComment(e.target.value.slice(0, max))} rows={5} maxLength={max} placeholder={t("fb.form.commentPlaceholder")}
          aria-describedby="fb-comment-hint fb-comment-check" data-testid="fb-comment"
          className={cn("w-full resize-y rounded-xl border bg-background p-3.5 text-base leading-relaxed outline-none transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40", shown?.outcome === "NEEDS_REPHRASE" && "border-warning")} />
        <p id="fb-comment-hint" className="flex items-start gap-1.5 text-xs text-muted-foreground"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("fb.form.commentHint")}</p>
        <div id="fb-comment-check" aria-live="polite">
          {shown?.outcome === "NEEDS_REPHRASE" && <StatusBanner tone="warning" icon={<PencilLine />} data-testid="fb-rephrase"><p>{t(health ? "fb.form.rephraseHealth" : "fb.form.rephrase")}</p></StatusBanner>}
          {shown?.outcome === "OK" && shown.stripped.length > 0 && <StatusBanner tone="info" icon={<ShieldCheck />} data-testid="fb-stripped"><p>{t("fb.form.strippedNote")}</p></StatusBanner>}
        </div>
      </section>

      {form.askRecommend && (
        <fieldset className="kx-card space-y-3 p-5 sm:p-6" data-testid="fb-nps">
          <legend className="sr-only">{t("fb.form.recommendQ", { name })}</legend>
          <p className="text-lg font-semibold" aria-hidden="true">{t("fb.form.recommendQ", { name })}</p>
          <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-11" role="radiogroup" aria-label={t("fb.form.recommendQ", { name })} dir="ltr">
            {NPS.map((n) => <button key={n} type="button" role="radio" aria-checked={nps === n} onClick={() => setNps(n)} data-testid={`fb-nps-${n}`}
              className={cn("kx-label-num h-11 rounded-lg border text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", nps === n ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary")}>{n}</button>)}
          </div>
          <div className="flex justify-between text-xs text-muted-foreground" dir="ltr"><span>{t("fb.form.recommendLow")}</span><span>{t("fb.form.recommendHigh")}</span></div>
        </fieldset>
      )}

      {!!error && <StatusBanner tone="danger" icon={<TriangleAlert />} role="alert" data-testid="fb-error"><p>{t(errCode === "REVIEW_EDIT_WINDOW_CLOSED" ? "fb.form.closed" : errCode === "NOT_A_COMPLETED_SERVICE" ? "fb.form.notCompleted" : errCode === "FEATURE_DISABLED" ? "fb.form.err.off" : "fb.form.err.generic")}</p></StatusBanner>}

      <div className="sticky bottom-0 z-10 -mx-4 space-y-2 border-t bg-background/95 px-4 py-3 backdrop-blur-md sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={pending} aria-disabled={!overall || pending} data-testid="fb-submit">{pending ? t("fb.form.sending") : r ? t("fb.form.update") : t("fb.form.submit")}</Button>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t(invite ? "fb.form.privacyInvite" : "fb.form.privacy")}</p>
        {r && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Clock className="h-3.5 w-3.5" aria-hidden="true" />{t("fb.form.editWindow", { date: formatDay(r.editableUntil, lang) })}</p>}
      </div>
    </form>
  );
}

/** After sending: what happens to the review, in plain words. */
export function FeedbackThanks({ result, onEdit, editable }: { result: SubmitResult; onEdit: () => void; editable: boolean }) {
  const { t } = useTranslation();
  const msg = result.outcome === "PENDING_MODERATION" ? "fb.thanks.pending" : result.outcome === "NO_COMMENT" ? "fb.thanks.noComment" : "fb.thanks.published";
  return (
    <section className="kx-card space-y-4 p-6 text-center sm:p-8" data-testid="fb-thanks" aria-live="polite">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-success-soft"><CheckCircle2 className="h-9 w-9 text-success" aria-hidden="true" /></div>
      <h1 className="text-2xl">{t("fb.thanks.title")}</h1>
      <p className="text-muted-foreground" data-testid="fb-thanks-outcome" data-outcome={result.outcome}>{t(msg)}</p>
      {result.stripped.length > 0 && <p className="text-sm text-muted-foreground">{t("fb.thanks.stripped")}</p>}
      {editable && <Button variant="outline" onClick={onEdit} data-testid="fb-edit">{t("fb.thanks.edit")}</Button>}
    </section>
  );
}
