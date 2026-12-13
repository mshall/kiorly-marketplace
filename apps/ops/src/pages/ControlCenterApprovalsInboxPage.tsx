import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { PageHeader } from "@/components/PageHeader";
import { rawApi } from "@/api/client";
import { ApiError } from "@/api/errors";
import { LoadingState, ErrorState, EmptyState } from "@/components/states";
import { Figures } from "@/components/dash/Dash";
import { useAuth } from "@/auth/AuthProvider";
import { formatAge, formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Decision = "approve" | "reject" | "withdraw";
type PendingItem = {
  id: string;
  type: string;
  label: string;
  scope: string;
  resource: string;
  resourceDetail?: string;
  requester: string | null;
  requestedAt: string;
  ageSeconds: number;
  workspace: string;
  to: string;
  actions: Decision[];
  decide: {
    method: "POST";
    paths: Partial<Record<Decision, string>>;
    body?: Record<string, unknown>;
    rejectNeedsReason?: boolean;
  };
};

type Inbox = {
  generatedAt: string;
  totalPending: number;
  items: Array<{ id: string; label: string; to: string; count: number; workspace: string }>;
  pending?: PendingItem[];
  viewerSub?: string;
};

function actionsForActor(item: PendingItem, actorSub: string | undefined): Decision[] {
  const mine = !!item.requester && !!actorSub && item.requester === actorSub;
  return item.actions.filter((a) => {
    if (a === "approve") return !mine;
    if (a === "withdraw") return mine;
    return true;
  });
}

function decideBody(item: PendingItem, action: Decision, reason: string): Record<string, unknown> | undefined {
  if (item.type === "campaign_approval") {
    return {
      ...(item.decide.body ?? {}),
      decision: action === "approve" ? "APPROVED" : "REJECTED",
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    };
  }
  if (action === "reject" && (item.decide.rejectNeedsReason || reason.trim())) {
    return { reason: reason.trim(), ...(item.decide.body ?? {}) };
  }
  if (item.decide.body && Object.keys(item.decide.body).length) return { ...item.decide.body };
  if (reason.trim() && (action === "approve" || action === "reject")) return { note: reason.trim() };
  return undefined;
}

/** Unified pending-approvals inbox — actionable rows bound to existing maker-checker domain APIs. */
export default function ControlCenterApprovalsInboxPage() {
  const { t, i18n } = useTranslation();
  const { user, stepUp } = useAuth();
  const qc = useQueryClient();
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["control-center-approvals-inbox"],
    queryFn: () => rawApi<Inbox>("GET", "/admin/internal/control-center/approvals-inbox"),
    retry: false,
    refetchInterval: 60_000,
  });

  const decide = useMutation({
    mutationFn: async (v: { item: PendingItem; action: Decision }) => {
      const path = v.item.decide.paths[v.action];
      if (!path) throw new Error("missing decide path");
      if (v.action === "reject" && v.item.decide.rejectNeedsReason && !(reason[v.item.id] ?? "").trim()) {
        throw new Error("REASON_REQUIRED");
      }
      const body = decideBody(v.item, v.action, reason[v.item.id] ?? "");
      return rawApi("POST", `/${path}`, body);
    },
    onMutate: (v) => setBusy(`${v.item.id}:${v.action}`),
    onSettled: () => setBusy(null),
    onSuccess: () => {
      toast.success(t("controlCenter.approvals.decided"));
      void qc.invalidateQueries({ queryKey: ["control-center-approvals-inbox"] });
      void qc.invalidateQueries({ queryKey: ["control-center-approvals-inbox-badge"] });
    },
    onError: (e: unknown) => {
      if (e instanceof ApiError && e.code === "STEP_UP_REQUIRED") {
        toast.message(t("controlCenter.approvals.stepUp"));
        void stepUp?.("/control-center/approvals");
        return;
      }
      const msg = e instanceof Error && e.message === "REASON_REQUIRED"
        ? t("controlCenter.approvals.reasonRequired")
        : (e as { message?: string })?.message ?? t("controlCenter.approvals.decideFailed");
      toast.error(msg);
    },
  });

  if (q.isLoading) return <LoadingState label={t("controlCenter.approvals.loading")} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;
  if (!data) return <EmptyState title={t("controlCenter.approvals.empty")} />;

  const actorSub = user?.sub ?? data.viewerSub;
  const pending = data.pending ?? [];

  return (
    <div data-testid="control-center-approvals-inbox">
      <PageHeader title={t("controlCenter.approvals.title")} hint={t("controlCenter.approvals.hint")} />
      <div className="mb-4 rounded-xl border p-4">
        <Figures items={[{ label: t("controlCenter.approvals.total"), value: String(data.totalPending), tone: data.totalPending > 0 ? "warn" : "ok", testid: "approvals-total" }]} />
      </div>

      <section className="mb-8" data-testid="approvals-actionable">
        <h2 className="mb-2 text-sm font-semibold">{t("controlCenter.approvals.actionableTitle")}</h2>
        <p className="mb-3 text-xs text-muted-foreground">{t("controlCenter.approvals.actionableHint")}</p>
        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="approvals-actionable-empty">{t("controlCenter.approvals.actionableNone")}</p>
        ) : (
          <ul className="space-y-3">
            {pending.map((item) => {
              const visible = actionsForActor(item, actorSub);
              const mine = !!item.requester && !!actorSub && item.requester === actorSub;
              return (
                <li key={item.id} className="rounded-xl border p-4" data-testid={`approval-item-${item.type}`} data-approval-id={item.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link to={item.to} className="font-medium underline-offset-2 hover:underline">{item.label}</Link>
                        <span className="rounded-md bg-muted px-2 py-0.5 text-xs" data-testid="approval-type">
                          {t(`controlCenter.approvals.type.${item.type}`, { defaultValue: item.type })}
                        </span>
                      </div>
                      <dl className="grid gap-x-4 gap-y-0.5 text-xs text-muted-foreground sm:grid-cols-2">
                        <div><dt className="inline">{t("controlCenter.approvals.scope")}: </dt><dd className="inline" dir="ltr">{item.scope}</dd></div>
                        <div><dt className="inline">{t("controlCenter.approvals.resource")}: </dt><dd className="inline break-all" dir="ltr">{item.resourceDetail ?? item.resource}</dd></div>
                        <div><dt className="inline">{t("controlCenter.approvals.requester")}: </dt><dd className="inline break-all" dir="ltr">{item.requester ?? "—"}</dd></div>
                        <div><dt className="inline">{t("controlCenter.approvals.age")}: </dt><dd className="inline">{formatAge(item.ageSeconds)} · {formatDateTime(item.requestedAt, i18n.language)}</dd></div>
                        <div><dt className="inline">{t("controlCenter.approvals.workspaceLabel")}: </dt><dd className="inline">{t(`controlCenter.workspace.${item.workspace}`, { defaultValue: item.workspace })}</dd></div>
                      </dl>
                    </div>
                  </div>
                  {mine ? <p className="mt-2 text-sm text-amber-700 dark:text-amber-400" data-testid="approval-self">{t("controlCenter.approvals.self")}</p> : null}
                  {visible.length > 0 ? (
                    <div className="mt-3 flex flex-wrap items-end gap-2">
                      {(visible.includes("reject") && item.decide.rejectNeedsReason) || visible.includes("approve") ? (
                        <Input
                          className="h-9 max-w-xs"
                          value={reason[item.id] ?? ""}
                          onChange={(e) => setReason((r) => ({ ...r, [item.id]: e.target.value }))}
                          placeholder={t("controlCenter.approvals.reasonPlaceholder")}
                          aria-label={t("controlCenter.approvals.reasonPlaceholder")}
                          data-testid="approval-reason"
                        />
                      ) : null}
                      {visible.includes("approve") ? (
                        <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ item, action: "approve" })} data-testid="approval-approve">
                          {busy === `${item.id}:approve` ? "…" : t("controlCenter.approvals.approve")}
                        </Button>
                      ) : null}
                      {visible.includes("reject") ? (
                        <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ item, action: "reject" })} data-testid="approval-reject">
                          {busy === `${item.id}:reject` ? "…" : t("controlCenter.approvals.reject")}
                        </Button>
                      ) : null}
                      {visible.includes("withdraw") ? (
                        <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ item, action: "withdraw" })} data-testid="approval-withdraw">
                          {busy === `${item.id}:withdraw` ? "…" : t("controlCenter.approvals.withdraw")}
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-muted-foreground">
                      <Link to={item.to} className="underline-offset-2 hover:underline">{t("controlCenter.approvals.openQueue")}</Link>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">{t("controlCenter.approvals.queuesTitle")}</h2>
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="approvals-list">
          {data.items.map((x) => (
            <li key={x.id} className="rounded-xl border p-4" data-testid={`approval-${x.id}`}>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Link to={x.to} className="font-medium underline-offset-2 hover:underline">{x.label}</Link>
                  <p className="text-xs text-muted-foreground">{t(`controlCenter.workspace.${x.workspace}`, { defaultValue: x.workspace })}</p>
                </div>
                <span className="kx-label-num text-sm">{x.count}</span>
              </div>
            </li>
          ))}
        </ul>
        {data.items.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">{t("controlCenter.approvals.none")}</p> : null}
      </section>
    </div>
  );
}
