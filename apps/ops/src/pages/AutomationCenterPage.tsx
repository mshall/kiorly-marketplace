import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiError } from "@/api/errors";
import { useAutoApprove, useAutoExecs, useAutoMove, useAutoOrg, useAutoPlatform, useAutoReview, useAutoStart, useAutoStatus, useAutoSwitch, useAutoTemplates } from "@/api/workflowAutomation";
import { PageHeader, StatTile } from "@/components/PageHeader";
import { StatusChip, type Tone } from "@/components/kit";
import { CardSkeleton, ErrorState } from "@/components/states";

const input = "min-h-11 w-full rounded-xl border border-input bg-card px-3 text-sm";
const NEXT: Record<string, string[]> = { DRAFT: ["VALIDATED"], VALIDATED: ["TESTED"], TESTED: ["PENDING_APPROVAL"], PENDING_APPROVAL: ["PUBLISHED"], PUBLISHED: ["ACTIVE"], ACTIVE: ["PAUSED", "RETIRED"], PAUSED: ["ACTIVE", "RETIRED"], RETIRED: [] };
const tone = (s: string): Tone => (s === "ACTIVE" || s === "COMPLETED" ? "success" : s === "FAILED" || s === "UNKNOWN_OUTCOME" || s === "KILLED" ? "danger" : s.startsWith("WAITING") || s === "PAUSED" ? "warning" : "neutral");
const msg = (e: unknown) => (e instanceof ApiError ? `${e.code}: ${e.message}` : "Error");
const gateMsg = (r: unknown) => { const g = r as { ok?: boolean; code?: string; detail?: string }; return g && g.ok === false ? `${g.code}${g.detail ? `: ${g.detail}` : ""}` : null; };

