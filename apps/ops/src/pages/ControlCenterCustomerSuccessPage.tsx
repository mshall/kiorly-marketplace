import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { rawApi, rawText } from "@/api/client";
import { ApiError } from "@/api/errors";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Figures, num } from "@/components/dash/Dash";
import { cn } from "@/lib/utils";
import {
  CS_API,
  CS_ESCALATION_REASONS,
  CS_PRIORITIES,
  CS_REPORT_KINDS,
  CS_TASK_CATEGORIES,
  CS_TASK_KINDS,
  atRiskOrgs,
  csTitleLooksSensitive,
  displayOrgName,
  healthTone,
  overviewQueryPath,
  tasksQueryPath,
  type CsOverview,
  type CsReportKind,
  type CsTask,
} from "@/lib/customerSuccess";

type Tab = "portfolio" | "health" | "renewals" | "tasks" | "reports";

/**
 * OPS-01 Customer Success Center — authenticated Business-workspace UI over
 * `…/control-center/customer-success/*`. Flag stays OFF by default (API 403 FEATURE_DISABLED).
 */
export default function ControlCenterCustomerSuccessPage() {
  const { t, i18n } = useTranslation();
  const langAr = i18n.language.startsWith("ar");
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("portfolio");
  const [health, setHealth] = useState("");
  const [owner, setOwner] = useState("");
  const [product, setProduct] = useState("");
  const [q, setQ] = useState("");
  const [taskStatus, setTaskStatus] = useState("open");
  const [taskKind, setTaskKind] = useState("");
  const [taskAssignee, setTaskAssignee] = useState("");
  const [reportKind, setReportKind] = useState<CsReportKind>("portfolio");
  const [newTask, setNewTask] = useState({
    orgRef: "",
    kind: "TASK",
    category: "OTHER",
    title: "",
    priority: "NORMAL",
    escalationReason: "",
  });

  const overviewPath = useMemo(
    () => overviewQueryPath({ health: health || undefined, owner: owner || undefined, product: product || undefined, q: q || undefined }),
    [health, owner, product, q],
  );

  const overview = useQuery({
    queryKey: ["cc-cs-overview", overviewPath],
    queryFn: () => rawApi<CsOverview>("GET", overviewPath),
    retry: false,
    staleTime: 20_000,
  });

  const tasksPath = useMemo(
    () => tasksQueryPath({ status: taskStatus || undefined, kind: taskKind || undefined, assignee: taskAssignee || undefined }),
    [taskStatus, taskKind, taskAssignee],
  );
  const tasks = useQuery({
    queryKey: ["cc-cs-tasks", tasksPath],
    queryFn: () => rawApi<CsTask[]>("GET", tasksPath),
    retry: false,
    enabled: tab === "tasks" || tab === "portfolio",
  });

  const report = useQuery({
    queryKey: ["cc-cs-report", reportKind],
    queryFn: () => rawApi<Record<string, unknown>>("GET", `${CS_API}/reports/${reportKind}`),
    retry: false,
    enabled: tab === "reports" && !!overview.data?.capabilities.reports,
  });

  const createTask = useMutation({
    mutationFn: () =>
      rawApi("POST", `${CS_API}/tasks`, {
        orgRef: newTask.orgRef.trim(),
        kind: newTask.kind,
        category: newTask.category,
        title: newTask.title.trim(),
        priority: newTask.priority,
        ...(newTask.kind === "ESCALATION" ? { escalationReason: newTask.escalationReason } : {}),
      }),
    onSuccess: () => {
      setNewTask((s) => ({ ...s, title: "", orgRef: "" }));
      toast.success(t("controlCenter.cs.taskCreated"));
      void qc.invalidateQueries({ queryKey: ["cc-cs-tasks"] });
      void qc.invalidateQueries({ queryKey: ["cc-cs-overview"] });
    },
    onError: (e: unknown) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.cs.actionFailed")),
  });

  const patchTask = useMutation({
    mutationFn: (p: { id: string; revision: number; status?: string; escalate?: boolean; escalationReason?: string }) =>
      rawApi("PATCH", `${CS_API}/tasks/${p.id}`, {
        revision: p.revision,
        ...(p.status ? { status: p.status } : {}),
        ...(p.escalate ? { escalate: true, escalationReason: p.escalationReason } : {}),
      }),
    onSuccess: () => {
      toast.success(t("controlCenter.cs.taskUpdated"));
      void qc.invalidateQueries({ queryKey: ["cc-cs-tasks"] });
      void qc.invalidateQueries({ queryKey: ["cc-cs-overview"] });
    },
    onError: (e: unknown) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.cs.actionFailed")),
  });

  const disabled = overview.error instanceof ApiError && overview.error.isFeatureDisabled;
  const forbidden = overview.error instanceof ApiError && overview.error.status === 403 && !overview.error.isFeatureDisabled;
  const caps = overview.data?.capabilities;
  const titleBlocked = csTitleLooksSensitive(newTask.title);
  const riskRows = useMemo(() => atRiskOrgs(overview.data?.organisations ?? []), [overview.data?.organisations]);

  const exportCsv = async () => {
    try {
      const text = await rawText(`${CS_API}/reports/${reportKind}/export.csv`);
      const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `kiorly-customer-success-${reportKind}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
      toast.success(t("controlCenter.cs.exportOk"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("controlCenter.cs.actionFailed"));
    }
  };

  const onCreateTask = (e: FormEvent) => {
    e.preventDefault();
    if (titleBlocked || newTask.title.trim().length < 3 || !newTask.orgRef.trim()) return;
    if (newTask.kind === "ESCALATION" && !newTask.escalationReason) return;
    createTask.mutate();
  };

  if (overview.isLoading) return <LoadingState label={t("controlCenter.cs.loading")} />;
  if (disabled) {
    return (
      <div className="space-y-4" data-testid="cc-cs-page" data-cs-enabled="false">
        <PageHeader title={t("controlCenter.cs.title")} hint={t("controlCenter.cs.hint")} />
        <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground" data-testid="cc-cs-disabled" role="status">
          {t("controlCenter.cs.disabled", { key: overview.error instanceof ApiError ? overview.error.featureKey ?? "CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED" : "CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED" })}
        </p>
      </div>
    );
  }
  if (forbidden) {
    return (
      <div data-testid="cc-cs-page">
        <PageHeader title={t("controlCenter.cs.title")} hint={t("controlCenter.cs.hint")} />
        <p className="text-sm text-muted-foreground" data-testid="cc-cs-forbidden">{t("controlCenter.cs.forbidden")}</p>
      </div>
    );
  }
  if (overview.error) return <ErrorState error={overview.error as Error} onRetry={() => void overview.refetch()} />;

  const summary = overview.data!.summary;
  const orgs = overview.data!.organisations;
  const catalogue = overview.data!.catalogue;

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "portfolio", label: t("controlCenter.cs.tabs.portfolio") },
    { id: "health", label: t("controlCenter.cs.tabs.health") },
    { id: "renewals", label: t("controlCenter.cs.tabs.renewals") },
    { id: "tasks", label: t("controlCenter.cs.tabs.tasks") },
    { id: "reports", label: t("controlCenter.cs.tabs.reports") },
  ];

  return (
    <div className="space-y-4" data-testid="cc-cs-page" data-cs-enabled="true">
      <PageHeader title={t("controlCenter.cs.title")} hint={t("controlCenter.cs.hint")} />
      <p className="text-xs text-muted-foreground" data-testid="cc-cs-health-rule">
        {t("controlCenter.cs.healthRule")}: {overview.data!.healthRule}
      </p>

      <div className="rounded-xl border p-4" data-testid="cc-cs-summary">
        <Figures
          items={[
            { label: t("controlCenter.cs.summary.total"), value: num(summary.total), testid: "cc-cs-total" },
            { label: t("controlCenter.cs.health.RED"), value: num(summary.byHealth.RED), tone: "danger", testid: "cc-cs-red" },
            { label: t("controlCenter.cs.health.AMBER"), value: num(summary.byHealth.AMBER), tone: "warn", testid: "cc-cs-amber" },
            { label: t("controlCenter.cs.health.GREEN"), value: num(summary.byHealth.GREEN), tone: "ok", testid: "cc-cs-green" },
            { label: t("controlCenter.cs.summary.renewalsDue"), value: num(summary.renewalsDue), tone: summary.renewalsDue ? "danger" : "ok" },
            { label: t("controlCenter.cs.summary.trialsEnding"), value: num(summary.trialsEnding), tone: summary.trialsEnding ? "warn" : undefined },
            { label: t("controlCenter.cs.summary.escalations"), value: num(summary.openEscalations), tone: summary.openEscalations ? "danger" : "ok" },
            { label: t("controlCenter.cs.summary.overdue"), value: num(summary.overdueTasks), tone: summary.overdueTasks ? "danger" : undefined },
            { label: t("controlCenter.cs.summary.unassigned"), value: num(summary.unassigned) },
            { label: t("controlCenter.cs.summary.mine"), value: num(summary.mine) },
          ]}
        />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("controlCenter.cs.tabsLabel")} data-testid="cc-cs-tabs">
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={tab === x.id}
            className={cn("min-h-11 rounded-lg border px-3 text-sm", tab === x.id && "bg-accent font-semibold")}
            onClick={() => setTab(x.id)}
            data-testid={`cc-cs-tab-${x.id}`}
          >
            {x.label}
          </button>
        ))}
      </div>

      {tab === "portfolio" || tab === "renewals" ? (
        <div className="space-y-3" data-testid="cc-cs-portfolio">
          {tab === "portfolio" ? (
            <div className="flex flex-wrap gap-2" data-testid="cc-cs-filters">
              <select aria-label={t("controlCenter.cs.filters.health")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={health} onChange={(e) => setHealth(e.target.value)} data-testid="cc-cs-filter-health">
                <option value="">{t("controlCenter.cs.filters.health")}</option>
                {(["RED", "AMBER", "GREEN", "UNKNOWN"] as const).map((h) => (
                  <option key={h} value={h}>{t(`controlCenter.cs.health.${h}`)}</option>
                ))}
              </select>
              <select aria-label={t("controlCenter.cs.filters.owner")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={owner} onChange={(e) => setOwner(e.target.value)} data-testid="cc-cs-filter-owner">
                <option value="">{t("controlCenter.cs.filters.owner")}</option>
                <option value="me">{t("controlCenter.cs.filters.mine")}</option>
                <option value="unassigned">{t("controlCenter.cs.filters.unassigned")}</option>
              </select>
              <input aria-label={t("controlCenter.cs.filters.product")}
                className="min-h-11 min-w-[12rem] flex-1 rounded-lg border bg-background px-3 text-sm"
                value={product}
                onChange={(e) => setProduct(e.target.value)}
                placeholder={t("controlCenter.cs.filters.product")}
                data-testid="cc-cs-filter-product"
              />
              <input aria-label={t("controlCenter.cs.filters.search")}
                className="min-h-11 min-w-[12rem] flex-1 rounded-lg border bg-background px-3 text-sm"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("controlCenter.cs.filters.search")}
                data-testid="cc-cs-filter-q"
              />
            </div>
          ) : null}

          <ul className="divide-y rounded-xl border" data-testid={tab === "renewals" ? "cc-cs-renewals-list" : "cc-cs-org-list"}>
            {(tab === "renewals" ? riskRows : orgs).map((row) => (
              <li key={row.orgRef} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`cc-cs-org-${row.orgRef}`}>
                <Link className="font-medium underline-offset-2 hover:underline" to={`/control-center/customer-success/orgs/${encodeURIComponent(row.orgRef)}`}>
                  {displayOrgName(row, langAr)}
                </Link>
                <span className={cn("rounded px-1.5 py-0.5 text-xs font-semibold", healthTone(row.health) === "danger" && "bg-destructive/15 text-destructive", healthTone(row.health) === "warn" && "bg-amber-500/15 text-amber-700 dark:text-amber-300", healthTone(row.health) === "ok" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300")} data-testid={`cc-cs-org-health-${row.orgRef}`}>
                  {t(`controlCenter.cs.health.${row.health}`)}
                </span>
                <span className="text-muted-foreground">{row.market}{row.product ? ` · ${row.product}` : ""}</span>
                <span className="text-xs text-muted-foreground">
                  {t("controlCenter.cs.milestonesShort", { reached: row.milestonesReached, total: row.milestonesTotal })}
                  {row.onboardingPct != null ? ` · ${row.onboardingPct}%` : ""}
                </span>
                {row.daysToRenewal != null ? (
                  <span className="text-xs text-muted-foreground">{t("controlCenter.cs.daysToRenewal", { n: row.daysToRenewal })}</span>
                ) : null}
                {row.daysToTrialEnd != null ? (
                  <span className="text-xs text-muted-foreground">{t("controlCenter.cs.daysToTrial", { n: row.daysToTrialEnd })}</span>
                ) : null}
                {row.openEscalations > 0 ? <span className="text-xs text-destructive">{t("controlCenter.cs.escCount", { n: row.openEscalations })}</span> : null}
                {row.overdue > 0 ? <span className="text-xs text-destructive">{t("controlCenter.cs.overdueCount", { n: row.overdue })}</span> : null}
                <span className="ms-auto font-mono text-xs text-muted-foreground">{row.orgRef}</span>
              </li>
            ))}
          </ul>
          {(tab === "renewals" ? riskRows : orgs).length === 0 ? <EmptyState title={t("controlCenter.cs.emptyOrgs")} /> : null}
          {overview.data!.truncated ? <p className="text-xs text-muted-foreground">{t("controlCenter.cs.truncated")}</p> : null}
        </div>
      ) : null}

      {tab === "health" ? (
        <div className="space-y-3" data-testid="cc-cs-health-dash">
          <p className="text-sm text-muted-foreground">{t("controlCenter.cs.healthDashHint")}</p>
          <ul className="divide-y rounded-xl border">
            {catalogue.map((c) => (
              <li key={c.key} className="space-y-1 px-3 py-3 text-sm" data-testid={`cc-cs-indicator-${c.key}`}>
                <p className="font-medium">{t(`controlCenter.cs.indicators.${c.key}`, { defaultValue: c.key })}</p>
                <p className="text-xs text-muted-foreground"><span className="font-medium">{t("controlCenter.cs.source")}:</span> {c.source}</p>
                <p className="text-xs text-muted-foreground"><span className="font-medium">{t("controlCenter.cs.formula")}:</span> {c.formula}</p>
                <p className="text-xs text-muted-foreground"><span className="font-medium">{t("controlCenter.cs.thresholds")}:</span> {c.thresholds}</p>
                <p className="text-xs">
                  {t("controlCenter.cs.redInPortfolio")}: {num(orgs.filter((o) => o.indicators[c.key] === "RED").length)}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tab === "tasks" ? (
        <div className="space-y-4" data-testid="cc-cs-tasks">
          <div className="flex flex-wrap gap-2">
            <select aria-label={t("controlCenter.cs.tasksTitle")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={taskStatus} onChange={(e) => setTaskStatus(e.target.value)} data-testid="cc-cs-task-status">
              <option value="open">{t("controlCenter.cs.taskFilters.open")}</option>
              <option value="all">{t("controlCenter.cs.taskFilters.all")}</option>
            </select>
            <select aria-label={t("controlCenter.cs.taskFilters.kind")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={taskKind} onChange={(e) => setTaskKind(e.target.value)} data-testid="cc-cs-task-kind">
              <option value="">{t("controlCenter.cs.taskFilters.kind")}</option>
              {CS_TASK_KINDS.map((k) => <option key={k} value={k}>{t(`controlCenter.cs.kinds.${k}`)}</option>)}
            </select>
            <select aria-label={t("controlCenter.cs.taskFilters.assignee")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={taskAssignee} onChange={(e) => setTaskAssignee(e.target.value)} data-testid="cc-cs-task-assignee">
              <option value="">{t("controlCenter.cs.taskFilters.assignee")}</option>
              <option value="me">{t("controlCenter.cs.filters.mine")}</option>
              <option value="unassigned">{t("controlCenter.cs.filters.unassigned")}</option>
            </select>
          </div>

          {caps?.writeTasks ? (
            <form className="flex flex-wrap gap-2 rounded-xl border p-3" onSubmit={onCreateTask} data-testid="cc-cs-task-create">
              <input aria-label={t("controlCenter.cs.orgRef")} className="min-h-11 w-40 rounded-lg border bg-background px-3 text-sm" value={newTask.orgRef} onChange={(e) => setNewTask((s) => ({ ...s, orgRef: e.target.value }))} placeholder={t("controlCenter.cs.orgRef")} data-testid="cc-cs-task-org" />
              <select aria-label={t("controlCenter.cs.taskFilters.kind")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={newTask.kind} onChange={(e) => setNewTask((s) => ({ ...s, kind: e.target.value }))} data-testid="cc-cs-task-new-kind">
                {CS_TASK_KINDS.map((k) => <option key={k} value={k}>{t(`controlCenter.cs.kinds.${k}`)}</option>)}
              </select>
              <select aria-label={t("controlCenter.cs.fieldCategory")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={newTask.category} onChange={(e) => setNewTask((s) => ({ ...s, category: e.target.value }))}>
                {CS_TASK_CATEGORIES.map((c) => <option key={c} value={c}>{t(`controlCenter.cs.categories.${c}`)}</option>)}
              </select>
              <select aria-label={t("controlCenter.cs.fieldPriority")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={newTask.priority} onChange={(e) => setNewTask((s) => ({ ...s, priority: e.target.value }))}>
                {CS_PRIORITIES.map((p) => <option key={p} value={p}>{t(`controlCenter.cs.priorities.${p}`)}</option>)}
              </select>
              {newTask.kind === "ESCALATION" ? (
                <select aria-label={t("controlCenter.cs.escalationReason")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={newTask.escalationReason} onChange={(e) => setNewTask((s) => ({ ...s, escalationReason: e.target.value }))} data-testid="cc-cs-task-reason" required>
                  <option value="">{t("controlCenter.cs.escalationReason")}</option>
                  {CS_ESCALATION_REASONS.map((r) => <option key={r} value={r}>{t(`controlCenter.cs.reasons.${r}`)}</option>)}
                </select>
              ) : null}
              <input aria-label={t("controlCenter.cs.taskTitle")} className="min-h-11 min-w-[14rem] flex-1 rounded-lg border bg-background px-3 text-sm" value={newTask.title} onChange={(e) => setNewTask((s) => ({ ...s, title: e.target.value }))} placeholder={t("controlCenter.cs.taskTitle")} data-testid="cc-cs-task-title" />
              <Button type="submit" disabled={createTask.isPending || titleBlocked || newTask.title.trim().length < 3 || !newTask.orgRef.trim()} data-testid="cc-cs-task-submit">
                {t("controlCenter.cs.createTask")}
              </Button>
              {titleBlocked ? <p className="w-full text-xs text-destructive" data-testid="cc-cs-task-blocked">{t("controlCenter.cs.freeTextBlocked")}</p> : null}
            </form>
          ) : null}

          {tasks.isLoading ? <LoadingState label={t("controlCenter.cs.loadingTasks")} /> : null}
          {tasks.error ? <ErrorState error={tasks.error as Error} onRetry={() => void tasks.refetch()} /> : null}
          <ul className="divide-y rounded-xl border" data-testid="cc-cs-task-list">
            {(tasks.data ?? []).map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`cc-cs-task-${row.id}`}>
                <span className="font-medium">{row.title}</span>
                <span className="text-muted-foreground">{t(`controlCenter.cs.kinds.${row.kind}`)} · {row.status} · {row.priority}</span>
                {row.overdue ? <span className="text-xs text-destructive">{t("controlCenter.cs.overdue")}</span> : null}
                <Link className="text-xs underline-offset-2 hover:underline" to={`/control-center/customer-success/orgs/${encodeURIComponent(row.orgRef)}`}>{row.orgRef}</Link>
                {caps?.writeTasks && (row.status === "OPEN" || row.status === "IN_PROGRESS") ? (
                  <span className="ms-auto flex flex-wrap gap-1">
                    <Button disabled={patchTask.isPending} size="sm" variant="outline" onClick={() => patchTask.mutate({ id: row.id, revision: row.revision, status: "DONE" })}>{t("controlCenter.cs.markDone")}</Button>
                    {row.kind === "TASK" ? (
                      <Button disabled={patchTask.isPending} size="sm" variant="outline" onClick={() => patchTask.mutate({ id: row.id, revision: row.revision, escalate: true, escalationReason: "CUSTOMER_AT_RISK" })}>{t("controlCenter.cs.escalate")}</Button>
                    ) : null}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {(tasks.data ?? []).length === 0 && !tasks.isLoading ? <EmptyState title={t("controlCenter.cs.emptyTasks")} /> : null}
        </div>
      ) : null}

      {tab === "reports" ? (
        <div className="space-y-3" data-testid="cc-cs-reports">
          {!caps?.reports ? (
            <p className="text-sm text-muted-foreground">{t("controlCenter.cs.reportsForbidden")}</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <select aria-label={t("controlCenter.cs.tabs.reports")} className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={reportKind} onChange={(e) => setReportKind(e.target.value as CsReportKind)} data-testid="cc-cs-report-kind">
                  {CS_REPORT_KINDS.map((k) => <option key={k} value={k}>{t(`controlCenter.cs.reportKinds.${k}`)}</option>)}
                </select>
                {caps.exportCsv ? (
                  <Button type="button" variant="outline" onClick={() => void exportCsv()} data-testid="cc-cs-export-csv">{t("controlCenter.cs.exportCsv")}</Button>
                ) : null}
              </div>
              {report.isLoading ? <LoadingState label={t("controlCenter.cs.loadingReport")} /> : null}
              {report.error ? <ErrorState error={report.error as Error} onRetry={() => void report.refetch()} /> : null}
              {report.data ? (
                <pre className="max-h-[28rem] overflow-auto rounded-xl border bg-muted/30 p-3 text-xs" data-testid="cc-cs-report-json">
                  {JSON.stringify(report.data.summary ?? report.data, null, 2)}
                </pre>
              ) : null}
              {Array.isArray((report.data as { rows?: unknown[] } | undefined)?.rows) ? (
                <p className="text-xs text-muted-foreground">{t("controlCenter.cs.reportRows", { n: ((report.data as { rows: unknown[] }).rows).length })}</p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
