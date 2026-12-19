import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useQueryClient } from "@tanstack/react-query";
import { rawApi } from "@/api/client";
import { SearchSelect, type SelectItem } from "@/components/SearchSelect";
import { ApiError } from "@/api/errors";
import { useAuth } from "@/auth/AuthProvider";
import { useMarketList } from "@/api/hooks";
import { useOrgOptions, useReleaseCohorts, type OrgOption } from "@/api/flagOptions";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { clearPending, loadPending, savePending, type PendingFlagRequest } from "@/lib/pendingFlagRequest";
import { orgScopeId } from "@/lib/flagForm";

export const sel = "h-11 w-full rounded-xl border border-input bg-card px-3 text-sm disabled:opacity-50";
const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? `${e.code}: ${e.message}` : fallback);

/**
 * Flag changes need a fresh MFA step-up (401 STEP_UP_REQUIRED). The MFA check leaves the page, so the refused request is saved first and the operator
 * gets a "resume" banner after coming back (PendingBanner); the old behaviour (redirect and forget) looked like a silent page refresh that stored nothing.
 */
export function useFlagError() {
  const { t } = useTranslation(); const { stepUp } = useAuth();
  return (e: unknown, replay?: Omit<PendingFlagRequest, "at">) => {
    if (e instanceof ApiError && e.code === "STEP_UP_REQUIRED") {
      if (replay) savePending(replay);
      toast.message(t("flags.stepUp"), { description: replay ? t("flags.form.stepUpSaved") : undefined });
      void stepUp?.("/flags");
      return;
    }
    // the in-page MFA modal already said it: the step was rejected because it was not confirmed with MFA (nothing applied)
    if (e instanceof ApiError && e.code === "STEP_UP_REJECTED") { toast.error(e.message); return; }
    toast.error(errMsg(e, t("states.errorTitle")));
  };
}

export function Field({ id, label, required, hint, children }: { id: string; label: string; required?: boolean; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}{required ? " *" : ""}</Label>
      {children}
      {hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Unsaved-changes guard for a dialog: beforeunload while dirty, and closing a dirty dialog asks first (no double prompt, no lost edits). */
export function useGuardedClose(dirty: boolean, onClose: () => void) {
  useUnsavedGuard(dirty);
  const [asking, setAsking] = useState(false);
  return { asking, requestClose: () => (dirty ? setAsking(true) : onClose()), keepEditing: () => setAsking(false), discard: onClose };
}
export function DiscardPrompt({ guard }: { guard: ReturnType<typeof useGuardedClose> }) {
  const { t } = useTranslation();
  if (!guard.asking) return null;
  return (
    <div role="alertdialog" aria-label={t("flags.form.discardTitle")} className="space-y-2 rounded-xl border border-warning/50 bg-warning-soft p-3 text-sm" data-testid="discard-prompt">
      <p>{t("flags.form.discardBody")}</p>
      <div className="flex gap-2"><Button type="button" size="sm" variant="outline" onClick={guard.keepEditing} data-testid="keep-editing">{t("flags.form.keepEditing")}</Button><Button type="button" size="sm" variant="destructive" onClick={guard.discard} data-testid="discard">{t("flags.form.discard")}</Button></div>
    </div>
  );
}

/** One in-flight submit at a time, even if the button is pressed twice before React re-renders. */
export function useSubmitLock() { const busy = useRef(false); return (pending: boolean, fn: () => void) => { if (busy.current || pending) return; busy.current = true; try { fn(); } finally { setTimeout(() => { busy.current = false; }, 400); } }; }

export function MarketSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const { t, i18n } = useTranslation(); const q = useMarketList();
  if (q.isLoading) return <p role="status" className="text-sm text-muted-foreground">{t("states.loading")}</p>;
  if (q.error) return <p role="alert" className="text-sm text-destructive">{t("flags.form.loadFailed")} <Button type="button" size="sm" variant="outline" onClick={() => void q.refetch()}>{t("states.retry")}</Button></p>;
  const rows = q.data ?? [];
  if (!rows.length) return <p role="status" className="text-sm text-muted-foreground">{t("flags.form.noMarkets")}</p>;
  const name = (c: string) => { try { return new Intl.DisplayNames(i18n.language, { type: "region" }).of(c.toUpperCase()) ?? c; } catch { return c; } };
  return (
    <select id={id} className={sel} value={value} onChange={(e) => onChange(e.target.value)} data-testid={id}>
      {!rows.some((m) => m.code.toUpperCase() === value) && <option value="">{t("flags.form.choose")}</option>}
      {rows.map((m) => <option key={m.code} value={m.code.toUpperCase()}>{`${m.code.toUpperCase()} · ${name(m.code)}${m.live ? "" : ` (${t("flags.form.notLive")})`}`}</option>)}
    </select>
  );
}

export function CohortSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation(); const q = useReleaseCohorts(true);
  if (q.isLoading) return <p role="status" className="text-sm text-muted-foreground">{t("states.loading")}</p>;
  if (q.error) return <p role="alert" className="text-sm text-destructive">{t("flags.form.loadFailed")} <Button type="button" size="sm" variant="outline" onClick={() => void q.refetch()}>{t("states.retry")}</Button></p>;
  const counts = new Map<string, number>();
  for (const r of q.data ?? []) if (r.releaseCohort) counts.set(r.releaseCohort, (counts.get(r.releaseCohort) ?? 0) + 1);
  if (!counts.size) return <p role="status" className="text-sm text-muted-foreground" data-testid="no-cohorts">{t("flags.form.noCohorts")}</p>;
  return (
    <select id={id} className={sel} value={value} onChange={(e) => onChange(e.target.value)} data-testid={id}>
      <option value="">{t("flags.form.choose")}</option>
      {[...counts].sort().map(([c, n]) => <option key={c} value={c}>{`${c} · ${t("flags.form.orgCount", { n })}`}</option>)}
    </select>
  );
}

