import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { CheckCircle2, MessageSquareHeart, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardSkeleton } from "@/components/states";
import { PageHeader, StatusBanner } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { NPS, surveyErrorKey, useAnswerSurvey, useSurvey } from "@/api/survey";
import { cn } from "@/lib/utils";
import { useFeature } from "@/hooks/useFeature";
import RateServicePage from "@/pages/RateServicePage";

/** `/survey/:token`: rate a visit from a provider's review invitation (no sign-in; the signed link is the key). The answer goes to the provider; Kiorly keeps the score only. */
export default function SurveyPage() {
  // contracts 1.64.0: with the patient feedback engine on, a product's survey link opens the one Kiorly review form (stars per provider type + 0-10); asked once
  const fb = useFeature("kiorex.patient_feedback");
  if (fb.isLoading) return <CardSkeleton rows={2} />;
  if (fb.enabled) return <RateServicePage />;
  return <LegacySurvey />;
}

function LegacySurvey() {
  const { token = "" } = useParams();
  const { t } = useTranslation();
  const q = useSurvey(token);
  const send = useAnswerSurvey(token);
  const [nps, setNps] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const code = (e: unknown) => surveyErrorKey(e instanceof ApiError ? e.code : undefined);
  const done = send.isSuccess || q.data?.answered || (send.error instanceof ApiError && send.error.code === "ALREADY_ANSWERED");
  return (
    <div className="mx-auto max-w-xl space-y-6" data-testid="survey">
      <PageHeader title={t("care.survey.title")} hint={q.data ? t("care.survey.hint", { org: q.data.orgName }) : undefined} icon={<MessageSquareHeart />} />
      {q.isLoading ? <CardSkeleton rows={2} /> : q.error ? (
        <StatusBanner tone="warning" icon={<TriangleAlert />} data-testid="survey-error" role="alert"><p>{t(`care.survey.err.${code(q.error)}`)}</p></StatusBanner>
      ) : done ? (
        <section className="kx-card space-y-3 p-6 text-center" data-testid="survey-thanks" aria-live="polite">
          <CheckCircle2 className="mx-auto h-10 w-10 text-success" aria-hidden="true" />
          <p className="font-medium">{t(send.isSuccess ? "care.survey.thanks" : "care.survey.err.answered")}</p>
        </section>
      ) : (
        <form className="kx-card space-y-6 p-5" onSubmit={(e) => { e.preventDefault(); if (nps !== null && !send.isPending) send.mutate({ nps, ...(comment.trim() ? { comment: comment.trim() } : {}) }); }}>
          <fieldset className="space-y-3">
            <legend className="font-medium">{t("care.survey.question", { org: q.data!.orgName })}</legend>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("care.survey.question", { org: q.data!.orgName })} dir="ltr">
              {NPS.map((n) => <button key={n} type="button" role="radio" aria-checked={nps === n} onClick={() => setNps(n)} data-testid={`survey-nps-${n}`}
                className={cn("kx-label-num h-11 w-11 rounded-lg border text-sm font-semibold transition-colors", nps === n ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary")}>{n}</button>)}
            </div>
            <div className="flex justify-between text-xs text-muted-foreground"><span>{t("care.survey.low")}</span><span>{t("care.survey.high")}</span></div>
          </fieldset>
          <div className="space-y-1.5">
            <label htmlFor="survey-comment" className="text-sm font-medium">{t("care.survey.comment")}</label>
            <textarea id="survey-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={4} className="w-full rounded-lg border bg-background p-3 text-sm" aria-describedby="survey-comment-hint" data-testid="survey-comment" />
            <p id="survey-comment-hint" className="text-xs text-muted-foreground">{t("care.survey.commentHint")}</p>
          </div>
          {send.error && !(send.error instanceof ApiError && send.error.code === "ALREADY_ANSWERED") && <StatusBanner tone="danger" icon={<TriangleAlert />} role="alert"><p>{t(`care.survey.err.${code(send.error)}`)}</p></StatusBanner>}
          <Button type="submit" size="lg" disabled={nps === null || send.isPending} data-testid="survey-send">{t("care.survey.send")}</Button>
          <p className="text-xs text-muted-foreground">{t("care.survey.privacy", { org: q.data!.orgName })}</p>
        </form>
      )}
    </div>
  );
}
