import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plane } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { CardSkeleton } from "@/components/states";
import { useTravelPartnerReservations } from "@/api/surgicalCare";

const FLAG = "kiorly.surgical_travel";

function TravelBody() {
  const { t } = useTranslation();
  const [partnerId, setPartnerId] = useState("travel_partner_demo");
  const q = useTravelPartnerReservations(partnerId);
  const rows = useMemo(() => (q.data?.reservations as Array<Record<string, unknown>>) ?? [], [q.data]);

  return (
    <div className="mx-auto max-w-4xl space-y-6" data-testid="surgical-travel-portal">
      <PageHeader title={t("surgical.travelPortalTitle")} hint={t("surgical.travelPortalHint")} icon={<Plane />} />
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">{t("surgical.partnerId")}</span>
        <input
          className="h-11 w-full rounded-xl border border-input bg-card px-3 text-sm"
          value={partnerId}
          onChange={(e) => setPartnerId(e.target.value)}
          data-testid="surgical-travel-partner"
        />
      </label>
      <p className="text-sm text-muted-foreground">{String(q.data?.note ?? t("surgical.travelNoClinical"))}</p>
      {q.isLoading ? (
        <CardSkeleton rows={3} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("surgical.travelEmpty")}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={String(r.id)} className="kx-card p-3 text-sm" data-testid="surgical-travel-row">
              <div className="font-medium">
                {String(r.kind)} · {String(r.status)}
              </div>
              <div className="text-muted-foreground">
                case {String(r.caseId)}
                {r.holdExpiresAt ? ` · hold until ${String(r.holdExpiresAt)}` : ""}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function SurgicalTravelPortalPage() {
  return (
    <FeatureGate flag={FLAG}>
      <TravelBody />
    </FeatureGate>
  );
}
