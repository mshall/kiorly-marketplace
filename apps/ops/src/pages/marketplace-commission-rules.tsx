import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { rawApi } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CardSkeleton, ErrorState } from "@/components/states";
import { formatBps, formatMinor } from "@/lib/format";

type Caps = { readMarketplace?: boolean; proposeMarketplace?: boolean; approveMarketplace?: boolean; read?: boolean };
type Rule = {
  ruleKey: string; service: string; bookingSource: string; visitKind: string; scope: string; scopeRef: string | null;
  status: string; version: number; percentBps: number; capMinor: number | null; requiresPackageCap: boolean;
  eligibilityNote: string; effectiveFrom: string; editHint: string; proposedBy: string; id?: string;
  history: Array<{ id: string; version: number; status: string; percentBps: number; capMinor: number | null; proposedBy: string; decidedBy: string | null }>;
};
type List = { market: string; note: string; editorPath: string; rules: Rule[] };

const B = "/admin/commissions/marketplace";
const SERVICES = ["CLINIC_IN_PERSON", "DENTAL_IN_PERSON", "ONLINE_CONSULTATION", "LAB_RADIOLOGY", "HOME_NURSING", "PHARMACY_MEDICATION"] as const;
const selectCls = "h-11 w-full rounded-xl border border-input bg-card px-3 text-sm";

