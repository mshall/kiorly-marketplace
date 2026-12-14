import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { rawApi } from "@/api/client";
import { LoadingState, ErrorState } from "@/components/states";
import { cn } from "@/lib/utils";
import { MigrationCenterPanel } from "@/pages/identity-providers/MigrationCenterPanel";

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
type RecoveryResponse = {
  evidence?: string;
  keycloakCutover?: string;
  liveRealUserMigration?: boolean;
  principalCount?: number;
  lastSuccessfulDrillAt?: string | null;
  outOfBandBoundary?: { kind?: string };
};
type ProviderManagement = {
  operatingMode?: string;
  environment?: string;
  market?: string;
  population?: string;
  scope?: { kind: string; key: string };
  activeProviders?: Array<{
    provider: string;
    configId: string;
    revision: number;
    state: string;
    issuer: string | null;
    clientId: string | null;
    clientSecretRef: string | null;
  }>;
  registeredProviders?: Array<{ kind: string; enabled: boolean; issuer: string | null; clientId: string | null; clientSecretRef: string | null }>;
  previousConfigs?: Array<{ provider: string; configId: string; revision: number; state: string }>;
  capabilityDifferences?: {
    cognitoToKeycloak?: { reenrollAspects?: string[]; notTransferable?: string[] };
    keycloakToCognito?: { reenrollAspects?: string[]; notTransferable?: string[] };
  };
  mfaPolicy?: { method?: string; stepUpAcr?: string; requiredRoleCount?: number; note?: string };
  migrationReadiness?: { realUserMigration?: string; allowRealUsers?: boolean; cutoverOff?: boolean; notes?: string[] };
  pendingApprovals?: number;
  recovery?: { status?: string; previousMode?: string | null; breakGlass?: boolean };
  governance?: {
    makerChecker?: boolean;
    booleanToggleActivation?: boolean;
    cognitoForcedCutover?: boolean;
    productSupersAutoGrant?: boolean;
  };
};

const TABS = [
  { to: "/control-center/identity-providers", end: true, key: "overview" },
  { to: "/control-center/identity-providers/configuration", key: "configuration" },
  { to: "/control-center/identity-providers/migration", key: "migration" },
  { to: "/control-center/identity-providers/security", key: "security" },
] as const;

