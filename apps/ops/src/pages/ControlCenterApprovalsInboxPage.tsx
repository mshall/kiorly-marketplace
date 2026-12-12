import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { rawApi } from "@/api/client";
import { LoadingState, ErrorState, EmptyState } from "@/components/states";
import { Figures } from "@/components/dash/Dash";

type Inbox = {
  generatedAt: string;
  totalPending: number;
  items: Array<{ id: string; label: string; to: string; count: number; workspace: string }>;
};

/** Unified pending-approvals inbox — aggregates existing maker-checker queues only. */
export default function ControlCenterApprovalsInboxPage() {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["control-center-approvals-inbox"],
    queryFn: () => rawApi<Inbox>("GET", "/admin/internal/control-center/approvals-inbox"),
    retry: false,
    refetchInterval: 60_000,
  });
  if (q.isLoading) return <LoadingState label={t("controlCenter.approvals.loading")} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;
  if (!data) return <EmptyState title={t("controlCenter.approvals.empty")} />;
  return (
    <div data-testid="control-center-approvals-inbox">
      <PageHeader title={t("controlCenter.approvals.title")} hint={t("controlCenter.approvals.hint")} />
      <div className="mb-4 rounded-xl border p-4">
        <Figures items={[{ label: t("controlCenter.approvals.total"), value: String(data.totalPending), tone: data.totalPending > 0 ? "warn" : "ok", testid: "approvals-total" }]} />
      </div>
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
    </div>
  );
}
