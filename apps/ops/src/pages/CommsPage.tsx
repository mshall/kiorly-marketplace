import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/api/errors";
import { useCommAuditSeal, useCommAuditVerify, useCommCosts, useCommSenders, useCommTemplates, useCommunications, useDecideSender, useDecideTemplate } from "@/api/comms";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { PageHeader, StatusChip, type Tone } from "@/components/kit";
import { formatDateTime } from "@/lib/format";

const PRODUCTS = ["", "kiorly-clinic", "kiorly-pharmacy", "kiorly-lab", "kiorly-radiology", "kiorly-dental", "kiorly"] as const;
const STATES = ["", "ACCEPTED", "SCHEDULED", "SENT", "DELIVERED", "READ", "FAILED", "SUPPRESSED", "CANCELLED", "EXPIRED"] as const;
const TONE: Record<string, Tone> = { DELIVERED: "success", READ: "success", SENT: "info", ACCEPTED: "info", SCHEDULED: "info", IN_PROGRESS: "info", FAILED: "danger", SUPPRESSED: "warning", CANCELLED: "neutral", EXPIRED: "neutral", ACTIVE: "success", PENDING: "warning", REJECTED: "danger", RETIRED: "neutral" };
const selectCls = "h-11 rounded-xl border border-input bg-card px-3 text-sm";
type Tab = "messages" | "templates" | "senders" | "costs" | "audit";
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const money = (minor: number, currency: string, lang: string) => new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-GB", { style: "currency", currency }).format(minor / 100);

/**
 * ADR-101 communications hub for operations: messages (ids, codes and channels only), the template and sender-profile queues with the two-person decision.
 * Roles: ops_admin reads, super_admin decides (the API enforces both and refuses the proposer).
 */
