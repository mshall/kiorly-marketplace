import { useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Download, History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CardSkeleton, ErrorState } from "@/components/states";
import { DataTable } from "@/components/DataTable";
import { useAuth } from "@/auth/AuthProvider";
import { useFlags } from "@/api/hooks";
import { downloadApprovalsCsv, useActorNames, useRevokeTicket, useTicketAudit, useTickets, type Ticket, type TicketFilters } from "@/api/flagOptions";
import { buildReason, reasonValid, REASON_PRESETS } from "@/lib/flagForm";
import { formatDateTime } from "@/lib/format";
import { ActorLabel } from "@/components/ActorLabel";
import { DiscardPrompt, Field, sel, useFlagError, useGuardedClose, useSubmitLock } from "./shared";

const STATUSES = ["APPROVED", "REVOKED", "EXPIRED"] as const;

function RevokeDialog({ ticket, onClose }: { ticket: Ticket; onClose: () => void }) {
  const { t } = useTranslation(); const onErr = useFlagError(); const rev = useRevokeTicket(); const lock = useSubmitLock();
  const [preset, setPreset] = useState(""); const [note, setNote] = useState("");
  const guard = useGuardedClose(!!preset || !!note, onClose);
  const submit = (e: FormEvent) => { e.preventDefault(); if (!reasonValid(preset, note)) return; const reason = buildReason(preset, note); lock(rev.isPending, () => rev.mutate({ id: ticket.id, reason }, { onSuccess: () => { toast.success(t("flags.tickets.revoked", { no: ticket.ticketNo })); onClose(); }, onError: (er) => onErr(er, { method: "POST", path: `/admin/approvals/${ticket.id}/revoke`, body: { reason }, summary: t("flags.tickets.revokeTitle", { no: ticket.ticketNo }) }) })); };
  return (
    <Dialog open onOpenChange={(o) => !o && guard.requestClose()}>
      <DialogContent data-testid="revoke-dialog">
        <form onSubmit={submit} className="space-y-4" aria-busy={rev.isPending}>
          <DialogHeader><DialogTitle>{t("flags.tickets.revokeTitle", { no: ticket.ticketNo })}</DialogTitle><DialogDescription>{t("flags.tickets.revokeHint")}</DialogDescription></DialogHeader>
          <Field id="rv-reason" label={t("flags.reason")} required><select id="rv-reason" className={sel} value={preset} onChange={(e) => setPreset(e.target.value)} data-testid="rv-reason"><option value="">{t("flags.form.choose")}</option>{REASON_PRESETS.map((r) => <option key={r} value={r}>{t(`flags.form.reasons.${r}`)}</option>)}</select></Field>
          <Field id="rv-note" label={preset === "OTHER" ? `${t("flags.form.note")} *` : t("flags.form.noteOptional")}><Textarea id="rv-note" rows={2} maxLength={450} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <DiscardPrompt guard={guard} />
          <DialogFooter><Button type="button" variant="outline" onClick={guard.requestClose}>{t("common.cancel")}</Button><Button type="submit" variant="destructive" disabled={rev.isPending || !reasonValid(preset, note)} data-testid="revoke-submit">{t("flags.tickets.revoke")}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ ticket, onClose }: { ticket: Ticket; onClose: () => void }) {
  const { t, i18n } = useTranslation(); const a = useTicketAudit(ticket.id);
  const names = useActorNames((a.data ?? []).map((r) => r.actor));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="history-dialog">
        <DialogHeader><DialogTitle>{t("flags.tickets.historyTitle", { no: ticket.ticketNo })}</DialogTitle><DialogDescription>{ticket.justificationNote || t("flags.tickets.noNote")}</DialogDescription></DialogHeader>
        {a.isLoading ? <CardSkeleton rows={1} /> : a.error ? <ErrorState error={a.error} onRetry={() => void a.refetch()} /> : (
          <ul className="space-y-2 text-sm">{(a.data ?? []).map((r) => <li key={r.id}><b>{r.event}</b> · <ActorLabel id={r.actor} names={names} stacked={false} /> · {formatDateTime(r.createdAt, i18n.language)}<p className="text-xs text-muted-foreground">{r.detail}</p></li>)}</ul>)}
        {ticket.externalRef && <p className="text-xs" dir="ltr">{t("flags.gateForm.externalRef")}: {ticket.externalRef}</p>}
      </DialogContent>
    </Dialog>
  );
}