/** Ops → Commissions → Marketplace: Egypt service commission drafts (independent of COM-2 rates and Kiorly subscription prices). */
export function MarketplaceRulesTab({ caps }: { caps: Caps }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const canRead = !!(caps.readMarketplace || caps.read || caps.proposeMarketplace);
  const list = useQuery({ queryKey: ["mx", "rules"], queryFn: () => rawApi<List>("GET", B), enabled: canRead });
  const [selected, setSelected] = useState<string | null>(null);
  const [pct, setPct] = useState(""); const [cap, setCap] = useState(""); const [note, setNote] = useState("");
  const [previewIn, setPreviewIn] = useState({ service: "CLINIC_IN_PERSON", amount: "600", known: false, source: "KIORLY_MARKETPLACE" });
  const [previewOut, setPreviewOut] = useState<{ commissionMinor: number; reason: string } | null>(null);

  const rule = useMemo(() => list.data?.rules.find((r) => r.ruleKey === selected) ?? null, [list.data, selected]);
  const latestId = rule?.id ?? rule?.history?.[0]?.id;

  const save = useMutation({
    mutationFn: () => rawApi("POST", `${B}/drafts`, {
      market: "EG", service: rule!.service, bookingSource: rule!.bookingSource, visitKind: rule!.visitKind,
      scope: rule!.scope, scopeRef: rule!.scopeRef, ruleKey: rule!.ruleKey,
      percentBps: Math.round(Number(pct) * 100), capMinor: cap.trim() === "" ? null : Math.round(Number(cap) * 100),
      requiresPackageCap: rule!.requiresPackageCap, eligibilityNote: note || rule!.eligibilityNote,
    }),
    onSuccess: () => { toast.success(t("commissions.marketplace.saved")); void qc.invalidateQueries({ queryKey: ["mx"] }); },
    onError: () => toast.error(t("commissions.toast.error")),
  });
  const submit = useMutation({
    mutationFn: (id: string) => rawApi("POST", `${B}/${id}/submit`),
    onSuccess: () => { toast.success(t("commissions.marketplace.submitted")); void qc.invalidateQueries({ queryKey: ["mx"] }); },
    onError: () => toast.error(t("commissions.toast.error")),
  });
  const decide = useMutation({
    mutationFn: (p: { id: string; approve: boolean }) => rawApi("POST", `${B}/${p.id}/decide`, { approve: p.approve }),
    onSuccess: () => { toast.success(t("commissions.marketplace.decided")); void qc.invalidateQueries({ queryKey: ["mx"] }); },
    onError: () => toast.error(t("commissions.toast.error")),
  });
  const preview = useMutation({
    mutationFn: () => rawApi<{ commissionMinor: number; reason: string }>("POST", `${B}/preview`, {
      market: "EG", service: previewIn.service, bookingSource: previewIn.source,
      patientKnownToFacility: previewIn.known, collectedServiceMinor: Math.round(Number(previewIn.amount) * 100), event: "COMPLETED_PAID",
    }),
    onSuccess: (r) => setPreviewOut(r),
    onError: () => toast.error(t("commissions.toast.error")),
  });

  if (!canRead) return <div role="alert" className="rounded-xl border p-4" data-testid="mx-no-access">{t("commissions.marketplace.noAccess")}</div>;
  if (list.isLoading) return <CardSkeleton rows={4} />;
  if (list.error) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;

  return (
    <div className="grid gap-4" data-testid="mx-rules">
      <p className="text-sm text-muted-foreground" data-testid="mx-note">{list.data?.note}</p>
      <p className="text-xs text-muted-foreground">{t("commissions.marketplace.editPath")}: <code dir="ltr">{list.data?.editorPath}</code></p>
      <div className="grid gap-2">
        {(list.data?.rules ?? []).map((r) => (
          <button key={r.ruleKey} type="button" data-testid={`mx-row-${r.ruleKey}`}
            onClick={() => { setSelected(r.ruleKey); setPct(String((r.percentBps ?? 0) / 100)); setCap(r.capMinor == null ? "" : String(r.capMinor / 100)); setNote(r.eligibilityNote); }}
            className={`rounded-xl border p-3 text-start ${selected === r.ruleKey ? "border-primary bg-primary/5" : "bg-card"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{r.service}</span>
              <Badge variant={r.status === "ACTIVE" ? "success" : r.status === "DRAFT" || r.status === "PENDING" ? "warning" : "secondary"}>{r.status}</Badge>
              <span className="text-xs text-muted-foreground" dir="ltr">v{r.version}</span>
            </div>
            <div className="mt-1 text-sm">{formatBps(r.percentBps, i18n.language)}{r.capMinor != null ? ` · max ${formatMinor(r.capMinor, i18n.language)}` : ""} · {r.bookingSource} · {r.visitKind}</div>
            <div className="mt-1 text-xs text-muted-foreground">{r.eligibilityNote}</div>
            <div className="mt-1 text-xs" dir="ltr">{r.editHint}</div>
          </button>
        ))}
      </div>

      {rule && (
        <div className="rounded-xl border bg-card p-4" data-testid="mx-editor">
          <h3 className="font-semibold">{t("commissions.marketplace.editor")}: {rule.ruleKey}</h3>
          {caps.proposeMarketplace && (rule.status === "DRAFT" || rule.history.some((h) => h.status === "DRAFT")) && (
            <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
              <label className="grid gap-1 text-sm">{t("commissions.rates.form.pct")}<Input dir="ltr" type="number" step="0.01" min="0" max="100" value={pct} onChange={(e) => setPct(e.target.value)} data-testid="mx-pct" /></label>
              <label className="grid gap-1 text-sm">{t("commissions.rates.form.max")}<Input dir="ltr" type="number" step="0.01" min="0" value={cap} onChange={(e) => setCap(e.target.value)} data-testid="mx-cap" /></label>
              <label className="grid gap-1 text-sm sm:col-span-2">{t("commissions.marketplace.eligibility")}<Input value={note} onChange={(e) => setNote(e.target.value)} data-testid="mx-note-input" /></label>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button type="submit" disabled={save.isPending} data-testid="mx-save">{t("commissions.marketplace.saveDraft")}</Button>
                {latestId && rule.status === "DRAFT" && <Button type="button" variant="outline" disabled={submit.isPending} onClick={() => submit.mutate(latestId)} data-testid="mx-submit">{t("commissions.marketplace.submit")}</Button>}
              </div>
            </form>
          )}
          {caps.approveMarketplace && rule.status === "PENDING" && latestId && (
            <div className="mt-3 flex gap-2">
              <Button data-testid="mx-approve" onClick={() => decide.mutate({ id: latestId, approve: true })}>{t("commissions.marketplace.approve")}</Button>
              <Button disabled={decide.isPending} variant="outline" data-testid="mx-reject" onClick={() => decide.mutate({ id: latestId, approve: false })}>{t("commissions.marketplace.reject")}</Button>
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{t("commissions.marketplace.publishGate")}</p>
        </div>
      )}

      <div className="rounded-xl border bg-card p-4" data-testid="mx-preview">
        <h3 className="font-semibold">{t("commissions.marketplace.preview")}</h3>
        <p className="text-xs text-muted-foreground">{t("commissions.marketplace.previewHint")}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="grid gap-1 text-sm">{t("commissions.marketplace.service")}
            <select className={selectCls} value={previewIn.service} onChange={(e) => setPreviewIn({ ...previewIn, service: e.target.value })} data-testid="mx-prev-service">
              {SERVICES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t("commissions.marketplace.amount")}
            <Input dir="ltr" type="number" value={previewIn.amount} onChange={(e) => setPreviewIn({ ...previewIn, amount: e.target.value })} data-testid="mx-prev-amount" />
          </label>
          <label className="grid gap-1 text-sm">{t("commissions.marketplace.source")}
            <select className={selectCls} value={previewIn.source} onChange={(e) => setPreviewIn({ ...previewIn, source: e.target.value })} data-testid="mx-prev-source">
              <option value="KIORLY_MARKETPLACE">KIORLY_MARKETPLACE</option>
              <option value="KIORLY_DIRECT">KIORLY_DIRECT</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm self-end">
            <input type="checkbox" checked={previewIn.known} onChange={(e) => setPreviewIn({ ...previewIn, known: e.target.checked })} data-testid="mx-prev-known" />
            {t("commissions.marketplace.knownFacility")}
          </label>
        </div>
        <Button className="mt-3" variant="outline" disabled={preview.isPending} onClick={() => preview.mutate()} data-testid="mx-prev-run">{t("commissions.marketplace.runPreview")}</Button>
        {previewOut && <p className="mt-2 text-sm" data-testid="mx-prev-out">{t("commissions.marketplace.result")}: <strong dir="ltr">{formatMinor(previewOut.commissionMinor, i18n.language)}</strong> ({previewOut.reason})</p>}
      </div>
    </div>
  );
}