/** IDP-05 + FINAL-GAP-09 Identity Provider / Migration Management Center. */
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

  const mgmtQ = useQuery({
    queryKey: ["idp-provider-management"],
    queryFn: () => rawApi<ProviderManagement>("GET", "/admin/internal/control-center/identity-providers/provider-management"),
    retry: false,
    enabled: panel === "overview",
  });

  const configsQ = useQuery({
    queryKey: ["idp-provider-configs"],
    queryFn: () => rawApi<ConfigsResponse>("GET", "/admin/internal/control-center/identity-providers/configs"),
    retry: false,
    enabled: panel === "configuration",
  });

  const healthQ = useQuery({
    queryKey: ["idp-provider-health"],
    queryFn: () => rawApi<HealthResponse>("GET", "/admin/internal/control-center/identity-providers/health"),
    retry: false,
    enabled: panel === "security",
  });

  const recoveryQ = useQuery({
    queryKey: ["idp-provider-recovery"],
    queryFn: () => rawApi<RecoveryResponse>("GET", "/admin/internal/control-center/identity-providers/recovery"),
    retry: false,
    enabled: panel === "security",
  });

  const loading =
    (panel === "overview" && (hubQ.isLoading || mgmtQ.isLoading)) ||
    (panel === "configuration" && configsQ.isLoading) ||
    (panel === "security" && (healthQ.isLoading || recoveryQ.isLoading));

  const error = hubQ.error ?? mgmtQ.error ?? configsQ.error ?? healthQ.error ?? recoveryQ.error;

  return (
    <div data-testid="identity-providers" className="space-y-6">
      <PageHeader title={t("identityProviders.title")} hint={t("identityProviders.hint")} />
      <nav className="flex flex-wrap gap-2 border-b pb-2" aria-label={t("identityProviders.tabsLabel")}>
        {TABS.map((tab) => {
          const active = "end" in tab && tab.end ? isOverview : pathname.startsWith(tab.to);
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

      {panel === "migration" ? <MigrationCenterPanel /> : null}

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
          <p className="mt-3 text-xs text-muted-foreground" data-testid="idp-no-toggle">
            {t("identityProviders.migration.noImmediateSwitch")}
          </p>
          <div className="mt-4 border-t pt-4" data-testid="idp-recovery-live">
            <h3 className="mb-1 text-sm font-semibold">{t("identityProviders.recoveryTitle")}</h3>
            <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.recoveryHint")}</p>
            {recoveryQ.data ? (
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-muted-foreground">{t("identityProviders.recoveryPrincipals")}</dt><dd className="font-mono">{String(recoveryQ.data.principalCount ?? "—")}</dd></div>
                <div><dt className="text-muted-foreground">{t("identityProviders.recoveryCutover")}</dt><dd className="font-mono">{recoveryQ.data.keycloakCutover ?? "—"}</dd></div>
                <div><dt className="text-muted-foreground">{t("identityProviders.recoveryOob")}</dt><dd className="font-mono">{recoveryQ.data.outOfBandBoundary?.kind ?? "—"}</dd></div>
                <div><dt className="text-muted-foreground">{t("identityProviders.recoveryDrill")}</dt><dd className="font-mono">{recoveryQ.data.lastSuccessfulDrillAt ?? "—"}</dd></div>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">{t("identityProviders.recoveryUnavailable")}</p>
            )}
          </div>
        </section>
      ) : null}

      {panel !== "migration" && loading ? <LoadingState label={t("identityProviders.loading")} /> : null}
      {panel !== "migration" && error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            if (panel === "overview") {
              void hubQ.refetch();
              void mgmtQ.refetch();
            }
            if (panel === "configuration") void configsQ.refetch();
            if (panel === "security") {
              void healthQ.refetch();
              void recoveryQ.refetch();
            }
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
              {mgmtQ.data ? (
                <>
                  <div><dt className="text-muted-foreground">{t("identityProviders.migration.env")}</dt><dd className="font-mono">{mgmtQ.data.environment ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">{t("identityProviders.migration.market")}</dt><dd className="font-mono">{mgmtQ.data.market ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">{t("identityProviders.migration.population")}</dt><dd className="font-mono">{mgmtQ.data.population ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">{t("identityProviders.pendingApprovals")}</dt><dd data-testid="idp-pending-approvals">{mgmtQ.data.pendingApprovals ?? 0}</dd></div>
                  <div><dt className="text-muted-foreground">{t("identityProviders.recoveryStatus")}</dt><dd className="font-mono" data-testid="idp-recovery-status">{mgmtQ.data.recovery?.status ?? "—"}</dd></div>
                </>
              ) : null}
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

          {mgmtQ.data?.activeProviders?.length ? (
            <section className="rounded-xl border p-4" aria-labelledby="idp-active" data-testid="idp-active-providers">
              <h2 id="idp-active" className="mb-2 text-sm font-semibold">{t("identityProviders.activeProvidersTitle")}</h2>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[40rem] text-sm">
                  <thead className="bg-muted/50 text-start">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t("identityProviders.colKind")}</th>
                      <th className="px-3 py-2 font-medium">{t("identityProviders.colRevision")}</th>
                      <th className="px-3 py-2 font-medium">{t("identityProviders.colIssuer")}</th>
                      <th className="px-3 py-2 font-medium">{t("identityProviders.colClientId")}</th>
                      <th className="px-3 py-2 font-medium">{t("identityProviders.colSecretRef")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mgmtQ.data.activeProviders.map((p) => (
                      <tr key={p.configId} className="border-t">
                        <td className="px-3 py-2 font-mono">{p.provider}</td>
                        <td className="px-3 py-2">{p.revision}</td>
                        <td className="px-3 py-2 font-mono text-xs">{p.issuer ?? "—"}</td>
                        <td className="px-3 py-2 font-mono text-xs">{p.clientId ?? "—"}</td>
                        <td className="px-3 py-2 font-mono text-xs">{p.clientSecretRef ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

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

          {mgmtQ.data?.capabilityDifferences ? (
            <section className="rounded-xl border p-4" aria-labelledby="idp-caps" data-testid="idp-capability-differences">
              <h2 id="idp-caps" className="mb-2 text-sm font-semibold">{t("identityProviders.capabilityDiffTitle")}</h2>
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <h3 className="font-medium">cognito → keycloak</h3>
                  <p className="text-xs text-muted-foreground">{t("identityProviders.reenrollAspects")}: {(mgmtQ.data.capabilityDifferences.cognitoToKeycloak?.reenrollAspects ?? []).join(", ") || "—"}</p>
                  <p className="text-xs text-muted-foreground">{t("identityProviders.notTransferable")}: {(mgmtQ.data.capabilityDifferences.cognitoToKeycloak?.notTransferable ?? []).join(", ") || "—"}</p>
                </div>
                <div>
                  <h3 className="font-medium">keycloak → cognito</h3>
                  <p className="text-xs text-muted-foreground">{t("identityProviders.reenrollAspects")}: {(mgmtQ.data.capabilityDifferences.keycloakToCognito?.reenrollAspects ?? []).join(", ") || "—"}</p>
                  <p className="text-xs text-muted-foreground">{t("identityProviders.notTransferable")}: {(mgmtQ.data.capabilityDifferences.keycloakToCognito?.notTransferable ?? []).join(", ") || "—"}</p>
                </div>
              </div>
            </section>
          ) : null}

          {mgmtQ.data?.mfaPolicy ? (
            <section className="rounded-xl border p-4" aria-labelledby="idp-mfa" data-testid="idp-mfa-policy">
              <h2 id="idp-mfa" className="mb-2 text-sm font-semibold">{t("identityProviders.mfaPolicyTitle")}</h2>
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-muted-foreground">{t("identityProviders.mfaMethod")}</dt><dd className="font-mono">{mgmtQ.data.mfaPolicy.method ?? "—"}</dd></div>
                <div><dt className="text-muted-foreground">{t("identityProviders.mfaRoles")}</dt><dd>{mgmtQ.data.mfaPolicy.requiredRoleCount ?? 0}</dd></div>
              </dl>
              <p className="mt-2 text-xs text-muted-foreground">{mgmtQ.data.mfaPolicy.note}</p>
            </section>
          ) : null}

          {mgmtQ.data?.previousConfigs?.length ? (
            <section className="rounded-xl border p-4" aria-labelledby="idp-prev" data-testid="idp-previous-configs">
              <h2 id="idp-prev" className="mb-2 text-sm font-semibold">{t("identityProviders.previousConfigTitle")}</h2>
              <ul className="divide-y rounded-lg border text-sm">
                {mgmtQ.data.previousConfigs.map((c) => (
                  <li key={c.configId} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:justify-between">
                    <span className="font-mono text-xs">{c.provider} · rev {c.revision}</span>
                    <span>{c.state}</span>
                    <span className="font-mono text-xs text-muted-foreground">{c.configId}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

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
