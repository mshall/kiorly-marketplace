import { useTranslation } from "react-i18next";
import { Shield } from "lucide-react";
import { PageHeader, StatusChip } from "@/components/kit";
import { ErrorState, LoadingState } from "@/components/states";
import { useInsuranceAdapters, useInsuranceHealth, useInsurancePartners } from "@/api/insuranceControl";

type Partner = { partnerRef: string; legalName: string; lifecycle: string };
type Adapter = { adapterId: string; label: string; lifecycle: string; operatingMode: string };

/** Insurance Control Center scaffold: partner discovery + adapter maps. API is flag-gated. */
export default function InsuranceControlPage() {
  const { t } = useTranslation();
  const partners = useInsurancePartners();
  const adapters = useInsuranceAdapters();
  const health = useInsuranceHealth();
  const partnerRows = ((partners.data as { partners?: Partner[]; disclaimer?: string } | undefined)?.partners) ?? [];
  const adapterRows = ((adapters.data as { adapters?: Adapter[]; disclaimer?: string } | undefined)?.adapters) ?? [];
  const disclaimer =
    (partners.data as { disclaimer?: string } | undefined)?.disclaimer ??
    (adapters.data as { disclaimer?: string } | undefined)?.disclaimer ??
    "";
  const healthBody = health.data as { curacelAuthenticated?: boolean; reason?: string } | undefined;

  return (
    <div data-testid="insurance-control">
      <PageHeader
        title={t("insuranceControl.title", { defaultValue: "Insurance Control Center" })}
        hint={t("insuranceControl.hint", { defaultValue: "Partner discovery and adapter status. Credentials are never shown." })}
        icon={<Shield />}
        badge={
          healthBody ? (
            <StatusChip tone={healthBody.curacelAuthenticated ? "brand" : "warning"} data-testid="ins-health">
              {healthBody.curacelAuthenticated ? t("insuranceControl.authOk") : String(healthBody.reason ?? "UNKNOWN")}
            </StatusChip>
          ) : undefined
        }
      />
      {disclaimer ? (
        <p className="mb-4 text-sm text-muted-foreground" data-testid="ins-disclaimer">{disclaimer}</p>
      ) : partners.error || adapters.error ? (
        <div className="mb-4" data-testid="ins-disclaimer"><ErrorState error={partners.error ?? adapters.error} onRetry={() => { void partners.refetch(); void adapters.refetch(); }} /></div>
      ) : (
        <div className="mb-4" data-testid="ins-disclaimer"><LoadingState /></div>
      )}
      <section className="mb-8" aria-labelledby="ins-partners-h">
        <h2 id="ins-partners-h" className="mb-2 text-base font-semibold">
          {t("insuranceControl.partners", { defaultValue: "Partners" })}
        </h2>
        <ul className="divide-y rounded-md border">
          {partnerRows.map((p) => (
            <li key={p.partnerRef} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm" data-testid={`ins-partner-${p.partnerRef}`}>
              <span>
                <span className="font-medium">{p.legalName}</span>
                <span className="ms-2 text-muted-foreground">{p.partnerRef}</span>
              </span>
              <StatusChip tone="neutral">{p.lifecycle}</StatusChip>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="ins-adapters-h">
        <h2 id="ins-adapters-h" className="mb-2 text-base font-semibold">
          {t("insuranceControl.adapters", { defaultValue: "Adapters" })}
        </h2>
        <ul className="divide-y rounded-md border">
          {adapterRows.map((a) => (
            <li key={a.adapterId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm" data-testid={`ins-adapter-${a.adapterId}`}>
              <span className="font-medium">{a.label}</span>
              <span className="text-muted-foreground">
                {a.lifecycle} · {a.operatingMode}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
