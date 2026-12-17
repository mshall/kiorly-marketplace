import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { rawApi, rawText } from "@/api/client";
import { ApiError } from "@/api/errors";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Figures } from "@/components/dash/Dash";

const API = "/admin/internal/control-center/customer-success/renewals";

type Authority = "BILLING_AUTHORITATIVE" | "CS_RECORDED" | "UNAVAILABLE";

type CalendarEntry = {
  orgRef: string;
  name: string | null;
  market: string;
  ownerSub: string | null;
  kind: "RENEWAL" | "TRIAL_END";
  at: string;
  daysUntil: number;
  authority: Authority;
  source: string;
};

type Overview = {
  schema: string;
  asOf: string;
  horizonDays: number;
  summary: {
    upcomingRenewalsCs: number;
    expiringTrialsCs: number;
    pastDueCs: number;
    openRetentionOffersCs: number;
    openChurnReasonsCs: number;
    upcomingRenewalsBilling: null;
    trialConversionRate: null;
    paymentFailures: null;
    gracePeriods: null;
  };
  summaryAuthority: Record<string, Authority>;
  calendar: CalendarEntry[];
  unavailable: Array<{ field: string; reasonCode: string; limitation: string; value: null }>;
  executiveMetricHooks: Array<{ key: string; href: string; labelEn: string; labelAr: string }>;
  capabilities?: { read: boolean; manageAccounts: boolean; writeTasks: boolean; reports: boolean; exportCsv: boolean };
};

type OrgSnap = {
  orgRef: string;
  name: string | null;
  market: string;
  csDates: {
    renewalDueAt: { value: string | null; authority: Authority };
    trialEndsAt: { value: string | null; authority: Authority };
    daysToRenewal: number | null;
    daysToTrialEnd: number | null;
  };
  billing: {
    renewalAt: { value: string | null; authority: Authority; reasonCode: string | null };
    trialEndsAt: { value: string | null; authority: Authority };
    subscriptionStatus: { value: string | null; authority: Authority };
    gracePeriodEndsAt: { value: string | null; authority: Authority };
    paymentFailureAt: { value: string | null; authority: Authority };
  };
  notes: Array<{
    id: string;
    kind: string;
    status: string;
    reasonCode: string | null;
    title: string;
    revision: number;
    authority: Authority;
  }>;
  unavailableProductFields: Array<{ field: string; reasonCode: string; value: null }>;
  capabilities?: Overview["capabilities"];
};

const NOTE_KINDS = [
  "RENEWAL_NOTE",
  "TRIAL_CONVERSION_NOTE",
  "CANCEL_REASON",
  "CHURN_REASON",
  "DOWNGRADE_REASON",
  "RETENTION_OFFER",
  "EXPANSION_OPPORTUNITY",
  "PAYMENT_FAILURE_FOLLOWUP",
  "GRACE_FOLLOWUP",
] as const;

const REASON_KINDS = new Set(["CANCEL_REASON", "CHURN_REASON", "DOWNGRADE_REASON", "PAYMENT_FAILURE_FOLLOWUP"]);

const REASONS = [
  "PRICE",
  "MISSING_FEATURE",
  "COMPETITOR",
  "LOW_ADOPTION",
  "SUPPORT_EXPERIENCE",
  "BUDGET",
  "CONTRACT_TERM",
  "PAYMENT_ISSUE",
  "SEASONAL",
  "OTHER",
] as const;

const REPORTS = ["calendar", "trials", "retention", "churn"] as const;

function authLabel(a: Authority | undefined, t: (k: string) => string): string {
  if (a === "CS_RECORDED") return t("controlCenter.renewals.authCs");
  if (a === "BILLING_AUTHORITATIVE") return t("controlCenter.renewals.authBilling");
  return t("controlCenter.renewals.authUnavailable");
}

/**
 * OPS-03 Renewal & Retention — Business workspace.
 * Flag CONTROL_CENTER_RENEWAL_RETENTION_ENABLED default OFF (API 403 FEATURE_DISABLED).
 */
