import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { Star } from "lucide-react";
import { NotFoundState } from "@/components/feedback/NotFound";
import { ProviderReviews } from "@/components/feedback/ProviderReviews";
import { PageHeader, StatusChip } from "@/components/kit";
import { FeatureGate } from "@/hooks/useFeature";
import { typeFromSlug } from "@/api/feedback";

/** `/providers/:type/:ref`: the public reviews profile of a pharmacy, lab, imaging centre, dental organisation, nurse or physio provider (doctors keep /doctors/:id). */
export default function ProviderReviewsPage() {
  const { type = "", ref = "" } = useParams();
  const { t } = useTranslation();
  const pt = typeFromSlug(type);
  if (!pt || !ref) return <NotFoundState />;
  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="provider-reviews-page">
      <PageHeader title={t("fb.profile.title")} icon={<Star />} badge={<StatusChip tone="brand">{t(`fb.type.${pt}`)}</StatusChip>} />
      <FeatureGate flag="kiorly.patient_feedback"><ProviderReviews type={pt} providerRef={ref} providerName={t(`fb.type.${pt}`)} /></FeatureGate>
    </div>
  );
}
