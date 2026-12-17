import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { rawApi } from "@/api/client";
import { ApiError } from "@/api/errors";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Figures, num } from "@/components/dash/Dash";
import { cn } from "@/lib/utils";
import {
  CS_API,
  displayOrgName,
  healthTone,
  type CsOrgDetail,
} from "@/lib/customerSuccess";

function toDateInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

type AccountFormProps = {
  orgRef: string;
  revision: number | null;
  initialOwnerSub: string;
  initialRenewalDueAt: string;
  initialTrialEndsAt: string;
  onSaved: () => void;
};

/** Mounted with a key from server revision so fields re-init from props — no effect seeding. */
function CsAccountForm({ orgRef, revision, initialOwnerSub, initialRenewalDueAt, initialTrialEndsAt, onSaved }: AccountFormProps) {
  const { t } = useTranslation();
  const [ownerSub, setOwnerSub] = useState(initialOwnerSub);
  const [renewalDueAt, setRenewalDueAt] = useState(initialRenewalDueAt);
  const [trialEndsAt, setTrialEndsAt] = useState(initialTrialEndsAt);

  const saveAccount = useMutation({
    mutationFn: () =>
      rawApi("PUT", `${CS_API}/orgs/${encodeURIComponent(orgRef)}/account`, {
        revision: revision ?? 0,
        ownerSub: ownerSub.trim() || null,
        renewalDueAt: renewalDueAt ? new Date(`${renewalDueAt}T00:00:00.000Z`).toISOString() : null,
        trialEndsAt: trialEndsAt ? new Date(`${trialEndsAt}T00:00:00.000Z`).toISOString() : null,
      }),
    onSuccess: () => {
      toast.success(t("controlCenter.cs.accountSaved"));
      onSaved();
    },
    onError: (e: unknown) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.cs.actionFailed")),
  });

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    saveAccount.mutate();
  };

  return (
    <form className="flex flex-wrap gap-2 rounded-xl border p-3" onSubmit={onSave}>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t("controlCenter.cs.ownerSub")}</span>
        <input className="min-h-11 min-w-[14rem] rounded-lg border bg-background px-3 text-sm" value={ownerSub} onChange={(e) => setOwnerSub(e.target.value)} data-testid="cc-cs-owner" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t("controlCenter.cs.renewalDueAt")}</span>
        <input type="date" className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={renewalDueAt} onChange={(e) => setRenewalDueAt(e.target.value)} data-testid="cc-cs-renewal" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t("controlCenter.cs.trialEndsAt")}</span>
        <input type="date" className="min-h-11 rounded-lg border bg-background px-3 text-sm" value={trialEndsAt} onChange={(e) => setTrialEndsAt(e.target.value)} data-testid="cc-cs-trial" />
      </label>
      <div className="flex items-end">
        <Button type="submit" disabled={saveAccount.isPending} data-testid="cc-cs-account-save">{t("controlCenter.cs.saveAccount")}</Button>
      </div>
    </form>
  );
}

/**
 * OPS-01 org profile: health with explanations, ownership, milestones, subscription summary,
 * support load, renewals, and CS tasks — persisted via existing CS APIs.
 */
