import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { rawApi } from "@/api/client";
import { LoadingState, ErrorState } from "@/components/states";
import { cn } from "@/lib/utils";

type Hub = {
  evidence: string;
  enabled: boolean;
  summary: {
    operatingMode: string;
    primary: string;
    secondary: string | null;
    silentFailoverOnAuthFailure: false;
    providers: Array<{ kind: string; enabled: boolean; issuer: string | null; clientSecretRef: string | null }>;
    notes: string[];
    contractSeam: { package: string; accountRef: string; accountSha: string };
  };
  capabilities: Record<string, Array<{ capability: string; support: string; notes: string }>>;
  caller: Record<string, boolean>;
  lifecycle: Array<{ id: string; provider: string; revision: number; state: string; note: string | null }>;
  stubs: Record<string, { path: string; status: string }>;
  governance: {
    makerChecker: boolean;
    booleanToggleActivation: boolean;
    cognitoForcedCutover: boolean;
    productSupersAutoGrant: boolean;
  };
};

const TABS = [
  { to: "/control-center/identity-providers", end: true, key: "overview" },
  { to: "/control-center/identity-providers/configuration", key: "configuration" },
  { to: "/control-center/identity-providers/migration", key: "migration" },
  { to: "/control-center/identity-providers/security", key: "security" },
] as const;

