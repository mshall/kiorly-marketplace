import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Star } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useFeature } from "@/hooks/useFeature";
import { cn } from "@/lib/utils";
import type { ServiceKind } from "@/api/feedback";

/** "Rate your experience" on a completed Kiorly booking or order (patient feedback engine, contracts 1.64.0). */
export function RateCta({ kind, id }: { kind: ServiceKind; id: string }) {
  const { t } = useTranslation();
  const fb = useFeature("kiorex.patient_feedback");
  if (!fb.enabled) return null;
  return (
    <div className="kx-card flex flex-wrap items-center justify-between gap-3 bg-linear-to-r from-pulse/10 to-transparent p-4" data-testid="rate-cta">
      <p className="flex items-center gap-2 font-medium"><Star className="h-5 w-5 fill-pulse text-pulse" aria-hidden="true" />{t("fb.form.title")}</p>
      <Link to={`/rate/${kind}/${encodeURIComponent(id)}`} className={cn(buttonVariants({ size: "sm" }))}>{t("fb.cta.rate")}</Link>
    </div>
  );
}
