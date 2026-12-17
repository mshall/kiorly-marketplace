import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { ErrorState, LoadingState } from "@/components/states";

type Approval = { id: string; kind: string; subjectRef: string; status: string };
type Job = {
  id: string;
  status: string;
  direction?: string;
  sourceProvider?: string;
  targetProvider?: string;
  progress?: { percent?: number; total?: number; processed?: number; failed?: number };
  checkpoint?: { cursor?: number; failedCount?: number; completedCount?: number };
  cohortId?: string | null;
  approvalId?: string | null;
};
type Readiness = {
  risks?: Array<{ code: string; severity: string; detail: string }>;
  readiness?: { realUserMigration?: string; allowRealUsers?: boolean; passwordMigration?: boolean };
  rollbackFeasibility?: { feasible?: boolean; liveCutoverClaimed?: boolean; note?: string };
};
type Preview = {
  estimatedAccounts?: number;
  conflicts?: unknown[];
  blocked?: unknown[];
  eligible?: unknown[];
  credentialLimitations?: Record<string, unknown>;
  claimsTransparentPasswordMigration?: boolean;
  rollbackFeasibility?: { feasible?: boolean };
};

const STEPS = ["scope", "validate", "preview", "approval", "execute"] as const;

/** FINAL-GAP-09 Migration Center — wizard + job operations (Passport SoR). */
export function MigrationCenterPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [step, setStep] = useState<(typeof STEPS)[number]>("scope");
  const [sourceProvider, setSourceProvider] = useState<"cognito" | "keycloak">("cognito");
  const [targetProvider, setTargetProvider] = useState<"cognito" | "keycloak">("keycloak");
  const [environment, setEnvironment] = useState("local");
  const [market, setMarket] = useState("EG");
  const [population, setPopulation] = useState("all");
  const [cohortSize, setCohortSize] = useState(3);
  const [cohortId, setCohortId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [approvalId, setApprovalId] = useState("");
  const [riskAck, setRiskAck] = useState(false);
  const [selectedJob, setSelectedJob] = useState<string | null>(null);
  const [reconcileSub, setReconcileSub] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const unsafeDirection = sourceProvider === targetProvider;

  const readinessQ = useQuery({
    queryKey: ["idp-migration-readiness"],
    queryFn: () => rawApi<Readiness>("GET", "/admin/internal/control-center/identity-providers/migration/readiness"),
    retry: false,
  });
  const approvalsQ = useQuery({
    queryKey: ["idp-provider-approvals"],
    queryFn: () => rawApi<{ approvals?: Approval[] }>("GET", "/admin/internal/control-center/identity-providers/approvals"),
    retry: false,
  });
  const jobsQ = useQuery({
    queryKey: ["idp-migration-jobs"],
    queryFn: () => rawApi<{ jobs?: Job[] }>("GET", "/admin/internal/control-center/identity-providers/migration/jobs"),
    retry: false,
    refetchInterval: 8_000,
  });
  const historyQ = useQuery({
    queryKey: ["idp-migration-history", selectedJob],
    queryFn: () =>
      rawApi<{ events?: Array<{ type: string; at: string; canonicalSub?: string | null }> }>(
        "GET",
        `/admin/internal/control-center/identity-providers/migration/jobs/${encodeURIComponent(selectedJob!)}/history`,
      ),
    enabled: !!selectedJob,
    retry: false,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["idp-migration-jobs"] });
    void qc.invalidateQueries({ queryKey: ["idp-provider-approvals"] });
  };

  const createCohort = useMutation({
    mutationFn: () =>
      rawApi<{ id: string }>("POST", "/admin/internal/control-center/identity-providers/migration/cohorts/synthetic", {
        label: `cc-wizard-${Date.now()}`,
        sourceProvider,
        count: cohortSize,
      }),
    onSuccess: (r) => {
      setCohortId(r.id);
      setActionError(null);
      setStep("validate");
    },
    onError: (e: Error) => setActionError(e.message),
  });

  const createJob = useMutation({
    mutationFn: () =>
      rawApi<{ jobId: string }>("POST", "/admin/internal/control-center/identity-providers/migration/jobs", {
        cohortId,
        direction: sourceProvider === "cognito" ? "cognito_to_keycloak" : "keycloak_to_cognito",
        batchSize: 25,
      }),
    onSuccess: (r) => {
      setJobId(r.jobId);
      setActionError(null);
      invalidate();
      setStep("preview");
    },
    onError: (e: Error) => setActionError(e.message),
  });

  const runPreview = useMutation({
    mutationFn: () =>
      rawApi<Preview>(
        "POST",
        `/admin/internal/control-center/identity-providers/migration/jobs/${encodeURIComponent(jobId!)}/preview`,
        {},
      ),
    onSuccess: (r) => {
      setPreview(r);
      setActionError(null);
      setStep("approval");
    },
    onError: (e: Error) => setActionError(e.message),
  });

  const execute = useMutation({
    mutationFn: () =>
      rawApi(
        "POST",
        `/admin/internal/control-center/identity-providers/migration/jobs/${encodeURIComponent(jobId!)}/execute`,
        { approvalId },
      ),
    onSuccess: () => {
      setActionError(null);
      setStep("execute");
      invalidate();
    },
    onError: (e: Error) => setActionError(e.message),
  });

  const jobAction = useMutation({
    mutationFn: (args: { id: string; action: "resume" | "retry" | "rollback" | "reconcile"; body?: Record<string, unknown> }) =>
      rawApi(
        "POST",
        `/admin/internal/control-center/identity-providers/migration/jobs/${encodeURIComponent(args.id)}/${args.action}`,
        args.body ?? { approvalId },
      ),
    onSuccess: () => {
      setActionError(null);
      invalidate();
      if (selectedJob) void qc.invalidateQueries({ queryKey: ["idp-migration-history", selectedJob] });
    },
    onError: (e: Error) => setActionError(e.message),
  });

  const exportEvidence = useMutation({
    mutationFn: (id: string) =>
      rawApi<Record<string, unknown>>(
        "GET",
        `/admin/internal/control-center/identity-providers/migration/jobs/${encodeURIComponent(id)}/evidence`,
      ),
    onSuccess: (data) => {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `migration-evidence-${String(data.job && (data.job as { id?: string }).id ? (data.job as { id: string }).id : "export")}.json`;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (e: Error) => setActionError(e.message),
  });

  if (readinessQ.isLoading || jobsQ.isLoading || approvalsQ.isLoading) {
    return <LoadingState label={t("identityProviders.loading")} />;
  }
  if (readinessQ.error || jobsQ.error || approvalsQ.error) {
    return (
      <ErrorState
        error={readinessQ.error ?? jobsQ.error ?? approvalsQ.error}
        onRetry={() => {
          void readinessQ.refetch();
          void jobsQ.refetch();
          void approvalsQ.refetch();
        }}
      />
    );
  }

  const risks = readinessQ.data?.risks ?? [];
  const jobs = jobsQ.data?.jobs ?? [];
  const approvals = approvalsQ.data?.approvals ?? [];

  return (
    <div className="space-y-6" data-testid="idp-migration-center">
      <section className="rounded-xl border p-4" aria-labelledby="idp-mig-risks" data-testid="idp-migration-risks">
        <h2 id="idp-mig-risks" className="mb-2 text-sm font-semibold">{t("identityProviders.migration.risksTitle")}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.migration.risksHint")}</p>
        <ul className="space-y-2 text-sm">
          {risks.map((r) => (
            <li key={r.code} className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2" data-testid={`idp-risk-${r.code}`}>
              <span className="font-mono text-xs">{r.code}</span>
              <span className="mx-2 text-xs uppercase text-muted-foreground">{r.severity}</span>
              <div>{r.detail}</div>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted-foreground" data-testid="idp-no-immediate-switch">
          {t("identityProviders.migration.noImmediateSwitch")}
        </p>
      </section>

      <section className="rounded-xl border p-4" aria-labelledby="idp-mig-wizard" data-testid="idp-migration-wizard">
        <h2 id="idp-mig-wizard" className="mb-2 text-sm font-semibold">{t("identityProviders.migration.wizardTitle")}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.migration.wizardHint")}</p>
        <ol className="mb-4 flex flex-wrap gap-2 text-xs">
          {STEPS.map((s) => (
            <li
              key={s}
              className={`rounded-md px-2 py-1 ${step === s ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground"}`}
              data-testid={`idp-wizard-step-${s}`}
            >
              {t(`identityProviders.migration.steps.${s}`)}
            </li>
          ))}
        </ol>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.source")}</span>
            <select
              className="min-h-11 w-full rounded-lg border bg-background px-3"
              value={sourceProvider}
              onChange={(e) => setSourceProvider(e.target.value as "cognito" | "keycloak")}
              data-testid="idp-wizard-source"
            >
              <option value="cognito">cognito</option>
              <option value="keycloak">keycloak</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.dest")}</span>
            <select
              className="min-h-11 w-full rounded-lg border bg-background px-3"
              value={targetProvider}
              onChange={(e) => setTargetProvider(e.target.value as "cognito" | "keycloak")}
              data-testid="idp-wizard-dest"
            >
              <option value="keycloak">keycloak</option>
              <option value="cognito">cognito</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.env")}</span>
            <input className="min-h-11 w-full rounded-lg border bg-background px-3" value={environment} onChange={(e) => setEnvironment(e.target.value)} data-testid="idp-wizard-env" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.market")}</span>
            <input className="min-h-11 w-full rounded-lg border bg-background px-3" value={market} onChange={(e) => setMarket(e.target.value)} data-testid="idp-wizard-market" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.population")}</span>
            <input className="min-h-11 w-full rounded-lg border bg-background px-3" value={population} onChange={(e) => setPopulation(e.target.value)} data-testid="idp-wizard-population" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.cohortSize")}</span>
            <input
              type="number"
              min={1}
              max={50}
              className="min-h-11 w-full rounded-lg border bg-background px-3"
              value={cohortSize}
              onChange={(e) => setCohortSize(Number(e.target.value) || 1)}
              data-testid="idp-wizard-cohort-size"
            />
          </label>
        </div>

        {unsafeDirection ? (
          <p className="mt-3 text-sm text-destructive" data-testid="idp-wizard-unsafe-direction" role="alert">
            {t("identityProviders.migration.unsafeDirection")}
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            className="min-h-11 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            disabled={unsafeDirection || createCohort.isPending}
            onClick={() => createCohort.mutate()}
            data-testid="idp-wizard-create-cohort"
          >
            {t("identityProviders.migration.createCohort")}
          </button>
          <button
            type="button"
            className="min-h-11 rounded-lg border px-4 text-sm disabled:opacity-50"
            disabled={!cohortId || unsafeDirection || createJob.isPending}
            onClick={() => createJob.mutate()}
            title={!cohortId ? t("identityProviders.migration.needCohort") : undefined}
            data-testid="idp-wizard-create-job"
          >
            {t("identityProviders.migration.createJob")}
          </button>
          <button
            type="button"
            className="min-h-11 rounded-lg border px-4 text-sm disabled:opacity-50"
            disabled={!jobId || runPreview.isPending}
            onClick={() => runPreview.mutate()}
            title={!jobId ? t("identityProviders.migration.needJob") : undefined}
            data-testid="idp-wizard-preview"
          >
            {t("identityProviders.migration.runPreview")}
          </button>
        </div>

        {cohortId ? <p className="mt-2 font-mono text-xs" data-testid="idp-wizard-cohort-id">{cohortId}</p> : null}
        {jobId ? <p className="mt-1 font-mono text-xs" data-testid="idp-wizard-job-id">{jobId}</p> : null}

        {preview ? (
          <div className="mt-4 rounded-lg border p-3 text-sm" data-testid="idp-wizard-preview-result">
            <p>{t("identityProviders.migration.estimatedAccounts", { n: preview.estimatedAccounts ?? 0 })}</p>
            <p>{t("identityProviders.migration.conflicts", { n: Array.isArray(preview.conflicts) ? preview.conflicts.length : 0 })}</p>
            <p>{t("identityProviders.migration.eligible", { n: Array.isArray(preview.eligible) ? preview.eligible.length : 0 })}</p>
            <p>{t("identityProviders.migration.blocked", { n: Array.isArray(preview.blocked) ? preview.blocked.length : 0 })}</p>
            <p className="mt-2 text-muted-foreground">{t("identityProviders.migration.credentialLimits")}</p>
            <ul className="list-inside list-disc text-xs text-muted-foreground">
              <li>{t("identityProviders.migration.noPasswordTransfer")}</li>
              <li>{t("identityProviders.migration.mfaReenroll")}</li>
              <li>{t("identityProviders.migration.rollbackFeasible", { v: String(preview.rollbackFeasibility?.feasible ?? true) })}</li>
            </ul>
          </div>
        ) : null}

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm sm:col-span-2">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.approvalId")}</span>
            <input
              className="min-h-11 w-full rounded-lg border bg-background px-3 font-mono text-xs"
              value={approvalId}
              onChange={(e) => setApprovalId(e.target.value)}
              placeholder="IDPAPR-…"
              data-testid="idp-wizard-approval"
            />
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="mt-1" checked={riskAck} onChange={(e) => setRiskAck(e.target.checked)} data-testid="idp-wizard-risk-ack" />
            <span>{t("identityProviders.migration.riskAck")}</span>
          </label>
        </div>

        <button
          type="button"
          className="mt-3 min-h-11 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
          disabled={!jobId || !approvalId || !riskAck || !preview || execute.isPending}
          onClick={() => execute.mutate()}
          title={!riskAck ? t("identityProviders.migration.needRiskAck") : !approvalId ? t("identityProviders.migration.needApproval") : undefined}
          data-testid="idp-wizard-execute"
        >
          {t("identityProviders.migration.execute")}
        </button>
        <p className="mt-2 text-xs text-muted-foreground">{t("identityProviders.migration.syntheticOnly")}</p>
      </section>

      <section className="rounded-xl border p-4" aria-labelledby="idp-mig-ops" data-testid="idp-migration-ops">
        <h2 id="idp-mig-ops" className="mb-2 text-sm font-semibold">{t("identityProviders.migration.opsTitle")}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.migration.opsHint")}</p>
        {!jobs.length ? (
          <p className="text-sm text-muted-foreground">{t("identityProviders.migration.jobsEmpty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="bg-muted/50 text-start">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.colId")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.colState")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.migration.progress")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.migration.checkpoint")}</th>
                  <th className="px-3 py-2 font-medium">{t("identityProviders.migration.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => {
                  const terminal = j.status === "completed" || j.status === "cancelled";
                  const canResume = j.status === "paused" || j.status === "failed";
                  return (
                    <tr key={j.id} className="border-t align-top" data-testid={`idp-job-${j.id}`}>
                      <td className="px-3 py-2 font-mono text-xs">
                        <button type="button" className="underline-offset-2 hover:underline" onClick={() => setSelectedJob(j.id)}>
                          {j.id}
                        </button>
                        <div className="text-muted-foreground">{j.direction ?? `${j.sourceProvider}→${j.targetProvider}`}</div>
                      </td>
                      <td className="px-3 py-2 font-semibold">{j.status}</td>
                      <td className="px-3 py-2">{j.progress?.percent ?? 0}%</td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        cursor {j.checkpoint?.cursor ?? 0} · failed {j.checkpoint?.failedCount ?? 0}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            className="rounded border px-2 py-1 text-xs disabled:opacity-40"
                            disabled={terminal || !canResume || !approvalId || !riskAck || jobAction.isPending}
                            title={!approvalId || !riskAck ? t("identityProviders.migration.needApprovalAndAck") : canResume ? undefined : t("identityProviders.migration.resumeDisabled")}
                            onClick={() => jobAction.mutate({ id: j.id, action: "resume" })}
                            data-testid={`idp-job-resume-${j.id}`}
                          >
                            {t("identityProviders.migration.resume")}
                          </button>
                          <button
                            type="button"
                            className="rounded border px-2 py-1 text-xs disabled:opacity-40"
                            disabled={terminal || !approvalId || !riskAck || jobAction.isPending}
                            title={!approvalId || !riskAck ? t("identityProviders.migration.needApprovalAndAck") : undefined}
                            onClick={() => jobAction.mutate({ id: j.id, action: "retry" })}
                            data-testid={`idp-job-retry-${j.id}`}
                          >
                            {t("identityProviders.migration.retry")}
                          </button>
                          <button
                            type="button"
                            className="rounded border px-2 py-1 text-xs disabled:opacity-40"
                            disabled={terminal || !approvalId || !riskAck || jobAction.isPending}
                            title={!approvalId || !riskAck ? t("identityProviders.migration.needApprovalAndAck") : undefined}
                            onClick={() => jobAction.mutate({ id: j.id, action: "rollback" })}
                            data-testid={`idp-job-rollback-${j.id}`}
                          >
                            {t("identityProviders.migration.rollback")}
                          </button>
                          <button disabled={exportEvidence.isPending}
                            type="button"
                            className="rounded border px-2 py-1 text-xs"
                            onClick={() => exportEvidence.mutate(j.id)}
                            data-testid={`idp-job-evidence-${j.id}`}
                          >
                            {t("identityProviders.migration.exportEvidence")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">{t("identityProviders.migration.reconcileSub")}</span>
            <input className="min-h-11 rounded-lg border bg-background px-3 font-mono text-xs" value={reconcileSub} onChange={(e) => setReconcileSub(e.target.value)} data-testid="idp-reconcile-sub" />
          </label>
          <button
            type="button"
            className="min-h-11 rounded-lg border px-4 text-sm disabled:opacity-50"
            disabled={!selectedJob || !reconcileSub || jobAction.isPending}
            onClick={() => jobAction.mutate({ id: selectedJob!, action: "reconcile", body: { canonicalSub: reconcileSub } })}
            data-testid="idp-reconcile-submit"
          >
            {t("identityProviders.migration.reconcile")}
          </button>
        </div>

        {selectedJob && historyQ.data?.events ? (
          <div className="mt-4" data-testid="idp-job-history">
            <h3 className="mb-2 text-sm font-semibold">{t("identityProviders.migration.historyTitle")}</h3>
            <ul className="max-h-48 divide-y overflow-y-auto rounded-lg border text-xs">
              {historyQ.data.events.map((e, i) => (
                <li key={`${e.at}-${i}`} className="px-3 py-2">
                  <span className="font-mono">{e.type}</span>
                  <span className="mx-2 text-muted-foreground">{e.at}</span>
                  {e.canonicalSub ? <span className="font-mono text-muted-foreground">{e.canonicalSub}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border p-4" aria-labelledby="idp-mig-approvals" data-testid="idp-migration-live">
        <h2 id="idp-mig-approvals" className="mb-2 text-sm font-semibold">{t("identityProviders.migrationTitle")}</h2>
        <p className="mb-3 text-sm text-muted-foreground">{t("identityProviders.migrationHint")}</p>
        {!approvals.length ? (
          <p className="text-sm text-muted-foreground">{t("identityProviders.migrationEmpty")}</p>
        ) : (
          <ul className="divide-y rounded-lg border text-sm">
            {approvals.map((a) => (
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

      {actionError ? (
        <p className="text-sm text-destructive" role="alert" data-testid="idp-migration-action-error">
          {actionError}
        </p>
      ) : null}
    </div>
  );
}