export default function CommsPage() {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Tab>("messages");
  const [product, setProduct] = useState(""); const [state, setState] = useState("");
  const list = useCommunications(product, state);
  const templates = useCommTemplates(); const senders = useCommSenders();
  const decideT = useDecideTemplate(); const decideS = useDecideSender();
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 30 * 86400_000))); const [to, setTo] = useState(() => isoDay(new Date(Date.now() + 86400_000))); // lazy initial state: the clock is read once, not on every render
  const costs = useCommCosts(from, to, product); const audit = useCommAuditVerify(); const seal = useCommAuditSeal();
  const fail = (e: unknown) => toast.error(e instanceof ApiError && e.code === "TWO_PERSON_RULE" ? t("comms.twoPerson") : e instanceof Error ? e.message : String(e));
  const decide = (kind: "t" | "s", id: string, decision: "APPROVE" | "REJECT") => {
    let note: string | undefined;
    if (decision === "REJECT") { note = window.prompt(t("comms.reasonPrompt")) ?? ""; if (note.trim().length < 3) return; }
    (kind === "t" ? decideT : decideS).mutate({ id, decision, note }, { onSuccess: () => toast.success(t("comms.done")), onError: fail });
  };
  // an unknown code from a newer API stays visible as the code itself
  const stateLabel = (code: string) => t(`comms.states.${code}`, { defaultValue: code });
  const statusLabel = (code: string) => t(`comms.statuses.${code}`, { defaultValue: code });
  const th = "px-3 py-2 text-start text-xs font-medium text-muted-foreground";
  const td = "px-3 py-2 align-top";
  return (
    <div data-testid="comms-page">
      <PageHeader title={t("comms.title")} hint={t("comms.hint")} icon={<MessagesSquare />} />
      <div role="tablist" className="mb-4 flex max-w-full gap-2 overflow-x-auto">
        {(["messages", "templates", "senders", "costs", "audit"] as const).map((k) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "default" : "outline"} onClick={() => setTab(k)} data-testid={`comms-tab-${k}`}>{t(`comms.tabs.${k}`)}</Button>)}
      </div>
      {tab === "messages" && (
        <>
          <div className="mb-3 flex flex-wrap gap-3">
            <label className="flex items-center gap-2 text-sm">{t("comms.filters.product")}<select className={selectCls} value={product} onChange={(e) => setProduct(e.target.value)} data-testid="comms-product">{PRODUCTS.map((p) => <option key={p} value={p}>{p || t("comms.filters.all")}</option>)}</select></label>
            <label className="flex items-center gap-2 text-sm">{t("comms.filters.state")}<select className={selectCls} value={state} onChange={(e) => setState(e.target.value)} data-testid="comms-state">{STATES.map((s) => <option key={s} value={s}>{s ? stateLabel(s) : t("comms.filters.all")}</option>)}</select></label>
          </div>
          {list.isLoading ? <CardSkeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? <EmptyState title={t("comms.empty")} /> : (
            <div className="overflow-x-auto rounded-2xl border bg-card"><table className="w-full text-sm" data-testid="comms-table">
              <thead><tr><th className={th}>{t("comms.cols.created")}</th><th className={th}>{t("comms.cols.product")}</th><th className={th}>{t("comms.cols.org")}</th><th className={th}>{t("comms.cols.purpose")}</th><th className={th}>{t("comms.cols.state")}</th><th className={th}>{t("comms.cols.channels")}</th></tr></thead>
              <tbody>{list.data.map((r) => (
                <tr key={r.id} className="border-t" data-testid="comms-row">
                  <td className={td}><span dir="ltr" className="kx-label-num">{formatDateTime(r.createdAt, i18n.language)}</span></td>
                  <td className={td}>{r.product}</td><td className={td}><span dir="ltr">{r.orgId}</span></td>
                  <td className={td}>{r.purpose}{r.dryRun ? <span className="ms-2 text-xs text-muted-foreground">({t("comms.shadow")})</span> : null}</td>
                  <td className={td}><StatusChip tone={TONE[r.state] ?? "neutral"}>{stateLabel(r.state)}{r.failureCode ? <> · <span dir="ltr">{r.failureCode}</span></> : null}</StatusChip></td>
                  <td className={td}><span dir="ltr">{r.attempts.map((a) => `${a.channel}:${a.status}`).join(" → ") || r.plannedChannels.join(", ")}</span></td>
                </tr>))}</tbody>
            </table></div>
          )}
        </>
      )}
      {tab === "templates" && (templates.isLoading ? <CardSkeleton rows={3} /> : templates.error ? <ErrorState error={templates.error} onRetry={() => void templates.refetch()} /> : !templates.data?.length ? <EmptyState title={t("comms.empty")} /> : (
        <div className="overflow-x-auto rounded-2xl border bg-card"><table className="w-full text-sm" data-testid="comms-templates">
          <thead><tr><th className={th}>{t("comms.cols.template")}</th><th className={th}>{t("comms.cols.version")}</th><th className={th}>{t("comms.cols.purpose")}</th><th className={th}>{t("comms.cols.status")}</th><th className={th}>{t("comms.cols.maker")}</th><th className={th}>{t("comms.cols.checker")}</th><th className={th}>{t("comms.cols.actions")}</th></tr></thead>
          <tbody>{templates.data.map((r) => (
            <tr key={r.id} className="border-t">
              <td className={td}><span dir="ltr">{r.key}</span><p className="mt-1 text-xs text-muted-foreground">{i18n.language === "ar" ? r.textAr : r.textEn}</p></td>
              <td className={td}>{r.version}</td><td className={td}>{r.purposes.join(", ")}</td>
              <td className={td}><StatusChip tone={TONE[r.status] ?? "neutral"}>{statusLabel(r.status)}</StatusChip></td>
              <td className={td}>{r.createdBy}</td><td className={td}>{r.approvedBy ?? "-"}</td>
              <td className={td}>{r.status === "PENDING" ? <div className="flex gap-2"><Button size="sm" onClick={() => decide("t", r.id, "APPROVE")}>{t("comms.approve")}</Button><Button size="sm" variant="outline" onClick={() => decide("t", r.id, "REJECT")}>{t("comms.reject")}</Button></div> : null}</td>
            </tr>))}</tbody>
        </table></div>
      ))}
      {tab === "senders" && (senders.isLoading ? <CardSkeleton rows={3} /> : senders.error ? <ErrorState error={senders.error} onRetry={() => void senders.refetch()} /> : !senders.data?.length ? <EmptyState title={t("comms.empty")} /> : (
        <div className="overflow-x-auto rounded-2xl border bg-card"><table className="w-full text-sm" data-testid="comms-senders">
          <thead><tr><th className={th}>{t("comms.cols.org")}</th><th className={th}>{t("comms.cols.from")}</th><th className={th}>{t("comms.cols.sms")}</th><th className={th}>{t("comms.cols.status")}</th><th className={th}>{t("comms.cols.maker")}</th><th className={th}>{t("comms.cols.actions")}</th></tr></thead>
          <tbody>{senders.data.map((r) => (
            <tr key={r.id} className="border-t">
              <td className={td}><span dir="ltr">{r.orgId}</span> · {r.market}</td><td className={td}>{r.emailFromName ?? "-"}</td><td className={td}><span dir="ltr">{r.smsSenderId ?? "-"}</span></td>
              <td className={td}><StatusChip tone={TONE[r.status] ?? "neutral"}>{statusLabel(r.status)}</StatusChip></td><td className={td}>{r.createdBy}</td>
              <td className={td}>{r.status === "PENDING" ? <div className="flex gap-2"><Button size="sm" onClick={() => decide("s", r.id, "APPROVE")}>{t("comms.approve")}</Button><Button size="sm" variant="outline" onClick={() => decide("s", r.id, "REJECT")}>{t("comms.reject")}</Button></div> : null}</td>
            </tr>))}</tbody>
        </table></div>
      ))}
      {tab === "costs" && (
        <div data-testid="comms-costs">
          <p className="mb-3 text-sm text-muted-foreground">{t("comms.costs.hint")}</p>
          <div className="mb-3 flex flex-wrap gap-3">
            <label className="flex items-center gap-2 text-sm">{t("comms.costs.from")}<input type="date" className={selectCls} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="flex items-center gap-2 text-sm">{t("comms.costs.to")}<input type="date" className={selectCls} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          {costs.isLoading ? <CardSkeleton rows={3} /> : costs.error ? <ErrorState error={costs.error} onRetry={() => void costs.refetch()} /> : !costs.data?.lines.length ? <EmptyState title={t("comms.empty")} /> : (
            <>
              <div className="mb-3 flex flex-wrap gap-4 text-sm" data-testid="comms-cost-totals">
                {costs.data.totals.map((x) => <span key={x.currency}><strong>{t("comms.costs.total")}:</strong> <span dir="ltr">{money(x.costMinor, x.currency, i18n.language)}</span></span>)}
                <span>{t("comms.costs.noRate")}: {costs.data.messagesWithoutRate}</span>
              </div>
              <div className="overflow-x-auto rounded-2xl border bg-card"><table className="w-full text-sm" data-testid="comms-cost-table">
                <thead><tr><th className={th}>{t("comms.cols.product")}</th><th className={th}>{t("comms.cols.org")}</th><th className={th}>{t("comms.cols.channels")}</th><th className={th}>{t("comms.cols.purpose")}</th><th className={th}>{t("comms.costs.provider")}</th><th className={th}>{t("comms.costs.messages")}</th><th className={th}>{t("comms.costs.units")}</th><th className={th}>{t("comms.costs.cost")}</th></tr></thead>
                <tbody>{costs.data.lines.map((l, i) => (
                  <tr key={i} className="border-t"><td className={td}>{l.product}</td><td className={td}><span dir="ltr">{l.orgId}</span></td><td className={td}>{l.channel}</td><td className={td}>{l.purpose}</td><td className={td}>{l.provider ?? "-"}</td><td className={td}>{l.messages}</td><td className={td}>{l.units}</td><td className={td}><span dir="ltr">{l.costMinor !== undefined && l.currency ? money(l.costMinor, l.currency, i18n.language) : "-"}</span></td></tr>
                ))}</tbody>
              </table></div>
            </>
          )}
        </div>
      )}
      {tab === "audit" && (
        <div data-testid="comms-audit" className="rounded-2xl border bg-card p-4">
          <p className="mb-3 text-sm text-muted-foreground">{t("comms.audit.hint")}</p>
          <div className="mb-3 flex gap-2">
            <Button onClick={() => void audit.refetch()}>{t("comms.audit.verify")}</Button>
            <Button disabled={seal.isPending} variant="outline" onClick={() => seal.mutate(undefined, { onSuccess: () => { toast.success(t("comms.done")); void audit.refetch(); }, onError: fail })}>{t("comms.audit.seal")}</Button>
          </div>
          {audit.isLoading ? <CardSkeleton rows={1} /> : audit.error ? <ErrorState error={audit.error} onRetry={() => void audit.refetch()} /> : (
            <pre dir="ltr" className="overflow-x-auto text-xs" data-testid="comms-audit-result">{JSON.stringify(audit.data, null, 2)}</pre>
          )}
        </div>
      )}
    </div>
  );
}
