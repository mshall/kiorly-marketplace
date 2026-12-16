import { useTranslation } from "react-i18next";
import { LayoutDashboard } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { CardSkeleton } from "@/components/states";
import { useSurgicalOpsCenter } from "@/api/surgicalCare";
import { useMarket } from "@/components/MarketSelector";

const FLAG = "kiorly.surgical_care";

function OpsBody() {
  const { t } = useTranslation();
  const market = useMarket() || "EG";
  const ops = useSurgicalOpsCenter(market);

  if (ops.isLoading) return <CardSkeleton rows={3} />;
  const data = ops.data ?? {};
  const byStatus = (data.byStatus as Record<string, number>) ?? {};
  const queues = (data.queues as Record<string, string[]>) ?? {};

  return (
    <div className="mx-auto max-w-4xl space-y-6" data-testid="surgical-ops">
      <PageHeader title={t("surgical.opsTitle")} hint={t("surgical.opsHint")} icon={<LayoutDashboard />} />
      <p className="text-sm text-muted-foreground">{String(data.note ?? "")}</p>
      <section className="kx-card p-4">
        <h2 className="mb-2 font-semibold">{t("surgical.byStatus")}</h2>
        <ul className="grid gap-2 sm:grid-cols-2">
          {Object.entries(byStatus).map(([k, v]) => (
            <li key={k} className="flex justify-between text-sm"><span>{k}</span><span className="font-medium">{v}</span></li>
          ))}
        </ul>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">{t("surgical.queues")}</h2>
        {Object.entries(queues).map(([name, ids]) => (
          <div key={name} className="kx-card p-3">
            <h3 className="text-sm font-medium">{name} ({ids.length})</h3>
            <p className="mt-1 break-all text-xs text-muted-foreground">{ids.slice(0, 8).join(", ") || "—"}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

export default function SurgicalOpsPage() {
  return (
    <FeatureGate flag={FLAG}>
      <OpsBody />
    </FeatureGate>
  );
}
