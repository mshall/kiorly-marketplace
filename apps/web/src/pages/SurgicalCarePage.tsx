import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Hospital, ShieldAlert } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader, StatusBanner } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { CardSkeleton } from "@/components/states";
import { useCreateSurgicalInquiry, useSurgicalCases, useSurgicalProcedures } from "@/api/surgicalCare";
import { ApiError } from "@/api/errors";
import { useMarket } from "@/components/MarketSelector";

const FLAG = "kiorly.surgical_care";

/**
 * Assessment-first Surgical Care marketplace section.
 * No countdown timers, artificial scarcity, or impulse-purchase UX.
 * Flag OFF → awaiting / unavailable (FeatureGate).
 */
function SurgicalCareBody() {
  const { t, i18n } = useTranslation();
  const ar = i18n.language?.startsWith("ar");
  const market = useMarket() || "EG";
  const procs = useSurgicalProcedures(market);
  const create = useCreateSurgicalInquiry();
  const mine = useSurgicalCases();
  const incomplete = create.error instanceof ApiError && create.error.code === "REGISTRATION_INCOMPLETE";
  const [selected, setSelected] = useState<string>("");
  const [createdId, setCreatedId] = useState<string | null>(null);

  const list = useMemo(() => procs.data ?? [], [procs.data]);

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="surgical-care">
      <PageHeader title={t("surgical.title")} hint={t("surgical.hint")} icon={<Hospital />} />
      <StatusBanner tone="warning" icon={<ShieldAlert />} data-testid="surgical-trust">
        <p>{t("surgical.trust")}</p>
        <p className="mt-1 text-sm">{t("surgical.emergency")}</p>
      </StatusBanner>

      <nav className="flex flex-wrap gap-3 text-sm font-medium">
        <Link className="underline underline-offset-4" to="/surgical-care/discover">{t("mt.discovery.title")}</Link>
        <Link className="underline underline-offset-4" to="/medical-travel">{t("mt.market.title")}</Link>
      </nav>

      {mine.data?.length ? (
        <section className="space-y-2" aria-labelledby="surgical-mine-h">
          <h2 id="surgical-mine-h" className="text-lg font-semibold">{t("surgical.myCases")}</h2>
          <ul className="space-y-2">
            {mine.data.map((c) => {
              const p = list.find((x) => x.procedureId === c.procedureId);
              return (
                <li key={c.id}>
                  <Link to={`/surgical-care/cases/${c.id}`} className="kx-card kx-card-interactive block p-3 text-sm" data-testid={`surgical-mine-${c.id}`}>
                    <bdi className="font-medium">{p ? (ar ? p.nameAr : p.nameEn) : (c.procedureId ?? c.id)}</bdi>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="space-y-3" aria-labelledby="surgical-proc-h">
        <h2 id="surgical-proc-h" className="text-lg font-semibold">{t("surgical.procedures")}</h2>
        {procs.isLoading ? (
          <CardSkeleton rows={2} />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="surgical-empty">{t("surgical.empty")}</p>
        ) : (
          <ul className="space-y-3">
            {list.map((p) => {
              const name = ar ? p.nameAr : p.nameEn;
              const desc = ar ? p.descriptionAr : p.descriptionEn;
              return (
                <li key={p.id}>
                  <label className="kx-card flex cursor-pointer gap-3 p-4">
                    <input
                      type="radio"
                      name="procedure"
                      className="mt-1"
                      checked={selected === p.procedureId}
                      onChange={() => setSelected(p.procedureId)}
                      data-testid={`surgical-proc-${p.procedureId}`}
                    />
                    <span>
                      <span className="block font-medium">{name}</span>
                      <span className="block text-sm text-muted-foreground">{desc || p.specialty}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">{t("surgical.complexity")}: {p.complexity}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {create.error ? (
        <p role="alert" className="text-sm font-medium text-destructive" data-testid="surgical-inquiry-error">
          {incomplete ? <>{t("surgical.completeProfile")} <Link className="underline" to="/account">{t("surgical.openProfile")}</Link></> : t("surgical.inquiryFailed")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={!selected || create.isPending}
          data-testid="surgical-start-inquiry"
          onClick={() => {
            create.mutate({ market, procedureId: selected, preferredLanguage: ar ? "ar" : "en" }, { onSuccess: (c) => setCreatedId(c.id) });
          }}
        >
          {t("surgical.startInquiry")}
        </Button>
        {createdId ? (
          <Button asChild variant="outline" data-testid="surgical-open-case">
            <Link to={`/surgical-care/cases/${createdId}`}>{t("surgical.openCase")}</Link>
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{t("surgical.assessmentFirst")}</p>
    </div>
  );
}

export default function SurgicalCarePage() {
  return (
    <FeatureGate flag={FLAG}>
      <SurgicalCareBody />
    </FeatureGate>
  );
}