/** Workflow automation console: Studio (template lifecycle), Platform Automation Center, organisation centre and runs. Writes are refused (403 FEATURE_DISABLED) while the flag automation.workflow_runtime is OFF. */
export default function AutomationCenterPage() {
  const { t, i18n } = useTranslation(); const ar = i18n.language.startsWith("ar");
  const status = useAutoStatus(); const templates = useAutoTemplates(); const platform = useAutoPlatform();
  const [tenant, setTenant] = useState("platform"); const org = useAutoOrg(tenant); const execs = useAutoExecs(tenant);
  const review = useAutoReview(), move = useAutoMove(), start = useAutoStart(), approve = useAutoApprove(), sw = useAutoSwitch();
  const [title, setTitle] = useState(""); const s = status.data;
  const done = (r: unknown, ok: string) => { const g = gateMsg(r); if (g) toast.error(g); else toast.success(ok); };
  return (
    <div>
      <PageHeader title={t("wfa.title")} hint={t("wfa.hint")} />
      {status.isLoading ? <CardSkeleton rows={3} /> : status.error ? <ErrorState error={status.error} onRetry={() => void status.refetch()} /> : s && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3" data-testid="auto-flag">
            <StatusChip tone={s.enabled ? "success" : "warning"}>{s.enabled ? t("wfa.flagOn") : t("wfa.flagOff")}</StatusChip>
            <StatusChip tone="info">{t("wfa.taxBoundary")}</StatusChip><StatusChip tone="neutral">{t("wfa.valueNotMeasured")}</StatusChip>
            <StatusChip tone={s.switches.global ? "success" : "danger"}>{s.switches.global ? t("wfa.running") : t("wfa.killed")}</StatusChip>
            <Button disabled={sw.isPending} variant="outline" data-testid="auto-kill" onClick={() => sw.mutate({ scope: "global", paused: s.switches.global }, { onSuccess: () => toast.success(t("wfa.done")), onError: (e) => toast.error(msg(e)) })}>{s.switches.global ? t("wfa.killAll") : t("wfa.resumeAll")}</Button>
          </div>
          <Tabs defaultValue="studio">
            <TabsList><TabsTrigger value="studio">{t("wfa.studio")}</TabsTrigger><TabsTrigger value="platform">{t("wfa.platform")}</TabsTrigger><TabsTrigger value="org">{t("wfa.org")}</TabsTrigger></TabsList>

            <TabsContent value="studio">
              {templates.isLoading ? <CardSkeleton rows={2} /> : templates.error ? <ErrorState error={templates.error} onRetry={() => void templates.refetch()} /> : (
                <ul className="space-y-3" data-testid="auto-templates">
                  {templates.data?.templates.map((x) => { const key = `${x.id}@${x.version}`; return (
                    <li key={key} className="rounded-2xl border bg-card p-4" data-testid="auto-template">
                      <div className="flex flex-wrap items-center justify-between gap-2"><div><div className="font-semibold">{ar ? x.name.ar : x.name.en}</div><div className="text-xs text-muted-foreground">{key} · {x.product} · {x.riskTier} · {x.qualification}</div></div><StatusChip tone={tone(x.lifecycle)}>{x.lifecycle}</StatusChip></div>
                      <div className="mt-2 text-xs">{t("wfa.actions")}: {x.executableActions.join(", ")}</div>
                      <div className="mt-2 text-xs">{t("wfa.reviews")}: {x.requiredReviews.map((r) => `${r}${x.reviews.some((v) => v.role === r) ? " ✓" : ""}`).join(" · ")}</div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {x.requiredReviews.filter((r) => !x.reviews.some((v) => v.role === r)).map((r) => <Button disabled={review.isPending} key={r} size="sm" variant="outline" onClick={() => review.mutate({ key, role: r }, { onSuccess: (res) => done(res, t("wfa.done")), onError: (e) => toast.error(msg(e)) })}>{t("wfa.review")} {r}</Button>)}
                        {(NEXT[x.lifecycle] ?? []).map((to) => <Button disabled={move.isPending} key={to} size="sm" data-testid={`auto-move-${to}`} onClick={() => move.mutate({ key, to }, { onSuccess: (res) => done(res, t("wfa.done")), onError: (e) => toast.error(msg(e)) })}>{t("wfa.moveTo")} {to}</Button>)}
                      </div>
                    </li>); })}
                </ul>)}
              <p className="mt-3 text-xs text-muted-foreground">{t("wfa.separation")}</p>
            </TabsContent>

            <TabsContent value="platform">
              {platform.isLoading ? <CardSkeleton rows={2} /> : platform.error ? <ErrorState error={platform.error} onRetry={() => void platform.refetch()} /> : platform.data && (
                <div data-testid="auto-platform">
                  <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4"><StatTile label={t("wfa.tenants")} value={platform.data.tenants} /><StatTile label={t("wfa.workflowsRun")} value={platform.data.workflows.length} /><StatTile label={t("wfa.pausedTenants")} value={platform.data.killSwitches.tenants} /><StatTile label={t("wfa.pausedWorkflows")} value={platform.data.killSwitches.workflows} /></div>
                  <table className="w-full text-sm"><thead><tr className="text-start text-xs text-muted-foreground"><th className="text-start">{t("wfa.workflow")}</th><th>{t("wfa.runs")}</th><th>{t("wfa.failed")}</th><th>{t("wfa.unknown")}</th></tr></thead><tbody>
                    {platform.data.workflows.map((w) => <tr key={`${w.workflowId}@${w.version}`} className="border-t"><td>{w.workflowId}@{w.version}</td><td className="text-center">{w.runs}</td><td className="text-center">{w.failed} ({Math.round(w.failureRate * 100)}%)</td><td className="text-center">{w.unknown}</td></tr>)}
                  </tbody></table>
                  {!platform.data.workflows.length && <p className="text-sm text-muted-foreground">{t("wfa.noRuns")}</p>}
                </div>)}
            </TabsContent>

            <TabsContent value="org">
              <div className="mb-3 flex flex-wrap items-end gap-3"><label className="text-xs">{t("wfa.tenant")}<input className={input} value={tenant} onChange={(e) => setTenant(e.target.value.trim() || "platform")} data-testid="auto-tenant" /></label></div>
              {org.data && (
                <div data-testid="auto-org">
                  <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-5"><StatTile label={t("wfa.active")} value={org.data.active} /><StatTile label={t("wfa.waiting")} value={org.data.waitingApproval} tone={org.data.waitingApproval ? "warn" : undefined} /><StatTile label={t("wfa.failed")} value={org.data.failed} tone={org.data.failed ? "warn" : undefined} /><StatTile label={t("wfa.unknown")} value={org.data.unknownOutcome} /><StatTile label={t("wfa.stp")} value={org.data.stp.rate === null ? t("wfa.notMeasured") : `${Math.round(org.data.stp.rate * 100)}%`} /></div>
                  <p className="mb-3 text-xs text-muted-foreground">{t("wfa.stpNote")}</p>
                </div>)}
              <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); start.mutate({ tenant, workflowId: "ops.stale_followup", eventId: `ui-${Date.now()}`, title: title || "Follow up", dryRun: false }, { onSuccess: (r) => done(r, t("wfa.started")), onError: (er) => toast.error(msg(er)) }); }}>
                <label className="grow text-xs">{t("wfa.taskTitle")}<input className={input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} data-testid="auto-title" /></label>
                <Button type="submit" data-testid="auto-start">{t("wfa.start")}</Button>
                <Button disabled={start.isPending} type="button" variant="outline" onClick={() => start.mutate({ tenant, workflowId: "ops.stale_followup", eventId: `dry-${Date.now()}`, title: title || "Follow up", dryRun: true }, { onSuccess: (r) => done(r, t("wfa.started")), onError: (er) => toast.error(msg(er)) })}>{t("wfa.dryRun")}</Button>
              </form>
              <ul className="space-y-2" data-testid="auto-execs">
                {execs.data?.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2 text-sm"><span>{x.id} · {x.workflowId}@{x.workflowVersion}{x.dryRun ? ` · ${t("wfa.dryRun")}` : ""}</span>
                    <span className="flex items-center gap-2"><StatusChip tone={tone(x.status)}>{x.status}</StatusChip>{x.status === "WAITING_APPROVAL" && <Button disabled={approve.isPending} size="sm" onClick={() => approve.mutate({ tenant, id: x.id }, { onSuccess: (r) => done(r, t("wfa.done")), onError: (er) => toast.error(msg(er)) })}>{t("wfa.approve")}</Button>}</span></li>))}
              </ul>
            </TabsContent>
          </Tabs>
        </>)}
    </div>
  );
}
