import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useSetFlag, type FlagRow } from "@/api/hooks";
import { useTickets } from "@/api/flagOptions";
import { allowedScopes, buildReason, defaultScope, EXPIRY_PRESETS, needsBroadConfirmation, reasonValid, REASON_PRESETS, resolvePreset, START_PRESETS, ticketValid, windowValid } from "@/lib/flagForm";
import { CohortSelect, DiscardPrompt, Field, MarketSelect, OrgPicker, sel, useFlagError, useGuardedClose, useSubmitLock, type OrgPick } from "./shared";

/** What a flag is doing right now: shown next to the controls so the operator sees the effect before changing anything. */
export function EffectiveState({ flag, market, scope, scopeId }: { flag: FlagRow; market: string; scope: string; scopeId: string }) {
  const { t } = useTranslation();
  const own = flag.overrides.find((o) => o.scope === scope && (scope === "GLOBAL" || (o.scopeId ?? "").toLowerCase() === scopeId.toLowerCase()));
  return (
    <div className="space-y-1 rounded-xl border border-input bg-muted/40 p-3 text-sm" role="status" data-testid="effective-state">
      <p className="font-medium">{t("flags.form.effectiveNow")}</p>
      <p className="flex flex-wrap items-center gap-2">
        <span>{t("flags.effectiveGlobal")}: <Badge variant={flag.effective.global ? "success" : "destructive"}>{flag.effective.global ? "ON" : "OFF"}</Badge></span>
        <span>{t("flags.effectiveMarket", { market })}: <Badge variant={flag.state === "ON" ? "success" : flag.state === "OFF" ? "destructive" : "warning"}>{flag.state === "ON_AWAITING_GATE" ? t("flags.onAwaitingGate") : flag.state}</Badge></span>
      </p>
      {flag.launchLocked && flag.missingGates.length > 0 && <p className="text-xs text-warning" data-testid="effective-gates">{t("flags.form.gatesMissing", { gates: flag.missingGates.join(", ") })}</p>}
      <p className="text-xs text-muted-foreground" data-testid="effective-override">{own ? t("flags.form.hasOverride", { scope: `${own.scope}${own.scopeId ? `:${own.scopeId}` : ""}`, ticket: own.ticket ?? "—" }) : t("flags.form.noOverride")}</p>
    </div>
  );
}

export function ToggleDialog({ flag, market, onClose }: { flag: FlagRow | null; market: string; onClose: () => void }) {
  if (!flag) return null;
  return <ToggleForm flag={flag} market={market} onClose={onClose} />;
}

