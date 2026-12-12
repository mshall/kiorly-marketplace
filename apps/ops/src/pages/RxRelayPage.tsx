import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Archive, Link2, RotateCw, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/api/errors";
import { useBind, useDismiss, useRelayList, useRelayMetrics, useRelayPharmacies, useReplay, useRetentionStatus, useRunRetention, type RelayRow, type RelayStatus } from "@/api/rxRelay";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { PageHeader, StatCard, StatusChip, type Tone } from "@/components/kit";
import { formatDateTime } from "@/lib/format";

const FILTERS = ["ATTENTION", "PARKED", "FAILED", "DEAD", "PENDING", "SENT"] as const;
type Filter = (typeof FILTERS)[number];
const TONE: Record<RelayStatus, Tone> = { PARKED: "warning", PENDING: "info", SENDING: "info", FAILED: "warning", SENT: "success", DEAD: "danger", SKIPPED: "neutral" };
const selectCls = "h-11 w-full rounded-xl border border-input bg-card px-3 text-sm";
type Action = { kind: "replay" | "dismiss" | "bind"; row: RelayRow };
const errText = (e: unknown, t: (k: string) => string) => (e instanceof ApiError ? (t(`rxRelay.err.${e.code}`) !== `rxRelay.err.${e.code}` ? t(`rxRelay.err.${e.code}`) : e.message) : t("rxRelay.err.generic"));

/**
 * eRx relay monitor for Kiorex operations (ADR-066 area, backlog P3-2): what the relay holds, what failed, what waits for a pharmacy. Ids and closed codes only; no prescription content exists in this screen or its API.
 * Replay, dismiss and bind are decisions: each asks for a confirmation, dismiss and bind need a written note, and every one is audited by the API. Role: ops_admin and super_admin (the API refuses anyone else).
 */
