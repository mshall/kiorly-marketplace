import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { TriangleAlert } from "lucide-react";
import { CardSkeleton } from "@/components/states";
import { StatusBanner } from "@/components/kit";
import { FeatureGate } from "@/hooks/useFeature";
import { ApiError } from "@/api/errors";
import { useReviewForm, useSubmitFeedback, type FormSource, type SubmitResult } from "@/api/feedback";
import { FeedbackForm, FeedbackThanks } from "@/components/feedback/FeedbackForm";
import { track } from "@/lib/analytics";

const errKey = (e: unknown) => {
  const c = e instanceof ApiError ? e.code : undefined;
  return c === "SURVEY_EXPIRED" ? "expired" : c === "SURVEY_INVALID" ? "invalid" : c === "FEATURE_DISABLED" ? "off" : c === "SERVICE_NOT_FOUND" || c === "BOOKING_NOT_FOUND" ? "notfound" : "generic";
};

function Rate({ source }: { source: FormSource }) {
  const { t } = useTranslation();
  const invite = "token" in source;
  const q = useReviewForm(source);
  const send = useSubmitFeedback(source);
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [now] = useState(() => Date.now()); // render stays pure; the server enforces the edit window anyway
  if (q.isLoading) return <CardSkeleton rows={3} />;
  if (q.error) return <StatusBanner tone="warning" icon={<TriangleAlert />} role="alert" data-testid="fb-load-error"><p>{t(`fb.form.err.${errKey(q.error)}`)}</p></StatusBanner>;
  const f = q.data!;
  if (result) return <FeedbackThanks result={result} editable={new Date(result.review.editableUntil).getTime() > now} onEdit={() => setResult(null)} />;
  if (!f.completed) return <StatusBanner tone="info" icon={<TriangleAlert />} data-testid="fb-not-completed"><p>{t("fb.form.notCompleted")}</p></StatusBanner>;
  if (f.review && !f.editable) return <StatusBanner tone="info" icon={<TriangleAlert />} data-testid="fb-closed"><p>{t("fb.form.closed")}</p></StatusBanner>;
  return (
    <FeedbackForm form={f} invite={invite} pending={send.isPending} error={send.error}
      onSubmit={(b) => send.mutate(b, { onSuccess: (r) => { track("review_submitted", { providerType: f.providerType, outcome: r.outcome }); setResult(r); window.scrollTo({ top: 0, behavior: "smooth" }); } })} />
  );
}

/** `/rate/:kind/:id` (signed in: a completed Kiorly booking or order) and `/review/:token` (a provider's signed invitation, no sign-in). One form for every provider type. */
export default function RateServicePage() {
  const { kind, id, token } = useParams();
  const source: FormSource = token ? { token } : { kind: (kind ?? "booking") as "booking", id: id ?? "" };
  return (
    <div className="mx-auto max-w-2xl pb-6" data-testid="rate-page">
      <FeatureGate flag="kiorex.patient_feedback"><Rate source={source} /></FeatureGate>
    </div>
  );
}