export interface OrgPick { value: string; label: string }
/** Searchable organisation select: shows the name, stores the id (the product-local id when the flag's product has one). */
export function OrgPicker({ id, flagProduct, value, onChange }: { id: string; flagProduct: string; value: OrgPick | null; onChange: (v: OrgPick | null) => void }) {
  const { t, i18n } = useTranslation(); const [q, setQ] = useState("");
  const orgs = useOrgOptions(q, !value);
  const all: OrgOption[] = orgs.data?.pages.flatMap((p) => p.items) ?? [];
  const items: SelectItem[] = all.map((o) => ({ value: orgScopeId(o, flagProduct), label: i18n.language.startsWith("ar") && o.nameAr ? o.nameAr : o.name, hint: o.market, badge: o.isSynthetic ? t("flags.form.synthetic") : undefined }));
  return (
    <div className="space-y-1">
      <SearchSelect id={id} label={t("flags.form.organisation")} items={items} selected={value ? { value: value.value, label: value.label, hint: value.value } : null}
        onSelect={(it) => onChange(it ? { value: it.value, label: it.label } : null)} onSearch={setQ} loading={orgs.isFetching} error={!!orgs.error} onRetry={() => void orgs.refetch()}
        hasMore={!!orgs.hasNextPage} onMore={() => void orgs.fetchNextPage()} />
      {value ? <p className="text-xs text-muted-foreground" data-testid={`${id}-stored`}>{t("flags.form.storedId")}: <code dir="ltr">{value.value}</code></p> : null}
    </div>
  );
}

/** After the MFA round trip: shows the change that was blocked and replays that exact request on one click (never automatically, never in a loop). */
export function PendingBanner() {
  const { t } = useTranslation(); const qc = useQueryClient(); const onErr = useFlagError();
  const [req, setReq] = useState<PendingFlagRequest | null>(() => loadPending()); const [busy, setBusy] = useState(false);
  if (!req) return null;
  const replay = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await rawApi(req.method, req.path, req.body);
      clearPending(); setReq(null); toast.success(t("flags.form.resumed"));
      for (const k of ["flags", "approvals", "ops"]) void qc.invalidateQueries({ queryKey: [k] });
    } catch (e) {
      if (e instanceof ApiError && e.code === "STEP_UP_REQUIRED") toast.error(t("flags.form.stepUpStillNeeded")); else { onErr(e); clearPending(); setReq(null); }
    } finally { setBusy(false); }
  };
  return (
    <div role="alert" className="mb-4 space-y-2 rounded-xl border-2 border-warning bg-warning-soft p-3 text-sm" data-testid="pending-banner" aria-busy={busy}>
      <p className="font-semibold">{t("flags.form.pendingTitle")}</p>
      <p>{t("flags.form.pendingBody", { summary: req.summary })}</p>
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => void replay()} data-testid="pending-replay">{t("flags.form.pendingReplay")}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { clearPending(); setReq(null); }} data-testid="pending-discard">{t("flags.form.pendingDiscard")}</Button>
      </div>
    </div>
  );
}