export default function RxRelayPage() {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState<Filter>("ATTENTION");
  const q = useRelayList(filter === "ATTENTION" ? "" : filter);
  const retention = useRetentionStatus();
  const metrics = useRelayMetrics();
  const sweep = useRunRetention();
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState(""); const [pharmacy, setPharmacy] = useState(""); const [confirmed, setConfirmed] = useState(false);
  const pharmacies = useRelayPharmacies(action?.kind === "bind");
  const replay = useReplay(); const dismiss = useDismiss(); const bind = useBind();
  const busy = replay.isPending || dismiss.isPending || bind.isPending;
  const close = () => { setAction(null); setNote(""); setPharmacy(""); setConfirmed(false); replay.reset(); dismiss.reset(); bind.reset(); };
  const rows = (q.data?.items ?? []).filter((r) => filter !== "ATTENTION" || ["PARKED", "FAILED", "DEAD"].includes(r.status));
  const s = q.data?.stats;
  const pharmName = pharmacies.data?.find((p) => p.id === pharmacy)?.name ?? "";
  const canReplay = (r: RelayRow) => ["DEAD", "FAILED", "PARKED"].includes(r.status);
  const canDismiss = (r: RelayRow) => ["DEAD", "PARKED"].includes(r.status);
  const canBind = (r: RelayRow) => r.status === "PARKED";
  const noteOk = note.trim().length >= 3;
  const ready = !busy && (action?.kind === "replay" || noteOk) && (action?.kind !== "bind" || (!!pharmacy && confirmed));
  const submit = () => {
    if (!action) return;
    const done = (m: string) => ({ onSuccess: () => { toast.success(m); close(); } });
    if (action.kind === "replay") replay.mutate({ id: action.row.id, note: note.trim() || undefined }, done(t("rxRelay.done.replay")));
    else if (action.kind === "dismiss") dismiss.mutate({ id: action.row.id, note: note.trim() }, done(t("rxRelay.done.dismiss")));
    else bind.mutate({ clinicId: action.row.clinicId, encounterId: action.row.encounterId, registrationId: pharmacy, note: note.trim() }, done(t("rxRelay.done.bind")));
  };
  const err = replay.error ?? dismiss.error ?? bind.error;
  return (
    <div data-testid="rx-relay-page">
      <PageHeader title={t("rxRelay.title")} hint={t("rxRelay.hint")} icon={<Send />} />
      {q.isLoading ? <CardSkeleton rows={2} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          <section aria-label={t("rxRelay.statsLabel")} className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="rx-relay-stats">
            <StatCard label={t("rxRelay.stat.parked")} value={s!.parked} tone={s!.parked ? "warn" : undefined} />
            <StatCard label={t("rxRelay.stat.pending")} value={s!.pending} />
            <StatCard label={t("rxRelay.stat.failed")} value={s!.failed} tone={s!.failed ? "warn" : undefined} />
            <StatCard label={t("rxRelay.stat.dead")} value={s!.dead} tone={s!.dead ? "danger" : undefined} />
            <StatCard label={t("rxRelay.stat.sent")} value={s!.sent} tone="ok" />
            <StatCard label={t("rxRelay.stat.lag")} value={t("rxRelay.seconds", { n: Math.round(s!.lagMs / 1000) })} tone={s!.lagAlert ? "danger" : undefined} />
          </section>
          {metrics.data && (
            <section aria-label={t("rxRelay.metricsLabel")} className="mb-4" data-testid="rx-relay-metrics">
              <h2 className="mb-2 text-sm font-medium">{t("rxRelay.metricsTitle", { hours: metrics.data.windowHours })}</h2>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                <StatCard label={t("rxRelay.metric.received")} value={metrics.data.window.received} />
                <StatCard label={t("rxRelay.metric.delivered")} value={metrics.data.window.delivered} tone="ok" />
                <StatCard label={t("rxRelay.metric.rate")} value={metrics.data.window.deliveryRate === null ? "-" : `${Math.round(metrics.data.window.deliveryRate * 100)}%`} />
                <StatCard label={t("rxRelay.metric.lagP95")} value={metrics.data.deliveryLag.p95Ms === null ? "-" : t("rxRelay.seconds", { n: Math.round(metrics.data.deliveryLag.p95Ms / 1000) })} tone={metrics.data.alerts.lag ? "danger" : undefined} />
                <StatCard label={t("rxRelay.metric.retrying")} value={metrics.data.retrying} tone={metrics.data.retrying ? "warn" : undefined} />
              </div>
              {(metrics.data.alerts.dead || metrics.data.alerts.lag || metrics.data.alerts.parkedStale) && <p role="status" className="mt-2 text-xs text-muted-foreground" data-testid="rx-relay-metric-alerts">{[metrics.data.alerts.lag && t("rxRelay.alert.lag"), metrics.data.alerts.dead && t("rxRelay.alert.dead"), metrics.data.alerts.parkedStale && t("rxRelay.alert.parked")].filter(Boolean).join(" · ")}</p>}
            </section>
          )}
          {s!.attention && <p role="status" className="mb-4 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm" data-testid="rx-relay-attention">{t("rxRelay.attention")}</p>}
          <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={t("rxRelay.filterLabel")}>
            {FILTERS.map((f) => <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`rx-filter-${f}`}>{t(`rxRelay.filter.${f}`)}</Button>)}
          </div>
          {!rows.length ? <EmptyState title={t("rxRelay.none")} /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[56rem] text-sm">
                <caption className="sr-only">{t("rxRelay.title")}</caption>
                <thead><tr className="border-b text-start text-xs text-muted-foreground">{["when", "type", "ids", "pharmacy", "status", "attempts", "error", "actions"].map((k) => <th key={k} scope="col" className="py-2 pe-3 text-start font-medium">{t(`rxRelay.col.${k}`)}</th>)}</tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b align-top" data-testid="rx-relay-row" data-status={r.status} data-type={r.type}>
                      <td className="py-2 pe-3 whitespace-nowrap text-xs">{formatDateTime(r.receivedAt, i18n.language)}</td>
                      <td className="py-2 pe-3">{t(`rxRelay.type.${r.type}`)}<div className="text-xs text-muted-foreground">v{r.version}</div></td>
                      <td className="py-2 pe-3 text-xs" dir="ltr"><div>{r.clinicId}</div><div className="text-muted-foreground">{r.encounterId}</div></td>
                      <td className="py-2 pe-3">{r.registrationName ? <bdi>{r.registrationName}</bdi> : <span className="text-muted-foreground">{t("rxRelay.noPharmacy")}</span>}</td>
                      <td className="py-2 pe-3"><StatusChip tone={TONE[r.status]}>{t(`rxRelay.status.${r.status}`)}</StatusChip>{r.reason && <div className="mt-1 text-xs text-muted-foreground">{t(`rxRelay.reason.${r.reason}`, { defaultValue: r.reason })}</div>}</td>
                      <td className="kx-label-num py-2 pe-3">{r.attempts}</td>
                      <td className="py-2 pe-3 text-xs" dir="ltr">{r.lastError ?? "-"}</td>
                      <td className="py-2 pe-3"><div className="flex flex-wrap gap-2">
                        {canBind(r) && <Button size="sm" variant="outline" onClick={() => setAction({ kind: "bind", row: r })} data-testid={`rx-bind-${r.id}`}><Link2 aria-hidden="true" />{t("rxRelay.act.bind")}</Button>}
                        {canReplay(r) && <Button size="sm" variant="outline" onClick={() => setAction({ kind: "replay", row: r })} data-testid={`rx-replay-${r.id}`}><RotateCw aria-hidden="true" />{t("rxRelay.act.replay")}</Button>}
                        {canDismiss(r) && <Button size="sm" variant="outline" onClick={() => setAction({ kind: "dismiss", row: r })} data-testid={`rx-dismiss-${r.id}`}><X aria-hidden="true" />{t("rxRelay.act.dismiss")}</Button>}
                      </div></td>
                    </tr>))}
                </tbody>
              </table>
            </div>)}
        </>)}

      <section className="kx-card mt-8 p-5" aria-labelledby="rx-ret-h" data-testid="rx-retention">
        <h2 id="rx-ret-h" className="flex items-center gap-2 text-base font-semibold"><Archive className="h-4 w-4" aria-hidden="true" />{t("rxRelay.ret.title")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("rxRelay.ret.hint")}</p>
        {retention.data && (
          <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div><dt className="text-xs text-muted-foreground">{t("rxRelay.ret.floor")}</dt><dd className="kx-label-num font-medium">{t("rxRelay.ret.years", { n: retention.data.policy.years })}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("rxRelay.ret.hardDelete")}</dt><dd className="font-medium" data-testid="rx-ret-harddelete">{retention.data.policy.hardDelete ? t("rxRelay.ret.on") : t("rxRelay.ret.keep")}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("rxRelay.ret.window")}</dt><dd className="kx-label-num font-medium">{t("rxRelay.ret.days", { n: retention.data.policy.choiceKeepDays })}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("rxRelay.ret.due")}</dt><dd className="kx-label-num font-medium" data-testid="rx-ret-due">{retention.data.wouldDropPayloads}</dd></div>
          </dl>)}
        {retention.data?.policy.yearsRaisedToFloor && <p className="mt-2 text-xs text-warning">{t("rxRelay.ret.raised")}</p>}
        <Button className="mt-3" size="sm" variant="outline" disabled={sweep.isPending || !retention.data?.wouldDropPayloads} onClick={() => sweep.mutate(undefined, { onSuccess: (r) => toast.success(t("rxRelay.ret.done", { n: r.payloadsDropped })), onError: (e) => toast.error(errText(e, t)) })} data-testid="rx-ret-run">{t("rxRelay.ret.run")}</Button>
      </section>

      {action && (
        <Dialog open onOpenChange={(o) => !o && close()}>
          <DialogContent data-testid="rx-action-dialog">
            <DialogHeader>
              <DialogTitle>{t(`rxRelay.dlg.${action.kind}.title`)}</DialogTitle>
              <DialogDescription>{t(`rxRelay.dlg.${action.kind}.body`)}</DialogDescription>
            </DialogHeader>
            <p className="text-xs text-muted-foreground" dir="ltr">{action.row.clinicId} / {action.row.encounterId} / v{action.row.version}</p>
            {action.kind === "bind" && (
              <div className="space-y-3">
                <div className="space-y-1"><Label htmlFor="rx-bind-pharmacy">{t("rxRelay.dlg.bind.pharmacy")} *</Label>
                  <select id="rx-bind-pharmacy" className={selectCls} value={pharmacy} onChange={(e) => { setPharmacy(e.target.value); setConfirmed(false); }} data-testid="rx-bind-pharmacy"><option value="">-</option>{pharmacies.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4" checked={confirmed} disabled={!pharmacy} onChange={(e) => setConfirmed(e.target.checked)} data-testid="rx-bind-confirm" />
                  <span>{t("rxRelay.dlg.bind.confirm", { name: pharmName || "-" })}</span></label>
              </div>)}
            <div className="space-y-1"><Label htmlFor="rx-note">{t("rxRelay.dlg.note")}{action.kind !== "replay" ? " *" : ""}</Label>
              <Textarea id="rx-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} data-testid="rx-note" /><p className="text-xs text-muted-foreground">{t("rxRelay.dlg.noteHint")}</p></div>
            {err && <p role="alert" className="text-sm text-destructive" data-testid="rx-action-error">{errText(err, t)}</p>}
            <DialogFooter><Button variant="outline" onClick={close}>{t("common.cancel")}</Button>
              <Button disabled={!ready} onClick={submit} data-testid="rx-action-confirm">{t(`rxRelay.dlg.${action.kind}.go`)}</Button></DialogFooter>
          </DialogContent>
        </Dialog>)}
    </div>
  );
}
