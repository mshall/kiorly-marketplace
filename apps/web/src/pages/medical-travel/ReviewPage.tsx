import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { MT, useGet, type Named } from "@/api/medicalTravel";
import { ApiError } from "@/api/errors";
import { ActionButton, ActionForm, Rows, Section, money, nameOf, useArabic, useStatus, when } from "./shared";

/** Two counterparties of an agency: Kiorly operations (qualification and publication) and the surgeon (their own agreements). The API decides who sees what. */
const forbidden = (e: unknown) => e instanceof ApiError && e.status === 403;

function EntitlementForm() {
  const { t } = useTranslation();
  const [id, setId] = useState("");
  return (
    <Section title={t("mt.review.entitlement")}>
      <input className="h-11 w-full rounded-xl border border-input bg-card px-3 text-sm" aria-label={t("mt.review.agencyId")} placeholder={t("mt.review.agencyId")} value={id} onChange={(e) => setId(e.target.value)} />
      {id && <ActionForm path={`${MT}/review/agencies/${encodeURIComponent(id)}/entitlement`} submit={t("mt.save")} fields={[
        { name: "active", label: t("mt.review.entitled"), type: "checkbox" },
        { name: "reason", label: t("mt.reason"), required: true },
      ]} />}
    </Section>
  );
}

function Body() {
  const { t } = useTranslation();
  const ar = useArabic();
  const status = useStatus();
  const agencies = useGet<Array<Named & { legalName: string; licenceNumber: string; licenceValidTo: string; country: string }>>(`${MT}/review/agencies`);
  const packages = useGet<Array<{ id: string; titleEn: string; titleAr: string; priceMinor: number; currency: string }>>(`${MT}/review/packages`);
  const mine = useGet<Array<{ id: string; status: string; agency: Named | null; validFrom: string }>>(`${MT}/practitioner/agreements`);
  return (
    <div className="mx-auto max-w-4xl space-y-5" data-testid="mt-review">
      <PageHeader title={t("mt.review.title")} hint={t("mt.review.hint")} icon={<ShieldCheck />} />
      {!forbidden(agencies.error) && <EntitlementForm />}
      {!forbidden(agencies.error) && (
      <Section title={t("mt.review.agencies")}>
        <Rows query={agencies} empty={t("mt.empty")} render={(a) => (
          <>
            <p><bdi className="font-medium">{nameOf(a, ar)}</bdi> · <bdi>{a.legalName}</bdi> · {a.country} · {a.licenceNumber} · {when(a.licenceValidTo, ar)}</p>
            <ActionForm path={`${MT}/review/agencies/${a.id}`} submit={t("mt.save")} fields={[
              { name: "decision", label: t("mt.review.decision"), type: "select", required: true, options: [["APPROVED", status("APPROVED")], ["REJECTED", status("REJECTED")], ["SUSPENDED", status("SUSPENDED")]] },
              { name: "reason", label: t("mt.reason"), required: true },
              { name: "kiorexAgreementRef", label: t("mt.review.agreementRef") },
            ]} />
          </>
        )} />
      </Section>
      )}
      {!forbidden(packages.error) && (
      <Section title={t("mt.review.packages")}>
        <Rows query={packages} empty={t("mt.empty")} render={(p) => (
          <>
            <p><bdi className="font-medium">{ar ? p.titleAr : p.titleEn}</bdi> · {money(p.priceMinor, p.currency, ar)}</p>
            <div className="flex gap-2">
              <ActionButton path={`${MT}/review/packages/${p.id}`} body={{ decision: "PUBLISHED" }}>{t("mt.publish")}</ActionButton>
              <ActionButton path={`${MT}/review/packages/${p.id}`} body={{ decision: "DRAFT" }}>{t("mt.review.return")}</ActionButton>
            </div>
          </>
        )} />
      </Section>
      )}
      {!(mine.error instanceof ApiError && mine.error.code === "PRACTITIONER_NOT_LINKED") && (
      <Section title={t("mt.review.myAgreements")}>
        <Rows query={mine} empty={t("mt.empty")} render={(a) => (
          <>
            <p><bdi className="font-medium">{nameOf(a.agency, ar)}</bdi> · {status(a.status)} · {when(a.validFrom, ar)}</p>
            {a.status === "PROPOSED" && (
              <div className="flex gap-2">
                <ActionButton path={`${MT}/practitioner/agreements/${a.id}/decision`} body={{ decision: "ACTIVE" }}>{t("mt.accept")}</ActionButton>
                <ActionButton path={`${MT}/practitioner/agreements/${a.id}/decision`} body={{ decision: "REJECTED" }}>{t("mt.reject")}</ActionButton>
              </div>
            )}
          </>
        )} />
      </Section>
      )}
    </div>
  );
}

export default function ReviewPage() {
  return <FeatureGate flag="kiorex.surgical_travel"><Body /></FeatureGate>;
}
