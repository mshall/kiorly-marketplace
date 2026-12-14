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

type ConfigsResponse = { configs: Array<{ id: string; provider: string; revision: number; state: string; configDigest: string }> };
type HealthResponse = { evidence?: string; persistence?: string; operatingMode?: string; realUserMigrationGate?: string };
type ApprovalsResponse = { approvals?: Array<{ id: string; kind: string; subjectRef: string; status: string }> };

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

  const hubQ = useQuery({
    queryKey: ["idp-provider-ops-hub"],
    queryFn: () => rawApi<Hub>("GET", "/admin/internal/control-center/identity-providers"),
    retry: false,
    enabled: panel === "overview",
  });

  const configsQ = useQuery({
    queryKey: ["idp-provider-configs"],
    queryFn: () => rawApi<ConfigsResponse>("GET", "/admin/internal/control-center/identity-providers/configs"),
    retry: false,
    enabled: panel === "configuration",
  });

  const approvalsQ = useQuery({
    queryKey: ["idp-provider-approvals"],
    queryFn: () => rawApi<ApprovalsResponse>("GET", "/admin/internal/control-center/identity-providers/approvals"),
    retry: false,
    enabled: panel === "migration",
  });

  const healthQ = useQuery({
    queryKey: ["idp-provider-health"],
    queryFn: () => rawApi<HealthResponse>("GET", "/admin/internal/control-center/identity-providers/health"),
    retry: false,
    enabled: panel === "security",
  });

  const loading =
    (panel === "overview" && hubQ.isLoading) ||
    (panel === "configuration" && configsQ.isLoading) ||
    (panel === "migration" && approvalsQ.isLoading) ||
    (panel === "security" && healthQ.isLoading);

  const error = hubQ.error ?? configsQ.error ?? approvalsQ.error ?? healthQ.error;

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

      {panel === "configuration" && configsQ.data ? (
        <section className="rounded-xl border p-4" data-testid="idp-configuration-live" aria-labelledby="idp-cfg-h">
          <h2 id="idp-cfg-h" className="mb-2 text-sm font-semibold">{t("identityProviders.configurationTitle")}</h2>
          <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.configurationHint")}</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="bg-muted/50 text-start">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.colId")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.colKind")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.colRevision")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.colState")}</th>
                </tr>
              </thead>
              <tbody>
                {configsQ.data.configs.map((c) => (
                  <tr key={c.id} className="border-t" data-testid={`idp-config-${c.id}`}>
                    <td className="px-3 py-2 font-mono text-xs">{c.id}</td>
                    <td className="px-3 py-2 font-mono">{c.provider}</td>
                    <td className="px-3 py-2">{c.revision}</td>
                    <td className="px-3 py-2 font-semibold">{c.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {panel === "migration" && approvalsQ.data ? (
        <section className="rounded-xl border p-4" data-testid="idp-migration-live" aria-labelledby="idp-mig-h">
          <h2 id="idp-mig-h" className="mb-2 text-sm font-semibold">{t("identityProviders.migrationTitle")}</h2>
          <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.migrationHint")}</p>
          {!approvalsQ.data.approvals?.length ? (
            <p className="text-sm text-muted-foreground">{t("identityProviders.migrationEmpty")}</p>
          ) : (
            <ul className="divide-y rounded-lg border text-sm">
              {approvalsQ.data.approvals.map((a) => (
                <li key={a.id} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                  <span className="font-mono text-xs">{a.id}</span>
                  <span>{a.kind}</span>
                  <span className="text-xs text-muted-foreground">{a.subjectRef}</span>
                  <span className="font-semibold">{a.status}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {panel === "security" && healthQ.data ? (
        <section className="rounded-xl border p-4" data-testid="idp-security-live" aria-labelledby="idp-sec-h">
          <h2 id="idp-sec-h" className="mb-2 text-sm font-semibold">{t("identityProviders.securityTitle")}</h2>
          <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.securityHint")}</p>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">{t("identityProviders.colEvidence")}</dt><dd className="font-mono">{healthQ.data.evidence ?? "—"}</dd></div>
            <div><dt className="text-muted-foreground">{t("identityProviders.colPersistence")}</dt><dd className="font-mono">{healthQ.data.persistence ?? "—"}</dd></div>
            <div><dt className="text-muted-foreground">{t("identityProviders.operatingMode")}</dt><dd className="font-mono">{healthQ.data.operatingMode ?? "—"}</dd></div>
            <div><dt className="text-muted-foreground">{t("identityProviders.colMigrationGate")}</dt><dd className="font-mono">{healthQ.data.realUserMigrationGate ?? "—"}</dd></div>
          </dl>
        </section>
      ) : null}

      {loading ? <LoadingState label={t("identityProviders.loading")} /> : null}
      {error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            if (panel === "overview") void hubQ.refetch();
            if (panel === "configuration") void configsQ.refetch();
            if (panel === "migration") void approvalsQ.refetch();
            if (panel === "security") void healthQ.refetch();
          }}
        />
      ) : null}

      {panel === "overview" && hubQ.data ? (
        <div className="space-y-6">
          <section className="rounded-xl border p-4" aria-labelledby="idp-mode">
            <h2 id="idp-mode" className="mb-2 text-sm font-semibold">{t("identityProviders.modeTitle")}</h2>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">{t("identityProviders.operatingMode")}</dt><dd className="font-mono" data-testid="idp-operating-mode">{hubQ.data.summary.operatingMode}</dd></div>
              <div><dt className="text-muted-foreground">{t("identityProviders.primary")}</dt><dd className="font-mono">{hubQ.data.summary.primary}</dd></div>
              <div><dt className="text-muted-foreground">{t("identityProviders.secondary")}</dt><dd className="font-mono">{hubQ.data.summary.secondary ?? "—"}</dd></div>
              <div><dt className="text-muted-foreground">{t("identityProviders.silentFailover")}</dt><dd>{String(hubQ.data.summary.silentFailoverOnAuthFailure)}</dd></div>
            </dl>
            <ul className="mt-3 list-inside list-disc text-sm text-muted-foreground">
              {hubQ.data.summary.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground" data-testid="idp-contract-seam">
              {t("identityProviders.contractSeam", {
                pkg: hubQ.data.summary.contractSeam.package,
                ref: hubQ.data.summary.contractSeam.accountRef,
                sha: hubQ.data.summary.contractSeam.accountSha,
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
                  {hubQ.data.summary.providers.map((p) => (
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
              {hubQ.data.lifecycle.map((row) => (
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
              <li>{t("identityProviders.governance.makerChecker")}: {String(hubQ.data.governance.makerChecker)}</li>
              <li>{t("identityProviders.governance.noToggle")}: {String(!hubQ.data.governance.booleanToggleActivation)}</li>
              <li>{t("identityProviders.governance.noForcedCutover")}: {String(!hubQ.data.governance.cognitoForcedCutover)}</li>
              <li>{t("identityProviders.governance.noProductSuperGrant")}: {String(!hubQ.data.governance.productSupersAutoGrant)}</li>
            </ul>
          </section>
        </div>
      ) : null}
    </div>
  );
}