/** IDP-05 Identity Provider Management Center — Global Workspace › Identity & Access. */
export default function IdentityProvidersPage() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const isOverview = pathname === "/control-center/identity-providers" || pathname === "/control-center/identity-providers/";
  const panel =
    pathname.includes("/configuration") ? "configuration"
    : pathname.includes("/migration") ? "migration"
    : pathname.includes("/security") ? "security"
    : "overview";

  const q = useQuery({
    queryKey: ["idp-provider-ops-hub"],
    queryFn: () => rawApi<Hub>("GET", "/admin/internal/control-center/identity-providers"),
    retry: false,
    enabled: panel === "overview",
  });

  return (
    <div data-testid="identity-providers" className="space-y-6">
      <PageHeader title={t("identityProviders.title")} hint={t("identityProviders.hint")} />
      <nav className="flex flex-wrap gap-2 border-b pb-2" aria-label={t("identityProviders.tabsLabel")}>
        {TABS.map((tab) => {
          const active = 'end' in tab && tab.end ? isOverview : pathname.startsWith(tab.to);
          return (
            <Link
              key={tab.key}
              to={tab.to}
              className={cn(
                "min-h-11 rounded-lg px-3 py-2 text-sm font-medium",
                active ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60",
              )}
              data-testid={`idp-tab-${tab.key}`}
            >
              {t(`identityProviders.tabs.${tab.key}`)}
            </Link>
          );
        })}
      </nav>

      {panel === "configuration" ? (
        <div data-testid="idp-configuration-stub" className="rounded-xl border p-4 text-sm text-muted-foreground">
          <h2 className="mb-2 text-sm font-semibold text-foreground">{t("identityProviders.stubs.configurationTitle")}</h2>
          <p>{t("identityProviders.stubs.configurationBody")}</p>
        </div>
      ) : null}
      {panel === "migration" ? (
        <div data-testid="idp-migration-stub" className="rounded-xl border p-4 text-sm text-muted-foreground">
          <h2 className="mb-2 text-sm font-semibold text-foreground">{t("identityProviders.stubs.migrationTitle")}</h2>
          <p>{t("identityProviders.stubs.migrationBody")}</p>
        </div>
      ) : null}
      {panel === "security" ? (
        <div data-testid="idp-security-stub" className="rounded-xl border p-4 text-sm text-muted-foreground">
          <h2 className="mb-2 text-sm font-semibold text-foreground">{t("identityProviders.stubs.securityTitle")}</h2>
          <p>{t("identityProviders.stubs.securityBody")}</p>
        </div>
      ) : null}

      {panel === "overview" && q.isLoading ? <LoadingState label={t("identityProviders.loading")} /> : null}
      {panel === "overview" && q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {panel === "overview" && q.data ? (
        <div className="space-y-6">
          <section className="rounded-xl border p-4" aria-labelledby="idp-mode">
            <h2 id="idp-mode" className="mb-2 text-sm font-semibold">{t("identityProviders.modeTitle")}</h2>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">{t("identityProviders.operatingMode")}</dt><dd className="font-mono" data-testid="idp-operating-mode">{q.data.summary.operatingMode}</dd></div>
              <div><dt className="text-muted-foreground">{t("identityProviders.primary")}</dt><dd className="font-mono">{q.data.summary.primary}</dd></div>
              <div><dt className="text-muted-foreground">{t("identityProviders.secondary")}</dt><dd className="font-mono">{q.data.summary.secondary ?? "—"}</dd></div>
              <div><dt className="text-muted-foreground">{t("identityProviders.silentFailover")}</dt><dd>{String(q.data.summary.silentFailoverOnAuthFailure)}</dd></div>
            </dl>
            <ul className="mt-3 list-inside list-disc text-sm text-muted-foreground">
              {q.data.summary.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground" data-testid="idp-contract-seam">
              {t("identityProviders.contractSeam", {
                pkg: q.data.summary.contractSeam.package,
                ref: q.data.summary.contractSeam.accountRef,
                sha: q.data.summary.contractSeam.accountSha,
              })}
            </p>
          </section>

          <section className="rounded-xl border p-4" aria-labelledby="idp-providers">
            <h2 id="idp-providers" className="mb-2 text-sm font-semibold">{t("identityProviders.providersTitle")}</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="bg-muted/50 text-start">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t("identityProviders.colKind")}</th>
                    <th className="px-3 py-2 font-medium">{t("identityProviders.colEnabled")}</th>
                    <th className="px-3 py-2 font-medium">{t("identityProviders.colIssuer")}</th>
                    <th className="px-3 py-2 font-medium">{t("identityProviders.colSecretRef")}</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.summary.providers.map((p) => (
                    <tr key={p.kind} className="border-t" data-testid={`idp-provider-${p.kind}`}>
                      <td className="px-3 py-2 font-mono">{p.kind}</td>
                      <td className="px-3 py-2">{p.enabled ? t("common.yes") : t("common.no")}</td>
                      <td className="px-3 py-2 font-mono text-xs">{p.issuer ?? "—"}</td>
                      <td className="px-3 py-2 font-mono text-xs">{p.clientSecretRef ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl border p-4" aria-labelledby="idp-lifecycle">
            <h2 id="idp-lifecycle" className="mb-2 text-sm font-semibold">{t("identityProviders.lifecycleTitle")}</h2>
            <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.lifecycleHint")}</p>
            <ul className="divide-y rounded-lg border text-sm">
              {q.data.lifecycle.map((row) => (
                <li key={row.id} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between" data-testid={`idp-lifecycle-${row.provider}`}>
                  <span className="font-mono text-xs">{row.provider} · rev {row.revision}</span>
                  <span className="font-semibold" data-testid={`idp-state-${row.provider}`}>{row.state}</span>
                  <span className="text-xs text-muted-foreground">{row.note ?? "—"}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border p-4" aria-labelledby="idp-governance">
            <h2 id="idp-governance" className="mb-2 text-sm font-semibold">{t("identityProviders.governanceTitle")}</h2>
            <ul className="list-inside list-disc text-sm text-muted-foreground">
              <li>{t("identityProviders.governance.makerChecker")}: {String(q.data.governance.makerChecker)}</li>
              <li>{t("identityProviders.governance.noToggle")}: {String(!q.data.governance.booleanToggleActivation)}</li>
              <li>{t("identityProviders.governance.noForcedCutover")}: {String(!q.data.governance.cognitoForcedCutover)}</li>
              <li>{t("identityProviders.governance.noProductSuperGrant")}: {String(!q.data.governance.productSupersAutoGrant)}</li>
            </ul>
          </section>
        </div>
      ) : null}
    </div>
  );
}
