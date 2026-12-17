import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { rawApi } from "@/api/client";
import { ErrorState } from "@/components/states";

type AuditEvent = {
  id: string;
  actor: string;
  action: string;
  outcome: string | null;
  resource: string;
  resourceId: string | null;
  route: string | null;
  correlationId: string | null;
  workspace: string;
  market: string | null;
  createdAt: string;
};

type AuditResponse = {
  events: AuditEvent[];
  count: number;
  markets: string[];
  workspaces: string[];
  redacted: boolean;
};

/** Control Center Unified Audit Center — filters + redacted table over existing AuditLog. */
export default function ControlCenterAuditPage() {
  const { t } = useTranslation();
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [submitted, setSubmitted] = useState({ action: "", actor: "", from: "", to: "", n: 0 });

  const q = useQuery({
    queryKey: ["control-center-audit-events", submitted],
    queryFn: () => {
      const params = new URLSearchParams({ take: "50" });
      if (submitted.action.trim()) params.set("action", submitted.action.trim());
      if (submitted.actor.trim()) params.set("actor", submitted.actor.trim());
      if (submitted.from) params.set("from", new Date(submitted.from).toISOString());
      if (submitted.to) params.set("to", new Date(`${submitted.to}T23:59:59.999Z`).toISOString());
      return rawApi<AuditResponse>("GET", `/admin/internal/control-center/audit-events?${params.toString()}`);
    },
  });

  const run = () => setSubmitted({ action, actor, from, to, n: submitted.n + 1 });

  return (
    <div data-testid="control-center-audit">
      <PageHeader title={t("controlCenter.audit.title")} hint={t("controlCenter.audit.hint")} />
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <div className="flex min-w-[12rem] flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor="cc-audit-action">{t("controlCenter.audit.action")}</label>
          <input
            id="cc-audit-action"
            data-testid="audit-filter-action"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={action}
            onChange={(e) => setAction(e.target.value)}
            placeholder={t("controlCenter.audit.actionPlaceholder")}
            autoComplete="off"
          />
        </div>
        <div className="flex min-w-[12rem] flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor="cc-audit-actor">{t("controlCenter.audit.actor")}</label>
          <input
            id="cc-audit-actor"
            data-testid="audit-filter-actor"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            placeholder={t("controlCenter.audit.actorPlaceholder")}
            autoComplete="off"
          />
        </div>
        <div className="flex min-w-[10rem] flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor="cc-audit-from">{t("controlCenter.audit.from")}</label>
          <input
            id="cc-audit-from"
            data-testid="audit-filter-from"
            type="date"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="flex min-w-[10rem] flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor="cc-audit-to">{t("controlCenter.audit.to")}</label>
          <input
            id="cc-audit-to"
            data-testid="audit-filter-to"
            type="date"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={q.isFetching} data-testid="audit-filter-go">{t("controlCenter.audit.go")}</Button>
      </form>
      <p className="mb-3 text-xs text-muted-foreground" data-testid="audit-phi-warning">{t("controlCenter.audit.phiWarning")}</p>
      {q.isError ? <ErrorState error={q.error as Error} onRetry={() => void q.refetch()} /> : null}
      {q.isLoading ? <p className="text-sm text-muted-foreground">{t("controlCenter.audit.loading")}</p> : null}
      {q.data ? (
        <div className="overflow-x-auto rounded-lg border" data-testid="audit-results">
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">
            {t("controlCenter.audit.count", { count: q.data.count })}
            {" · "}
            {t("controlCenter.audit.scope", { markets: (q.data.markets ?? []).join(", ") || "—" })}
          </p>
          {q.data.events.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t("controlCenter.audit.empty")}</p>
          ) : (
            <table className="w-full min-w-[48rem] text-start text-sm">
              <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("controlCenter.audit.colWhen")}</th>
                  <th className="px-3 py-2 font-medium">{t("controlCenter.audit.colActor")}</th>
                  <th className="px-3 py-2 font-medium">{t("controlCenter.audit.colAction")}</th>
                  <th className="px-3 py-2 font-medium">{t("controlCenter.audit.colOutcome")}</th>
                  <th className="px-3 py-2 font-medium">{t("controlCenter.audit.colRoute")}</th>
                  <th className="px-3 py-2 font-medium">{t("controlCenter.audit.colCorrelation")}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.events.map((e) => (
                  <tr key={e.id} className="border-b last:border-0" data-testid="audit-row">
                    <td className="px-3 py-2 whitespace-nowrap text-xs">{new Date(e.createdAt).toLocaleString()}</td>
                    <td className="px-3 py-2 font-mono text-xs">{e.actor}</td>
                    <td className="px-3 py-2 font-mono text-xs">{e.action}</td>
                    <td className="px-3 py-2 text-xs">{e.outcome ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">{e.route ?? e.resourceId ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">{e.correlationId ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </div>
  );
}
