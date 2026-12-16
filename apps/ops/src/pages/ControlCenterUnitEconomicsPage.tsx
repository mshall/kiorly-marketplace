import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { StatusChip, type Tone } from "@/components/kit";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/states";
import { Card } from "@/components/dash/Dash";
import { ApiError } from "@/api/errors";
import { COST_CATEGORIES, COST_CURRENCIES, COST_SOURCE_CLASSES, fmtMinor, useContribution, useCostLineActions, useCostLines, type CostLine, type UeCurrency } from "@/api/ccUnitEconomics";
import { useAuth } from "@/auth/AuthProvider";
import { financeGrantOf } from "@/lib/financeScopes";

const field = "h-11 rounded-lg border bg-background px-3 text-sm";
const STATUS_TONE: Record<CostLine["status"], Tone> = { PENDING_CHECK: "warning", APPROVED: "success", REJECTED: "danger" };
const thisMonth = (): string => new Date().toISOString().slice(0, 7);

/**
 * Unit economics (CONTROL_CENTER_UNIT_ECONOMICS_ENABLED, OFF by default; finance scope GLOBAL_FINANCIAL_GOVERNANCE).
 * Cost lines are entered by hand and approved by a different person. The revenue feed is not connected, so contribution and margin show as
 * unavailable, never as zero. Currencies are never added or converted. The label is contribution margin, never net profit.
 */
export default function ControlCenterUnitEconomicsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [period, setPeriod] = useState(thisMonth());
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const view = useContribution(valid ? period : "");
  const lines = useCostLines(valid ? period : "");
  const canWrite = financeGrantOf(user?.roles ?? []).GLOBAL_FINANCIAL_GOVERNANCE === "write";

  const off = [view.error, lines.error].some((e) => e instanceof ApiError && e.status === 404);
  if (off) return <EmptyState title={t("controlCenter.ue.disabled")} hint={t("controlCenter.ue.disabledHint")} />;

  return (
    <div data-testid="control-center-unit-economics" className="space-y-4">
      <PageHeader title={t("controlCenter.ue.title")} hint={t("controlCenter.ue.hint")} />
      <label className="flex max-w-xs flex-col gap-1 text-sm">{t("controlCenter.ue.period")}
        <input className={field} value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="YYYY-MM" inputMode="numeric" data-testid="ue-period" aria-invalid={!valid} />
      </label>
      {!valid ? <p className="text-sm text-red-600" role="alert">{t("controlCenter.ue.periodInvalid")}</p> : view.isLoading ? <CardSkeleton rows={3} /> : !view.data ? <ErrorState error={view.error} onRetry={() => void view.refetch()} /> : (
        <Card id="ue-contribution" title={t("controlCenter.ue.contribution")}>
          <p className="mb-2 text-xs text-muted-foreground" data-testid="ue-label">{t("controlCenter.ue.notNetProfit")}</p>
          <p className="mb-3 text-xs text-amber-700" data-testid="ue-revenue-feed">{t("controlCenter.ue.revenueFeedOff")}</p>
          {Object.keys(view.data.perCurrency).length === 0 ? <p className="text-sm text-muted-foreground" data-testid="ue-no-costs">{t("controlCenter.ue.noCosts")}</p> : (
            <ul className="grid gap-3 md:grid-cols-2">{Object.values(view.data.perCurrency).map((c) => <CurrencyCard key={c.currency} c={c} />)}</ul>
          )}
          {view.data.combined && <p className="mt-3 text-xs text-muted-foreground" data-testid="ue-combined">{t("controlCenter.ue.noConversion")}</p>}
        </Card>
      )}
      <Card id="ue-lines" title={t("controlCenter.ue.lines")}>
        {!valid ? null : lines.isLoading ? <CardSkeleton rows={3} /> : !lines.data ? <ErrorState error={lines.error} onRetry={() => void lines.refetch()} /> : (
          <LinesTable period={period} rows={lines.data} me={user?.sub ?? ""} canWrite={canWrite} />
        )}
      </Card>
      {canWrite && valid && <SubmitForm period={period} />}
    </div>
  );
}

function CurrencyCard({ c }: { c: UeCurrency }) {
  const { t } = useTranslation();
  return (
    <li className="rounded-xl border p-4 text-sm" data-testid={`ue-currency-${c.currency}`}>
      <div className="mb-2 flex items-center justify-between"><span className="font-medium">{c.currency}</span><StatusChip tone={c.basis === "ACTUAL" ? "success" : "warning"}>{t(`controlCenter.ue.basis.${c.basis}`)}</StatusChip></div>
      <dl className="space-y-1">
        <Row k={t("controlCenter.ue.cost")} v={c.costMinor == null ? t("controlCenter.ue.unavailable") : fmtMinor(c.costMinor)} />
        <Row k={t("controlCenter.ue.direct")} v={fmtMinor(c.costBySection.DIRECT)} />
        <Row k={t("controlCenter.ue.variable")} v={fmtMinor(c.costBySection.VARIABLE_OPEX)} />
        <Row k={t("controlCenter.ue.acquisition")} v={fmtMinor(c.acquisitionMinor)} />
        <Row k={t("controlCenter.ue.revenue")} v={t("controlCenter.ue.unavailable")} />
        <Row k={t("controlCenter.ue.margin")} v={t("controlCenter.ue.unavailable")} testid={`ue-margin-${c.currency}`} />
      </dl>
      {c.incompleteReasons.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{c.incompleteReasons.map((r) => t(`controlCenter.ue.reason.${r.split(":")[0]}`, { defaultValue: r })).join(" · ")}</p>}
    </li>
  );
}