function ToggleForm({ flag, market, onClose }: { flag: FlagRow; market: string; onClose: () => void }) {
  const onErr = useFlagError(); const { t } = useTranslation(); const set = useSetFlag(); const lock = useSubmitLock();
  const scopes = allowedScopes(flag); const init = defaultScope(flag);
  const [scope, setScope] = useState<string>(init); const [mkt, setMkt] = useState(market.toUpperCase()); const [org, setOrg] = useState<OrgPick | null>(null); const [cohort, setCohort] = useState("");
  const [value, setValue] = useState<"ON" | "OFF">("OFF");
  const [preset, setPreset] = useState(""); const [note, setNote] = useState("");
  const [ticketSel, setTicketSel] = useState(""); const [ticketText, setTicketText] = useState("");
  const [expPreset, setExpPreset] = useState("NONE"); const [expCustom, setExpCustom] = useState(""); const [stPreset, setStPreset] = useState("NOW"); const [stCustom, setStCustom] = useState("");
  const [emergency, setEmergency] = useState(false); const [confirmBroad, setConfirmBroad] = useState(false);
  const tickets = useTickets({ flag: flag.key, status: "APPROVED" });
  const dirty = scope !== init || mkt !== market.toUpperCase() || !!org || !!cohort || value !== "OFF" || !!preset || !!note || !!ticketSel || !!ticketText || expPreset !== "NONE" || stPreset !== "NOW" || emergency || confirmBroad;
  const guard = useGuardedClose(dirty, onClose);

  const broad = needsBroadConfirmation(flag, scope);
  const scopeId = scope === "MARKET" ? mkt : scope === "ORG" ? org?.value ?? "" : scope === "COHORT" ? cohort : "";
  const ticket = ticketSel && ticketSel !== "OTHER" ? ticketSel : ticketText.trim();
  const expiresAt = resolvePreset(expPreset, expCustom); const startsAt = resolvePreset(stPreset, stCustom);
  const twoPerson = value === "OFF" && flag.moneyPath && scope !== "ORG";
  const ok = reasonValid(preset, note) && ticketValid(ticket) && (scope === "GLOBAL" || !!scopeId) && windowValid(expiresAt, startsAt) && (!broad || confirmBroad) && (expPreset !== "CUSTOM" || !!expCustom) && (stPreset !== "CUSTOM" || !!stCustom);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    const body = { scope: scope as "GLOBAL", ...(scope !== "GLOBAL" ? { scopeId } : {}), value, reason: buildReason(preset, note), ticket, expiresAt, startsAt, ...(twoPerson && emergency ? { emergency: true } : {}) };
    lock(set.isPending, () => set.mutate({ key: flag.key, body }, {
      onSuccess: (r) => { toast.success(r.status === "PENDING_APPROVAL" ? t("flags.pendingApproval") : t("flags.applied")); onClose(); },
      onError: (er) => onErr(er, { method: "PUT", path: `/admin/flags/${encodeURIComponent(flag.key)}/values`, body, summary: `${flag.key} → ${value} (${scope}${scopeId ? `:${scopeId}` : ""})` }),
    }));
  };
  const reachNote = scope === "GLOBAL" ? t("flags.form.reachGlobal") : scope === "MARKET" ? t("flags.form.reachMarket", { market: mkt }) : scope === "ORG" ? t("flags.form.reachOrg") : t("flags.form.reachCohort");

  return (
    <Dialog open onOpenChange={(o) => !o && guard.requestClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="toggle-dialog">
        <form onSubmit={submit} className="space-y-4" aria-busy={set.isPending}>
          <DialogHeader><DialogTitle>{t("flags.toggleTitle")} <code className="text-sm">{flag.key}</code></DialogTitle><DialogDescription>{flag.whenOff}</DialogDescription></DialogHeader>
          <EffectiveState flag={flag} market={mkt} scope={scope} scopeId={scopeId} />
          <div className="grid grid-cols-2 gap-3">
            <Field id="tg-value" label={t("flags.value")} required><select id="tg-value" className={sel} value={value} onChange={(e) => setValue(e.target.value as "ON" | "OFF")}><option value="OFF">OFF</option><option value="ON">ON ({t("flags.clearOverride")})</option></select></Field>
            <Field id="tg-scope" label={t("flags.scope")} required><select id="tg-scope" className={sel} value={scope} onChange={(e) => { setScope(e.target.value); setConfirmBroad(false); }}>{scopes.map((s) => <option key={s} value={s}>{t(`flags.form.scopes.${s}`)}</option>)}</select></Field>
          </div>
          <p className="text-xs text-muted-foreground" data-testid="scope-explain">{t("flags.form.gatePerFlag")} {reachNote}</p>
          {scope === "MARKET" && <Field id="tg-market" label={t("flags.marketCode")} required><MarketSelect id="tg-market" value={mkt} onChange={setMkt} /></Field>}
          {scope === "ORG" && <Field id="tg-org" label={t("flags.form.organisation")} required><OrgPicker id="tg-org" flagProduct={flag.product} value={org} onChange={setOrg} /></Field>}
          {scope === "COHORT" && <Field id="tg-cohort" label={t("flags.form.cohort")} required><CohortSelect id="tg-cohort" value={cohort} onChange={setCohort} /></Field>}
          {broad && (
            <div role="alert" className="space-y-2 rounded-xl border-2 border-destructive bg-destructive/10 p-3 text-sm" data-testid="broad-warning">
              <p className="flex items-start gap-2 font-semibold text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("flags.form.broadWarning", { scope: t(`flags.form.scopes.${scope}`) })}</p>
              <label className="flex min-h-11 items-center gap-3"><Checkbox checked={confirmBroad} onCheckedChange={(c) => setConfirmBroad(c === true)} data-testid="confirm-broad" aria-label={t("flags.form.broadConfirm")} /><span>{t("flags.form.broadConfirm")}</span></label>
            </div>
          )}
          <Field id="tg-reason" label={t("flags.reason")} required>
            <select id="tg-reason" className={sel} value={preset} onChange={(e) => setPreset(e.target.value)} data-testid="tg-reason">
              <option value="">{t("flags.form.choose")}</option>{REASON_PRESETS.map((r) => <option key={r} value={r}>{t(`flags.form.reasons.${r}`)}</option>)}
            </select>
          </Field>
          <Field id="tg-note" label={preset === "OTHER" ? `${t("flags.form.note")} *` : t("flags.form.noteOptional")}><Textarea id="tg-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={450} rows={2} /></Field>
          <Field id="tg-ticket" label={t("flags.ticket")} required hint={t("flags.form.ticketHint")}>
            <select id="tg-ticket" className={sel} value={ticketSel} onChange={(e) => setTicketSel(e.target.value)} data-testid="tg-ticket">
              <option value="">{t("flags.form.choose")}</option>
              {(tickets.data ?? []).map((x) => <option key={x.id} value={x.ticketNo}>{`${x.ticketNo} · ${x.scope}`}</option>)}
              <option value="OTHER">{t("flags.form.otherTicket")}</option>
            </select>
          </Field>
          {ticketSel === "OTHER" && <Field id="tg-ticket-text" label={t("flags.form.ticketRef")} required hint={t("flags.form.ticketExample")}><Input id="tg-ticket-text" value={ticketText} onChange={(e) => setTicketText(e.target.value)} dir="ltr" placeholder="OPS-123" aria-invalid={!!ticketText && !ticketValid(ticketText)} /></Field>}
          <div className="grid grid-cols-2 gap-3">
            <Field id="tg-exp" label={t("flags.expiry")}>
              <select id="tg-exp" className={sel} value={expPreset} onChange={(e) => setExpPreset(e.target.value)}>{EXPIRY_PRESETS.map((p) => <option key={p} value={p}>{t(`flags.form.expiry.${p}`)}</option>)}</select>
              {expPreset === "CUSTOM" && <Input id="tg-exp-custom" type="datetime-local" aria-label={t("flags.expiry")} value={expCustom} onChange={(e) => setExpCustom(e.target.value)} />}
            </Field>
            <Field id="tg-start" label={t("flags.schedule")}>
              <select id="tg-start" className={sel} value={stPreset} onChange={(e) => setStPreset(e.target.value)}>{START_PRESETS.map((p) => <option key={p} value={p}>{t(`flags.form.start.${p}`)}</option>)}</select>
              {stPreset === "CUSTOM" && <Input id="tg-start-custom" type="datetime-local" aria-label={t("flags.schedule")} value={stCustom} onChange={(e) => setStCustom(e.target.value)} />}
            </Field>
          </div>
          {!windowValid(expiresAt, startsAt) && <p role="alert" className="text-sm text-destructive">{t("flags.form.windowInvalid")}</p>}
          {twoPerson && (
            <div className="space-y-2 rounded-xl border border-warning/50 bg-warning-soft p-3 text-sm" role="note" data-testid="two-person-note">
              <p>{t("flags.twoPersonNote")}</p>
              <label className="flex min-h-11 items-center gap-3"><Checkbox checked={emergency} onCheckedChange={(c) => setEmergency(c === true)} data-testid="emergency" aria-label={t("flags.emergency")} /><span>{t("flags.emergency")}</span></label>
            </div>
          )}
          <DiscardPrompt guard={guard} />
          <DialogFooter><Button type="button" variant="outline" onClick={guard.requestClose}>{t("common.cancel")}</Button><Button type="submit" disabled={set.isPending || !ok} data-testid="toggle-submit">{twoPerson && !emergency ? t("flags.requestApproval") : t("flags.apply")}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
