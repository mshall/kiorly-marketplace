import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ClipboardList, ShieldAlert } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader, StatusBanner } from "@/components/kit";
import { CardSkeleton } from "@/components/states";
import { useSurgicalCaseWorkspace, useSurgicalPatientActions } from "@/api/surgicalCare";
import { Button } from "@/components/ui/button";
import { CaseValuePanel } from "./CaseValuePanel";

const FLAG = "kiorly.surgical_care";

function CaseBody() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const ws = useSurgicalCaseWorkspace(id);
  const act = useSurgicalPatientActions(id);

  if (ws.isLoading) return <CardSkeleton rows={3} />;
  if (ws.error || !ws.data) {
    return <p className="text-sm text-muted-foreground" data-testid="surgical-case-error">{t("surgical.caseMissing")}</p>;
  }

  const c = ws.data.case as {
    id: string;
    journeyStatus: string;
    medicalReadiness: string;
    clinicalConsentRecorded: boolean;
    coordinatorRef?: string | null;
    operatingModel: string;
    procedureId?: string | null;
  };
  const quotes = (ws.data.quotations as Array<{ quotationId: string; status: string; patientPayableMinor: number; currency: string }>) ?? [];
  const travel = (ws.data.travel as Array<{ id: string; kind: string; status: string }>) ?? [];
  // Sections the server sends only to the roles entitled to them (patient, clinician, coordinator, finance, operations).
  const labels = (ws.data.labels as Record<"ar" | "en", Record<string, string>> | undefined)?.[i18n.language?.startsWith("ar") ? "ar" : "en"];
  const payments = ws.data.payments as { currency: string | null; payableMinor: number | null; netPaidMinor: number; payments: Array<{ paymentId: string; state: string }> } | undefined;
  const facility = ws.data.facility as { facilityRef: string | null; hold: { resourceKey: string; status: string; startsAt: string } | null } | undefined;
  const evidence = ws.data.evidence as { version: number | null; events: Array<{ version: number; kind: string; at: string }> } | undefined;
  const states = (ws.data.states as Record<"ar" | "en", Record<string, string>> | undefined)?.[i18n.language?.startsWith("ar") ? "ar" : "en"];
  const patient = ws.data.viewerRole === "patient";
  const show = (code: string) => states?.[code] ?? code;
  const money = (minor: number | null) => (minor === null || !payments?.currency ? "—" : `${(minor / 100).toFixed(2)} ${payments.currency}`);

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="surgical-case">
      <PageHeader title={t("surgical.caseTitle")} hint={t("surgical.caseHint")} icon={<ClipboardList />} />
      <StatusBanner tone="warning" icon={<ShieldAlert />}>
        <p>{String(ws.data.emergencyNote ?? t("surgical.emergency"))}</p>
      </StatusBanner>

      {patient && ["COMPLETED", "CLOSED"].includes(c.journeyStatus) && <Link className="inline-block font-medium text-primary underline" to={`/rate/surgery/${encodeURIComponent(id ?? "")}`} data-testid="surgical-rate">{t("fb.rateHospital")}</Link>}

      <dl className="kx-card grid gap-3 p-4 sm:grid-cols-2">
        <div><dt className="text-xs text-muted-foreground">{t("surgical.status")}</dt><dd className="font-medium" data-testid="surgical-case-status">{show(c.journeyStatus)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("surgical.readiness")}</dt><dd className="font-medium">{show(c.medicalReadiness)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("surgical.consent")}</dt><dd className="font-medium">{c.clinicalConsentRecorded ? t("surgical.yes") : t("surgical.no")}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("surgical.coordinator")}</dt><dd className="font-medium">{c.coordinatorRef || t("surgical.unassigned")}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("surgical.model")}</dt><dd className="font-medium">{c.operatingModel}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("surgical.procedure")}</dt><dd className="font-medium">{c.procedureId || "—"}</dd></div>
      </dl>

      <section aria-labelledby="surgical-quotes-h">
        <h2 id="surgical-quotes-h" className="mb-2 text-lg font-semibold">{t("surgical.quotations")}</h2>
        {quotes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("surgical.noQuotes")}</p>
        ) : (
          <ul className="space-y-2">
            {quotes.map((q) => (
              <li key={q.quotationId} className="kx-card p-3 text-sm">
                <span className="font-medium">{q.quotationId}</span> · {show(q.status)} · {(q.patientPayableMinor / 100).toFixed(2)} {q.currency}
                {patient && q.status === "ISSUED" ? (
                  <>
                  <Button size="sm" className="ms-3" disabled={act.accept.isPending} onClick={() => act.accept.mutate(q.quotationId)} data-testid={`surgical-accept-${q.quotationId}`}>
                    {t("surgical.acceptQuote")}
                  </Button>
                  <Button size="sm" variant="outline" className="ms-2" disabled={act.decline.isPending} onClick={() => act.decline.mutate(q.quotationId)} data-testid={`surgical-decline-${q.quotationId}`}>
                    {t("surgical.declineQuote")}
                  </Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {act.accept.error ? <p role="alert" className="mt-2 text-sm font-medium text-destructive">{t("surgical.acceptFailed")}</p> : null}
      </section>

      <section aria-labelledby="surgical-travel-h">
        <h2 id="surgical-travel-h" className="mb-2 text-lg font-semibold">{t("surgical.travel")}</h2>
        {travel.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("surgical.noTravel")}</p>
        ) : (
          <ul className="space-y-2">
            {travel.map((r) => (
              <li key={r.id} className="kx-card p-3 text-sm">{show(r.kind)} · {show(r.status)}</li>
            ))}
          </ul>
        )}
      </section>
      {labels && payments ? (
        <section className="kx-card p-4 text-sm" data-testid="surgical-payments">
          <h2 className="mb-2 text-lg font-semibold">{labels.payments}</h2>
          <p><bdi>{money(payments.netPaidMinor)}</bdi> / <bdi>{money(payments.payableMinor)}</bdi></p>
          <ul>{payments.payments.map((p) => <li key={p.paymentId}><bdi>{p.paymentId}</bdi> · {show(p.state)}</li>)}</ul>
        </section>
      ) : null}
      {labels && facility ? (
        <section className="kx-card p-4 text-sm" data-testid="surgical-facility">
          <h2 className="mb-2 text-lg font-semibold">{labels.facility}</h2>
          <p>{facility.hold ? <><bdi>{facility.hold.resourceKey}</bdi> · {show(facility.hold.status)} · <bdi>{new Date(facility.hold.startsAt).toLocaleString(i18n.language)}</bdi></> : "—"}</p>
        </section>
      ) : null}
      {labels && evidence ? (
        <section className="kx-card p-4 text-sm" data-testid="surgical-evidence">
          <h2 className="mb-2 text-lg font-semibold">{labels.evidence}</h2>
          <ul>{evidence.events.map((e) => <li key={`${e.version}-${e.kind}-${e.at}`}>v{e.version} · {show(e.kind)}</li>)}</ul>
        </section>
      ) : null}
      {patient ? (
        <section className="space-y-2">
          <Button variant="outline" disabled={act.complication.isPending || act.complication.isSuccess} onClick={() => act.complication.mutate()} data-testid="surgical-complication">
            {t("surgical.reportComplication")}
          </Button>
          {act.complication.isSuccess ? <p role="status" className="text-sm">{t("surgical.complicationSent")}</p> : null}
          {act.complication.error ? <p role="alert" className="text-sm font-medium text-destructive">{t("surgical.complicationFailed")}</p> : null}
        </section>
      ) : null}
      {patient && id ? <CaseValuePanel caseId={id} /> : null}
      <p className="text-xs text-muted-foreground">{t("surgical.quoteNotConsent")}</p>
    </div>
  );
}

export default function SurgicalCasePage() {
  return (
    <FeatureGate flag={FLAG}>
      <CaseBody />
    </FeatureGate>
  );
}