const Row = ({ k, v, testid }: { k: string; v: string; testid?: string }) => <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{k}</dt><dd className="kx-label-num" data-testid={testid}>{v}</dd></div>;

function LinesTable({ period, rows, me, canWrite }: { period: string; rows: CostLine[]; me: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const { decide } = useCostLineActions(period);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground" data-testid="ue-lines-none">{t("controlCenter.ue.noLines")}</p>;
  return (
    <>
      <ul className="space-y-2" data-testid="ue-lines-list">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm" data-testid={`ue-line-${r.id}`}>
            <span className="font-medium">{t(`controlCenter.ue.category.${r.category}`, { defaultValue: r.category })}</span>
            <span className="kx-label-num">{r.amountMinor == null ? t("controlCenter.ue.unavailable") : `${fmtMinor(r.amountMinor)} ${r.currency}`}</span>
            <StatusChip tone={STATUS_TONE[r.status]}>{t(`controlCenter.ue.status.${r.status}`)}</StatusChip>
            <span className="text-xs text-muted-foreground">{t(`controlCenter.ue.source.${r.sourceClass}`, { defaultValue: r.sourceClass })}</span>
            {canWrite && r.status === "PENDING_CHECK" && r.makerSub !== me && (
              <span className="ms-auto flex gap-2">
                <button type="button" className="h-9 rounded-lg border px-3" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "APPROVE" })} data-testid={`ue-approve-${r.id}`}>{t("controlCenter.ue.approve")}</button>
                <button type="button" className="h-9 rounded-lg border px-3" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "REJECT", reason: t("controlCenter.ue.rejectReason") })} data-testid={`ue-reject-${r.id}`}>{t("controlCenter.ue.reject")}</button>
              </span>
            )}
            {canWrite && r.status === "PENDING_CHECK" && r.makerSub === me && <span className="ms-auto text-xs text-muted-foreground">{t("controlCenter.ue.needsOtherChecker")}</span>}
          </li>
        ))}
      </ul>
      {decide.error && <p className="mt-2 text-sm text-red-600" role="alert">{decide.error instanceof ApiError ? decide.error.code : t("controlCenter.ue.actionFailed")}</p>}
    </>
  );
}

function SubmitForm({ period }: { period: string }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { submit } = useCostLineActions(period);
  const [f, setF] = useState({ category: "CLOUD_HOSTING", currency: "EGP", sourceClass: "ACTUAL_INVOICED", amountMinor: "", sourceRef: "", note: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const unavailable = f.sourceClass === "UNAVAILABLE";
  const ok = (unavailable || /^\d{1,15}$/.test(f.amountMinor)) && (f.sourceClass !== "ACTUAL_INVOICED" || f.sourceRef.trim() !== "");
  return (
    <Card id="ue-submit" title={t("controlCenter.ue.submitTitle")} hint={t("controlCenter.ue.submitHint")}>
      <form className="grid gap-3 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); submit.mutate({ category: f.category, currency: f.currency, period, sourceClass: f.sourceClass, owner: user?.sub ?? "", amountMinor: unavailable ? null : f.amountMinor, sourceRef: f.sourceRef.trim() || null, note: f.note.trim() || null }, { onSuccess: () => setF({ ...f, amountMinor: "", sourceRef: "", note: "" }) }); }} data-testid="ue-submit-form">
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.ue.categoryLabel")}
          <select className={field} value={f.category} onChange={set("category")}>{COST_CATEGORIES.map((c) => <option key={c} value={c}>{t(`controlCenter.ue.category.${c}`)}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.ue.currency")}
          <select className={field} value={f.currency} onChange={set("currency")}>{COST_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.ue.sourceLabel")}
          <select className={field} value={f.sourceClass} onChange={set("sourceClass")}>{COST_SOURCE_CLASSES.map((c) => <option key={c} value={c}>{t(`controlCenter.ue.source.${c}`)}</option>)}</select></label>
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.ue.amountMinor")}
          <input className={field} value={f.amountMinor} onChange={set("amountMinor")} inputMode="numeric" disabled={unavailable} data-testid="ue-amount" /></label>
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.ue.sourceRef")}
          <input className={field} value={f.sourceRef} onChange={set("sourceRef")} maxLength={120} /></label>
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.ue.note")}
          <input className={field} value={f.note} onChange={set("note")} maxLength={500} /></label>
        <div className="md:col-span-3"><button type="submit" className="h-11 rounded-lg border px-4 font-medium" disabled={!ok || submit.isPending} data-testid="ue-submit-btn">{t("controlCenter.ue.submit")}</button>
          {submit.error && <span className="ms-3 text-sm text-red-600" role="alert">{submit.error instanceof ApiError ? submit.error.code : t("controlCenter.ue.actionFailed")}</span>}</div>
      </form>
    </Card>
  );
}
