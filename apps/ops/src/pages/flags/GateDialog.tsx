import { useState, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useRevokeGate, type FlagRow } from "@/api/hooks";
import { useGateBoard } from "@/api/home";
import { useAuth } from "@/auth/AuthProvider";
import { useCreateTicket, useRecordGateWithTicket, useTickets, type Ticket } from "@/api/flagOptions";
import { allowedScopes, dateToIso, dateValid, defaultScope, externalRefValid, gateOptions, JUSTIFICATIONS, TICKET_EXPIRY_PRESETS, TICKET_KINDS, ticketExpiry, todayLocal, usableTickets } from "@/lib/flagForm";
import { formatDateTime } from "@/lib/format";
import { GateInfoButton, gateText, type GateRecord } from "./GateInfo";
import { CohortSelect, DiscardPrompt, Field, MarketSelect, OrgPicker, sel, useFlagError, useGuardedClose, useSubmitLock, type OrgPick } from "./shared";

const noEnter = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") e.preventDefault(); };

/** Inline form that creates an internal approval ticket (an auditable record, not a file). The approver is the signed-in principal. */
export function TicketForm({ flag, onCreated, onCancel }: { flag: FlagRow; onCreated: (t: Ticket) => void; onCancel: () => void }) {
  const { t } = useTranslation(); const { user } = useAuth(); const onErr = useFlagError(); const create = useCreateTicket(); const lock = useSubmitLock();
  const scopes = allowedScopes(flag);
  const [kind, setKind] = useState("LAUNCH_GATE"); const [scope, setScope] = useState<string>(defaultScope(flag)); const [mkt, setMkt] = useState("EG"); const [org, setOrg] = useState<OrgPick | null>(null); const [cohort, setCohort] = useState("");
  const [on, setOn] = useState(todayLocal()); const [just, setJust] = useState(""); const [note, setNote] = useState(""); const [ref, setRef] = useState(""); const [exp, setExp] = useState("NONE");
  const scopeId = scope === "MARKET" ? mkt : scope === "ORG" ? org?.value ?? "" : scope === "COHORT" ? cohort : "";
  const ok = !!just && (just !== "OTHER" || !!note.trim()) && dateValid(on) && (scope === "GLOBAL" || !!scopeId) && externalRefValid(ref);
  const save = () => {
    if (!ok) return;
    const payload = { kind, subjectKey: flag.key, scope, ...(scope === "MARKET" ? { market: mkt } : scope !== "GLOBAL" ? { scopeId } : {}), approvedOn: dateToIso(on), justificationCategory: just, justificationNote: note.trim() || undefined, expiresAt: ticketExpiry(exp), externalRef: ref.trim() || undefined };
    lock(create.isPending, () => create.mutate(payload, {
      onSuccess: (tk) => { toast.success(t("flags.gateForm.ticketCreated", { no: tk.ticketNo })); onCreated(tk); }, onError: (er) => onErr(er, { method: "POST", path: "/admin/approvals", body: payload, summary: `${flag.key} · ${t("flags.gateForm.createTicket")}` }),
    }));
  };
  return (
    <fieldset className="space-y-3 rounded-xl border border-input p-3" data-testid="ticket-form" onKeyDown={noEnter} aria-busy={create.isPending}>
      <legend className="px-1 text-sm font-semibold">{t("flags.gateForm.createTicket")}</legend>
      <p className="text-xs text-muted-foreground">{t("flags.gateForm.ticketPurpose")}</p>
      <div className="grid grid-cols-2 gap-3">
        <Field id="tk-kind" label={t("flags.gateForm.kind")} required><select id="tk-kind" className={sel} value={kind} onChange={(e) => setKind(e.target.value)}>{TICKET_KINDS.map((k) => <option key={k} value={k}>{t(`flags.gateForm.kinds.${k}`)}</option>)}</select></Field>
        <Field id="tk-scope" label={t("flags.scope")} required><select id="tk-scope" className={sel} value={scope} onChange={(e) => setScope(e.target.value)}>{scopes.map((s) => <option key={s} value={s}>{t(`flags.form.scopes.${s}`)}</option>)}</select></Field>
      </div>
      {scope === "MARKET" && <Field id="tk-market" label={t("flags.marketCode")} required><MarketSelect id="tk-market" value={mkt} onChange={setMkt} /></Field>}
      {scope === "ORG" && <Field id="tk-org" label={t("flags.form.organisation")} required><OrgPicker id="tk-org" flagProduct={flag.product} value={org} onChange={setOrg} /></Field>}
      {scope === "COHORT" && <Field id="tk-cohort" label={t("flags.form.cohort")} required><CohortSelect id="tk-cohort" value={cohort} onChange={setCohort} /></Field>}
      <div className="grid grid-cols-2 gap-3">
        <Field id="tk-approver" label={t("flags.approver")} required hint={t("flags.gateForm.approverHint")}><Input id="tk-approver" value={user?.name ?? user?.sub ?? ""} readOnly aria-readonly="true" data-testid="tk-approver" /></Field>
        <Field id="tk-on" label={t("flags.approvedOn")} required><Input id="tk-on" type="date" value={on} max={todayLocal()} onChange={(e) => setOn(e.target.value)} required /></Field>
      </div>
      <Field id="tk-just" label={t("flags.gateForm.justification")} required><select id="tk-just" className={sel} value={just} onChange={(e) => setJust(e.target.value)} data-testid="tk-just"><option value="">{t("flags.form.choose")}</option>{JUSTIFICATIONS.map((j) => <option key={j} value={j}>{t(`flags.gateForm.justifications.${j}`)}</option>)}</select></Field>
      <Field id="tk-note" label={just === "OTHER" ? `${t("flags.form.note")} *` : t("flags.form.noteOptional")}><Textarea id="tk-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <Field id="tk-ref" label={t("flags.gateForm.externalRef")} hint={t("flags.gateForm.externalRefHint")}><Input id="tk-ref" value={ref} onChange={(e) => setRef(e.target.value)} dir="ltr" placeholder="https://" aria-invalid={!externalRefValid(ref)} /></Field>
      <Field id="tk-exp" label={t("flags.gateForm.ticketExpiry")}><select id="tk-exp" className={sel} value={exp} onChange={(e) => setExp(e.target.value)}>{TICKET_EXPIRY_PRESETS.map((p) => <option key={p} value={p}>{t(`flags.gateForm.expiry.${p}`)}</option>)}</select></Field>
      <div className="flex justify-end gap-2"><Button type="button" variant="outline" size="sm" onClick={onCancel}>{t("common.cancel")}</Button><Button type="button" size="sm" disabled={!ok || create.isPending} onClick={save} data-testid="ticket-create">{t("flags.gateForm.createTicketAction")}</Button></div>
    </fieldset>
  );
}