export default function ControlCenterRenewalsPage() {
  const { t, i18n } = useTranslation();
  const langAr = i18n.language.startsWith("ar");
  const qc = useQueryClient();
  const [orgRef, setOrgRef] = useState("");
  const [selectedOrg, setSelectedOrg] = useState("");
  const [reportKind, setReportKind] = useState<(typeof REPORTS)[number]>("calendar");
  const [note, setNote] = useState({ kind: "RETENTION_OFFER", title: "", reasonCode: "OTHER" });

  const overview = useQuery({
    queryKey: ["cc-rr-overview"],
    queryFn: () => rawApi<Overview>("GET", `${API}/overview`),
    retry: false,
    staleTime: 20_000,
  });

  const orgPath = selectedOrg ? `${API}/orgs/${encodeURIComponent(selectedOrg)}` : "";
  const org = useQuery({
    queryKey: ["cc-rr-org", selectedOrg],
    queryFn: () => rawApi<OrgSnap>("GET", orgPath),
    enabled: !!selectedOrg,
    retry: false,
  });

  const report = useQuery({
    queryKey: ["cc-rr-report", reportKind],
    queryFn: () => rawApi<Record<string, unknown>>("GET", `${API}/reports/${reportKind}`),
    enabled: !!overview.data?.capabilities?.reports,
    retry: false,
  });

  const createNote = useMutation({
    mutationFn: () =>
      rawApi("POST", `${API}/orgs/${encodeURIComponent(selectedOrg)}/notes`, {
        kind: note.kind,
        title: note.title.trim(),
        ...(REASON_KINDS.has(note.kind) ? { reasonCode: note.reasonCode } : {}),
      }),
    onSuccess: () => {
      setNote((s) => ({ ...s, title: "" }));
      void qc.invalidateQueries({ queryKey: ["cc-rr-org", selectedOrg] });
      void qc.invalidateQueries({ queryKey: ["cc-rr-overview"] });
      toast.success(t("controlCenter.renewals.noteCreated"));
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.renewals.saveFailed")),
  });

  const followUp = useMutation({
    mutationFn: (noteId: string) =>
      rawApi("POST", `${API}/orgs/${encodeURIComponent(selectedOrg)}/follow-ups`, { noteId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cc-rr-org", selectedOrg] });
      toast.success(t("controlCenter.renewals.followUpCreated"));
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.renewals.saveFailed")),
  });

  const exportCsv = useMutation({
    mutationFn: async () => {
      const csv = await rawText(`${API}/reports/${reportKind}/export.csv`);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kiorly-renewal-retention-${reportKind}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.renewals.saveFailed")),
  });

  const onLookup = (e: FormEvent) => {
    e.preventDefault();
    setSelectedOrg(orgRef.trim());
  };

  const figures = useMemo(() => {
    const s = overview.data?.summary;
    const a = overview.data?.summaryAuthority;
    if (!s) return [];
    return [
      { label: t("controlCenter.renewals.upcomingCs"), value: String(s.upcomingRenewalsCs), tone: "warn" as const, hint: authLabel(a?.upcomingRenewalsCs, t) },
      { label: t("controlCenter.renewals.trialsCs"), value: String(s.expiringTrialsCs), tone: "warn" as const, hint: authLabel(a?.expiringTrialsCs, t) },
      { label: t("controlCenter.renewals.pastDueCs"), value: String(s.pastDueCs), tone: s.pastDueCs > 0 ? ("danger" as const) : ("ok" as const), hint: authLabel(a?.pastDueCs, t) },
      { label: t("controlCenter.renewals.billingCalendar"), value: "—", tone: undefined, hint: authLabel(a?.upcomingRenewalsBilling, t) },
      { label: t("controlCenter.renewals.trialConversion"), value: "—", tone: undefined, hint: authLabel(a?.trialConversionRate, t) },
      { label: t("controlCenter.renewals.paymentFailures"), value: "—", tone: undefined, hint: authLabel(a?.paymentFailures, t) },
    ];
  }, [overview.data, t]);

  if (overview.isLoading) return <LoadingState label={t("controlCenter.renewals.loading")} />;
  if (overview.isError) {
    return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  }
  if (!overview.data) return <EmptyState title={t("controlCenter.renewals.empty")} />;

  const caps = overview.data.capabilities;

  return (
    <div className="space-y-6" data-testid="control-center-renewals">
      <PageHeader title={t("controlCenter.renewals.title")} hint={t("controlCenter.renewals.hint")} />
      <p className="text-xs text-muted-foreground" data-testid="rr-authority-legend">
        {t("controlCenter.renewals.legend")}
      </p>
      <Figures
        items={figures.map((f) => ({
          label: f.label,
          value: f.value,
          tone: f.tone,
          testid: `rr-fig-${f.label}`,
        }))}
      />
      <p className="text-xs text-muted-foreground" data-testid="rr-summary-authority">
        {figures.map((f) => `${f.label}: ${f.hint}`).join(" · ")}
      </p>

      <section className="space-y-2" aria-labelledby="rr-cal-h">
        <h2 id="rr-cal-h" className="text-sm font-semibold">
          {t("controlCenter.renewals.calendar")}
        </h2>
        <p className="text-xs text-muted-foreground">{t("controlCenter.renewals.calendarHint", { days: overview.data.horizonDays })}</p>
        {overview.data.calendar.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="rr-calendar-empty">
            {t("controlCenter.renewals.calendarEmpty")}
          </p>
        ) : (
          <ul className="divide-y rounded-xl border" data-testid="rr-calendar">
            {overview.data.calendar.map((c) => (
              <li key={`${c.orgRef}-${c.kind}-${c.at}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <button
                  type="button"
                  className="text-start font-medium underline-offset-2 hover:underline"
                  onClick={() => {
                    setOrgRef(c.orgRef);
                    setSelectedOrg(c.orgRef);
                  }}
                  data-testid={`rr-cal-${c.orgRef}`}
                >
                  {c.name || c.orgRef}
                </button>
                <span dir="ltr" className="text-xs text-muted-foreground">
                  {c.kind} · {c.at.slice(0, 10)} · {c.daysUntil}d · {authLabel(c.authority, t)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="rr-org-h">
        <h2 id="rr-org-h" className="text-sm font-semibold">
          {t("controlCenter.renewals.orgLookup")}
        </h2>
        <form className="flex flex-wrap gap-2" onSubmit={onLookup}>
          <input aria-label={t("controlCenter.renewals.orgRefPlaceholder")}
            value={orgRef}
            onChange={(e) => setOrgRef(e.target.value)}
            placeholder={t("controlCenter.renewals.orgRefPlaceholder")}
            className="min-h-11 min-w-[12rem] flex-1 rounded-lg border bg-background px-3 text-sm"
            data-testid="rr-org-input"
          />
          <Button type="submit" data-testid="rr-org-go">
            {t("controlCenter.renewals.lookup")}
          </Button>
        </form>
        {org.isLoading ? <p className="text-sm text-muted-foreground">{t("controlCenter.renewals.loading")}</p> : null}
        {org.isError ? <p className="text-sm text-destructive">{(org.error as ApiError)?.message}</p> : null}
        {org.data ? (
          <div className="space-y-3 rounded-xl border p-4 text-sm" data-testid="rr-org-detail">
            <p className="font-semibold">
              {org.data.name || org.data.orgRef} · {org.data.market}
            </p>
            <dl className="grid gap-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">{t("controlCenter.renewals.csRenewal")}</dt>
                <dd data-testid="rr-cs-renewal">
                  {org.data.csDates.renewalDueAt.value?.slice(0, 10) ?? "—"} ({authLabel(org.data.csDates.renewalDueAt.authority, t)})
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("controlCenter.renewals.billingRenewal")}</dt>
                <dd data-testid="rr-billing-renewal">
                  {org.data.billing.renewalAt.value ?? "—"} ({authLabel(org.data.billing.renewalAt.authority, t)})
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("controlCenter.renewals.csTrial")}</dt>
                <dd>
                  {org.data.csDates.trialEndsAt.value?.slice(0, 10) ?? "—"} ({authLabel(org.data.csDates.trialEndsAt.authority, t)})
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("controlCenter.renewals.grace")}</dt>
                <dd data-testid="rr-grace">
                  {org.data.billing.gracePeriodEndsAt.value ?? "—"} ({authLabel(org.data.billing.gracePeriodEndsAt.authority, t)})
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("controlCenter.renewals.paymentFailure")}</dt>
                <dd>
                  {org.data.billing.paymentFailureAt.value ?? "—"} ({authLabel(org.data.billing.paymentFailureAt.authority, t)})
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("controlCenter.renewals.subStatus")}</dt>
                <dd>
                  {org.data.billing.subscriptionStatus.value ?? "—"} ({authLabel(org.data.billing.subscriptionStatus.authority, t)})
                </dd>
              </div>
            </dl>

            {caps?.manageAccounts ? (
              <form
                className="grid gap-2 border-t pt-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  createNote.mutate();
                }}
              >
                <p className="text-xs font-medium">{t("controlCenter.renewals.addNote")}</p>
                <select aria-label={t("controlCenter.renewals.addNote")}
                  value={note.kind}
                  onChange={(e) => setNote((s) => ({ ...s, kind: e.target.value }))}
                  className="min-h-11 rounded-lg border bg-background px-3 text-sm"
                  data-testid="rr-note-kind"
                >
                  {NOTE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`controlCenter.renewals.kinds.${k}`, { defaultValue: k })}
                    </option>
                  ))}
                </select>
                {REASON_KINDS.has(note.kind) ? (
                  <select aria-label={t("controlCenter.renewals.fieldReason")}
                    value={note.reasonCode}
                    onChange={(e) => setNote((s) => ({ ...s, reasonCode: e.target.value }))}
                    className="min-h-11 rounded-lg border bg-background px-3 text-sm"
                    data-testid="rr-note-reason"
                  >
                    {REASONS.map((r) => (
                      <option key={r} value={r}>
                        {t(`controlCenter.renewals.reasons.${r}`, { defaultValue: r })}
                      </option>
                    ))}
                  </select>
                ) : null}
                <input aria-label={t("controlCenter.renewals.noteTitle")}
                  value={note.title}
                  onChange={(e) => setNote((s) => ({ ...s, title: e.target.value }))}
                  placeholder={t("controlCenter.renewals.noteTitle")}
                  className="min-h-11 rounded-lg border bg-background px-3 text-sm"
                  data-testid="rr-note-title"
                />
                <Button type="submit" disabled={createNote.isPending || note.title.trim().length < 3} data-testid="rr-note-save">
                  {t("controlCenter.renewals.saveNote")}
                </Button>
              </form>
            ) : null}

            <ul className="divide-y border-t pt-2" data-testid="rr-notes">
              {org.data.notes.map((n) => (
                <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <p className="font-medium">{n.title}</p>
                    <p className="text-xs text-muted-foreground" dir="ltr">
                      {n.kind} · {n.status} · {n.reasonCode ?? "—"} · {authLabel(n.authority, t)}
                    </p>
                  </div>
                  {caps?.writeTasks ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={followUp.isPending}
                      onClick={() => followUp.mutate(n.id)}
                      data-testid={`rr-followup-${n.id}`}
                    >
                      {t("controlCenter.renewals.followUp")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {caps?.reports ? (
        <section className="space-y-2" aria-labelledby="rr-rep-h">
          <h2 id="rr-rep-h" className="text-sm font-semibold">
            {t("controlCenter.renewals.reports")}
          </h2>
          <div className="flex flex-wrap gap-2">
            <select aria-label={t("controlCenter.renewals.reports")}
              value={reportKind}
              onChange={(e) => setReportKind(e.target.value as (typeof REPORTS)[number])}
              className="min-h-11 rounded-lg border bg-background px-3 text-sm"
              data-testid="rr-report-kind"
            >
              {REPORTS.map((k) => (
                <option key={k} value={k}>
                  {t(`controlCenter.renewals.reportKinds.${k}`, { defaultValue: k })}
                </option>
              ))}
            </select>
            {caps.exportCsv ? (
              <Button variant="outline" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()} data-testid="rr-export">
                {t("controlCenter.renewals.exportCsv")}
              </Button>
            ) : null}
          </div>
          {report.data ? (
            <pre className="max-h-64 overflow-auto rounded-xl border bg-muted/30 p-3 text-xs" data-testid="rr-report-json" dir="ltr">
              {JSON.stringify(report.data.summary ?? report.data, null, 2)}
            </pre>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-2" aria-labelledby="rr-unavail-h">
        <h2 id="rr-unavail-h" className="text-sm font-semibold">
          {t("controlCenter.renewals.unavailableTitle")}
        </h2>
        <ul className="space-y-1 text-xs text-muted-foreground" data-testid="rr-unavailable">
          {overview.data.unavailable.slice(0, 12).map((u) => (
            <li key={u.field} dir="ltr">
              {u.field}: {u.reasonCode}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-1" aria-labelledby="rr-hooks-h">
        <h2 id="rr-hooks-h" className="text-sm font-semibold">
          {t("controlCenter.renewals.execHooks")}
        </h2>
        <ul className="text-sm" data-testid="rr-exec-hooks">
          {overview.data.executiveMetricHooks.map((h) => (
            <li key={h.key}>
              <a className="underline-offset-2 hover:underline" href={h.href}>
                {langAr ? h.labelAr : h.labelEn}
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