export function TicketsTab({ canAct }: { canAct: boolean }) {
  const { t, i18n } = useTranslation(); const { user } = useAuth();
  const [f, setF] = useState<TicketFilters>({});
  const set = (k: keyof TicketFilters, v: string) => setF((p) => ({ ...p, [k]: v || undefined }));
  const list = useTickets(f);
  const names = useActorNames((list.data ?? []).flatMap((x) => [x.approverSub, x.requestedBy, x.revokedBy])); const all = useTickets({}); const flags = useFlags("EG", "");
  const [revoke, setRevoke] = useState<Ticket | null>(null); const [hist, setHist] = useState<Ticket | null>(null);
  const approvers = useMemo(() => [...new Map((all.data ?? []).map((x) => [x.approverSub, x.approverName])).entries()], [all.data]);
  const flagKeys = useMemo(() => (flags.data ?? []).filter((x) => x.launchLocked).map((x) => x.key).sort(), [flags.data]);
  const variant = (s: string) => (s === "APPROVED" ? "success" : s === "REVOKED" ? "destructive" : "warning");
  return (
    <div className="space-y-4" data-testid="tickets-tab">
      <p className="text-sm text-muted-foreground">{t("flags.tickets.hint")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field id="tf-flag" label={t("flags.key")}><select id="tf-flag" className={`${sel} w-64`} value={f.flag ?? ""} onChange={(e) => set("flag", e.target.value)}><option value="">{t("common.all")}</option>{flagKeys.map((k) => <option key={k} value={k}>{k}</option>)}</select></Field>
        <Field id="tf-status" label={t("flags.state")}><select id="tf-status" className={`${sel} w-40`} value={f.status ?? ""} onChange={(e) => set("status", e.target.value)}><option value="">{t("common.all")}</option>{STATUSES.map((s) => <option key={s} value={s}>{t(`flags.tickets.status.${s}`)}</option>)}</select></Field>
        <Field id="tf-approver" label={t("flags.approver")}><select id="tf-approver" className={`${sel} w-48`} value={f.approver ?? ""} onChange={(e) => set("approver", e.target.value)}><option value="">{t("common.all")}</option>{approvers.map(([sub, name]) => <option key={sub} value={sub}>{name}</option>)}</select></Field>
        <Field id="tf-from" label={t("flags.tickets.from")}><Input id="tf-from" type="date" value={f.from ?? ""} onChange={(e) => set("from", e.target.value)} className="w-44" /></Field>
        <Field id="tf-to" label={t("flags.tickets.to")}><Input id="tf-to" type="date" value={f.to ?? ""} onChange={(e) => set("to", e.target.value)} className="w-44" /></Field>
        <Button variant="outline" onClick={() => void downloadApprovalsCsv(user?.token ?? null, f).catch(() => toast.error(t("states.errorTitle")))} data-testid="export-tickets"><Download aria-hidden="true" />{t("flags.exportCsv")}</Button>
      </div>
      {list.isLoading ? <CardSkeleton rows={1} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : (
        <DataTable caption={t("flags.tickets.title")} rows={list.data ?? []} rowKey={(x) => x.id} empty={t("flags.tickets.empty")} columns={[
          { key: "n", header: t("flags.tickets.no"), cell: (x) => <b data-testid={`ticket-${x.ticketNo}`}>{x.ticketNo}</b> },
          { key: "k", header: t("flags.key"), cell: (x) => <div><code className="text-xs" dir="ltr">{x.subjectKey}</code><p className="text-xs text-muted-foreground">{x.kind} · {x.scope}{x.scopeId ? `:${x.scopeId}` : ""}</p></div> },
          { key: "s", header: t("flags.state"), cell: (x) => <Badge variant={variant(x.status)}>{t(`flags.tickets.status.${x.status}`, { defaultValue: x.status })}</Badge> },
          { key: "a", header: t("flags.approver"), cell: (x) => <div className="text-xs"><ActorLabel id={x.approverSub} names={names} /><br />{formatDateTime(x.approvedOn, i18n.language)}</div> },
          { key: "j", header: t("flags.gateForm.justification"), cell: (x) => <span className="text-xs">{t(`flags.gateForm.justifications.${x.justificationCategory}`, { defaultValue: x.justificationCategory })}</span> },
          { key: "e", header: t("flags.tickets.expires"), cell: (x) => (x.expiresAt ? formatDateTime(x.expiresAt, i18n.language) : "—") },
          { key: "x", header: "", cell: (x) => <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => setHist(x)} aria-label={t("flags.tickets.historyTitle", { no: x.ticketNo })}><History aria-hidden="true" />{t("flags.tickets.history")}</Button>{x.status === "APPROVED" && <Button size="sm" variant="outline" disabled={!canAct} onClick={() => setRevoke(x)} data-testid={`revoke-${x.ticketNo}`}>{t("flags.tickets.revoke")}</Button>}</div> },
        ]} />
      )}
      {revoke && <RevokeDialog ticket={revoke} onClose={() => setRevoke(null)} />}
      {hist && <HistoryDialog ticket={hist} onClose={() => setHist(null)} />}
    </div>
  );
}