export function GateDialog({ flag, onClose }: { flag: FlagRow | null; onClose: () => void }) {
  if (!flag) return null;
  return <GateForm flag={flag} onClose={onClose} />;
}

function GateForm({ flag, onClose }: { flag: FlagRow; onClose: () => void }) {
  const onErr = useFlagError(); const { t, i18n } = useTranslation(); const lock = useSubmitLock();
  const rec = useRecordGateWithTicket(); const rev = useRevokeGate(); const board = useGateBoard(); const tickets = useTickets({ flag: flag.key, status: "APPROVED" });
  const options = gateOptions(flag, board.data?.gates ?? []);
  const [gateId, setGateId] = useState<string>(""); const [ticketId, setTicketId] = useState(""); const [creating, setCreating] = useState(false);
  const gid = gateId || options.find((o) => o.missing)?.id || options[0]?.id || "";
  const usable = usableTickets(tickets.data ?? [], flag);
  const chosen = usable.find((x) => x.id === ticketId);
  const guard = useGuardedClose(!!gateId || !!ticketId || creating, onClose);
  const ok = !!gid && !!chosen;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ok || !chosen) return;
    const body = { gateId: gid, approver: chosen.approverName, approvedOn: chosen.approvedOn, approvalTicketId: chosen.id };
    lock(rec.isPending, () => rec.mutate({ key: flag.key, ...body }, { onSuccess: () => { toast.success(t("flags.gateRecorded")); onClose(); }, onError: (er) => onErr(er, { method: "PUT", path: `/admin/flags/${encodeURIComponent(flag.key)}/gate`, body, summary: `${flag.key} · ${gid} · ${chosen.ticketNo}` }) }));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && guard.requestClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="gate-dialog">
        <form onSubmit={submit} className="space-y-4" aria-busy={rec.isPending}>
          <DialogHeader><DialogTitle>{t("flags.gateTitle")} <code className="text-sm">{flag.key}</code></DialogTitle><DialogDescription>{t("flags.gateHint")}{flag.gateHint ? ` — ${flag.gateHint}` : ""}</DialogDescription></DialogHeader>
          <p className="rounded-xl bg-muted/40 p-3 text-xs" data-testid="gate-scope-note">{t("flags.form.gatePerFlag")} {t("flags.gateForm.gateNotScope")}</p>
          {flag.gate && <p className="rounded-lg bg-success-soft p-3 text-sm text-success">{t("flags.gateCurrent", { id: flag.gate.gateId, approver: flag.gate.approver })}</p>}
          <Field id="g-id" label={t("flags.gateId")} required hint={flag.gateIds.length ? t("flags.gateForm.gateRequired") : t("flags.gateForm.gateAny")}>
            {board.isLoading && !flag.gateIds.length ? <p role="status" className="text-sm text-muted-foreground">{t("states.loading")}</p> : board.error && !flag.gateIds.length ? <p role="alert" className="text-sm text-destructive">{t("flags.form.loadFailed")} <Button type="button" size="sm" variant="outline" onClick={() => void board.refetch()}>{t("states.retry")}</Button></p> : (
              <div className="flex items-center gap-1">
                <select id="g-id" className={`${sel} flex-1`} value={gid} onChange={(e) => setGateId(e.target.value)} data-testid="g-id">
                  {options.length === 0 && <option value="">{t("flags.gateForm.noGates")}</option>}
                  {options.map((o) => { const nm = o.gate ? gateText(o.gate as GateRecord, i18n.language).name : ""; const label = nm && nm !== o.id ? `${o.id} · ${nm}` : o.id; return <option key={o.id} value={o.id}>{o.missing ? `${label} · ${t("flags.gateMissing")}` : label}</option>; })}
                </select>
                {options.find((o) => o.id === gid)?.gate && <GateInfoButton gate={options.find((o) => o.id === gid)!.gate as GateRecord} />}
              </div>)}
          </Field>
          <Field id="g-ticket" label={t("flags.gateForm.ticket")} required hint={t("flags.gateForm.ticketHelper")}>
            {tickets.isLoading ? <p role="status" className="text-sm text-muted-foreground">{t("states.loading")}</p> : tickets.error ? <p role="alert" className="text-sm text-destructive">{t("flags.form.loadFailed")} <Button type="button" size="sm" variant="outline" onClick={() => void tickets.refetch()}>{t("states.retry")}</Button></p> : (
              <select id="g-ticket" className={sel} value={ticketId} onChange={(e) => setTicketId(e.target.value)} data-testid="g-ticket" aria-describedby="g-ticket-hint">
                <option value="">{usable.length ? t("flags.form.choose") : t("flags.gateForm.noTickets")}</option>
                {usable.map((x) => <option key={x.id} value={x.id}>{`${x.ticketNo} · ${x.scope}${x.scopeId ? `:${x.scopeId}` : ""} · ${x.approverName} · ${formatDateTime(x.approvedOn, i18n.language)}`}</option>)}
              </select>)}
          </Field>
          {!tickets.isLoading && !tickets.error && usable.length === 0 && !creating && <p role="note" className="text-sm text-warning" data-testid="no-tickets-hint">{t("flags.gateForm.noTicketsHint")}</p>}
          {chosen && <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-xl border border-input p-3 text-xs" data-testid="ticket-summary"><dt>{t("flags.approver")}</dt><dd>{chosen.approverName}</dd><dt>{t("flags.approvedOn")}</dt><dd>{formatDateTime(chosen.approvedOn, i18n.language)}</dd><dt>{t("flags.scope")}</dt><dd>{chosen.scope}{chosen.scopeId ? `:${chosen.scopeId}` : ""}</dd><dt>{t("flags.gateForm.justification")}</dt><dd>{t(`flags.gateForm.justifications.${chosen.justificationCategory}`, { defaultValue: chosen.justificationCategory })}</dd></dl>}
          {!creating ? <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)} data-testid="ticket-open">{t("flags.gateForm.createTicket")}</Button>
            : <TicketForm flag={flag} onCancel={() => setCreating(false)} onCreated={(tk) => { setCreating(false); setTicketId(tk.id); }} />}
          <DiscardPrompt guard={guard} />
          <DialogFooter>
            {flag.gate && <Button type="button" variant="outline" disabled={rev.isPending} onClick={() => rev.mutate({ key: flag.key, reason: "revoked from console" }, { onSuccess: onClose, onError: (er) => onErr(er, { method: "POST", path: `/admin/flags/${encodeURIComponent(flag.key)}/gate/revoke`, body: { reason: "revoked from console" }, summary: `${flag.key} · ${t("flags.gateRevoke")}` }) })}>{t("flags.gateRevoke")}</Button>}
            <Button type="button" variant="outline" onClick={guard.requestClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!ok || rec.isPending} data-testid="gate-submit">{t("flags.gateRecord")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