export default function ControlCenterCustomerSuccessOrgPage() {
  const { orgRef: rawRef = "" } = useParams();
  const orgRef = decodeURIComponent(rawRef);
  const { t, i18n } = useTranslation();
  const langAr = i18n.language.startsWith("ar");
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["cc-cs-org", orgRef],
    queryFn: () => rawApi<CsOrgDetail>("GET", `${CS_API}/orgs/${encodeURIComponent(orgRef)}`),
    retry: false,
    enabled: orgRef.length >= 2,
  });

  const patchTask = useMutation({
    mutationFn: (p: { id: string; revision: number; status: string }) =>
      rawApi("PATCH", `${CS_API}/tasks/${p.id}`, { revision: p.revision, status: p.status }),
    onSuccess: () => {
      toast.success(t("controlCenter.cs.taskUpdated"));
      void qc.invalidateQueries({ queryKey: ["cc-cs-org", orgRef] });
    },
    onError: (e: unknown) => toast.error(e instanceof ApiError ? e.message : t("controlCenter.cs.actionFailed")),
  });

  if (!orgRef || orgRef.length < 2) {
    return <EmptyState title={t("controlCenter.cs.orgMissing")} />;
  }
  if (q.isLoading) return <LoadingState label={t("controlCenter.cs.loadingOrg")} />;
  if (q.error instanceof ApiError && q.error.isFeatureDisabled) {
    return (
      <div data-testid="cc-cs-org-page">
        <PageHeader title={t("controlCenter.cs.orgTitle")} hint={orgRef} />
        <p className="text-sm text-muted-foreground" data-testid="cc-cs-org-disabled">{t("controlCenter.cs.disabled", { key: q.error.featureKey ?? "CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED" })}</p>
      </div>
    );
  }
  if (q.error) return <ErrorState error={q.error as Error} onRetry={() => void q.refetch()} />;

  const d = q.data!;
  const caps = d.capabilities;
  const org = d.organisation;
  const invalidateOrg = () => {
    void qc.invalidateQueries({ queryKey: ["cc-cs-org", orgRef] });
    void qc.invalidateQueries({ queryKey: ["cc-cs-overview"] });
  };

  return (
    <div className="space-y-4" data-testid="cc-cs-org-page" data-org={org.orgRef}>
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/control-center/customer-success" className="text-sm text-primary underline-offset-2 hover:underline" data-testid="cc-cs-back">
          {t("controlCenter.cs.back")}
        </Link>
      </div>
      <PageHeader
        title={displayOrgName({ name: org.name, nameAr: org.nameAr, orgRef: org.orgRef }, langAr)}
        hint={`${org.market}${org.product ? ` · ${org.product}` : ""} · ${org.orgRef}`}
      />

      <div className="rounded-xl border p-4" data-testid="cc-cs-org-health">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{t("controlCenter.cs.overallHealth")}</span>
          <span className={cn("rounded px-2 py-0.5 text-xs font-semibold", healthTone(d.health) === "danger" && "bg-destructive/15 text-destructive", healthTone(d.health) === "warn" && "bg-amber-500/15 text-amber-700 dark:text-amber-300", healthTone(d.health) === "ok" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300")} data-testid="cc-cs-org-overall">
            {t(`controlCenter.cs.health.${d.health}`)}
          </span>
        </div>
        <Figures
          items={[
            { label: t("controlCenter.cs.onboardingPct"), value: d.onboarding.pct == null ? "—" : `${d.onboarding.pct}%` },
            { label: t("controlCenter.cs.supportOpen"), value: num(d.support.open), tone: d.support.open ? "warn" : "ok" },
            { label: t("controlCenter.cs.supportHigh"), value: num(d.support.high), tone: d.support.high ? "danger" : undefined },
            { label: t("controlCenter.cs.bookingsWindow"), value: num(d.adoption.bookingsInWindow) },
          ]}
        />
      </div>

      <section className="space-y-2" data-testid="cc-cs-org-indicators">
        <h2 className="text-sm font-semibold">{t("controlCenter.cs.indicatorsTitle")}</h2>
        <p className="text-xs text-muted-foreground">{t("controlCenter.cs.indicatorsHint")}</p>
        <ul className="divide-y rounded-xl border">
          {d.indicators.map((ind) => (
            <li key={ind.key} className="space-y-1 px-3 py-3 text-sm" data-testid={`cc-cs-org-ind-${ind.key}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t(`controlCenter.cs.indicators.${ind.key}`, { defaultValue: ind.key })}</span>
                <span className={cn("rounded px-1.5 py-0.5 text-xs font-semibold", healthTone(ind.status) === "danger" && "bg-destructive/15 text-destructive", healthTone(ind.status) === "warn" && "bg-amber-500/15 text-amber-700 dark:text-amber-300", healthTone(ind.status) === "ok" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300")}>
                  {t(`controlCenter.cs.health.${ind.status}`, { defaultValue: ind.status })}
                </span>
                {ind.value != null ? <span className="kx-label-num text-xs text-muted-foreground">{String(ind.value)}</span> : null}
              </div>
              <p className="text-xs text-muted-foreground"><span className="font-medium">{t("controlCenter.cs.source")}:</span> {ind.source}</p>
              <p className="text-xs text-muted-foreground"><span className="font-medium">{t("controlCenter.cs.formula")}:</span> {ind.formula}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2" data-testid="cc-cs-org-milestones">
        <h2 className="text-sm font-semibold">{t("controlCenter.cs.milestonesTitle")}</h2>
        <ul className="divide-y rounded-xl border">
          {d.milestones.filter((m) => m.applicable).map((m) => (
            <li key={m.key} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`cc-cs-ms-${m.key}`}>
              <span className={cn("size-2 rounded-full", m.reached ? "bg-emerald-500" : "bg-muted-foreground/40")} aria-hidden />
              <span className="font-medium">{t(`controlCenter.cs.milestone.${m.key}`, { defaultValue: m.key })}</span>
              <span className="text-xs text-muted-foreground">{m.reached ? t("controlCenter.cs.reached") : t("controlCenter.cs.open")}</span>
              {m.at ? <span className="ms-auto text-xs text-muted-foreground">{m.at.slice(0, 10)}</span> : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2" data-testid="cc-cs-org-subscription">
        <h2 className="text-sm font-semibold">{t("controlCenter.cs.subscriptionTitle")}</h2>
        <dl className="rounded-xl border p-4 text-sm">
          <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.subscriptionReady")}</dt><dd>{d.renewals.subscriptionReady == null ? "—" : d.renewals.subscriptionReady ? t("common.yes") : t("common.no")}</dd></div>
          <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.billingState")}</dt><dd className="font-mono text-xs">{d.renewals.billing.state} ({d.renewals.billing.owner})</dd></div>
          <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.datesSource")}</dt><dd>{d.renewals.datesSource}</dd></div>
          <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.activationScore")}</dt><dd>{d.adoption.activationScore == null ? "—" : num(d.adoption.activationScore)}</dd></div>
          <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.listings")}</dt><dd>{d.adoption.listingsLive} live / {d.adoption.listingsPaused} paused</dd></div>
        </dl>
        <p className="text-xs text-muted-foreground">{t("controlCenter.cs.billingNote")}</p>
      </section>

      <section className="space-y-2" data-testid="cc-cs-org-ownership">
        <h2 className="text-sm font-semibold">{t("controlCenter.cs.ownershipTitle")}</h2>
        {caps.manageAccounts ? (
          <CsAccountForm
            key={`${org.orgRef}:${d.account.revision ?? 0}:${d.renewals.renewalDueAt ?? ""}:${d.renewals.trialEndsAt ?? ""}`}
            orgRef={org.orgRef}
            revision={d.account.revision}
            initialOwnerSub={d.account.ownerSub ?? ""}
            initialRenewalDueAt={toDateInput(d.renewals.renewalDueAt)}
            initialTrialEndsAt={toDateInput(d.renewals.trialEndsAt)}
            onSaved={invalidateOrg}
          />
        ) : (
          <dl className="rounded-xl border p-4 text-sm">
            <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.ownerSub")}</dt><dd className="font-mono text-xs">{d.account.ownerSub ?? "—"}</dd></div>
            <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.renewalDueAt")}</dt><dd>{d.renewals.renewalDueAt?.slice(0, 10) ?? "—"}</dd></div>
            <div className="flex justify-between gap-2 py-1"><dt className="text-muted-foreground">{t("controlCenter.cs.trialEndsAt")}</dt><dd>{d.renewals.trialEndsAt?.slice(0, 10) ?? "—"}</dd></div>
          </dl>
        )}
      </section>

      <section className="space-y-2" data-testid="cc-cs-org-support">
        <h2 className="text-sm font-semibold">{t("controlCenter.cs.supportHistoryTitle")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("controlCenter.cs.supportHistoryBody", { open: d.support.open, high: d.support.high })}
        </p>
        <Link to="/control-center/support" className="text-sm text-primary underline-offset-2 hover:underline">{t("controlCenter.cs.openSupport")}</Link>
      </section>

      <section className="space-y-2" data-testid="cc-cs-org-tasks">
        <h2 className="text-sm font-semibold">{t("controlCenter.cs.tasksTitle")}</h2>
        <ul className="divide-y rounded-xl border">
          {d.tasks.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`cc-cs-org-task-${row.id}`}>
              <span className="font-medium">{row.title}</span>
              <span className="text-muted-foreground">{row.kind} · {row.status} · {row.priority}</span>
              {row.overdue ? <span className="text-xs text-destructive">{t("controlCenter.cs.overdue")}</span> : null}
              {caps.writeTasks && (row.status === "OPEN" || row.status === "IN_PROGRESS") ? (
                <Button disabled={patchTask.isPending} size="sm" variant="outline" className="ms-auto" onClick={() => patchTask.mutate({ id: row.id, revision: row.revision, status: "DONE" })}>
                  {t("controlCenter.cs.markDone")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {d.tasks.length === 0 ? <EmptyState title={t("controlCenter.cs.emptyTasks")} /> : null}
      </section>
    </div>
  );
}
