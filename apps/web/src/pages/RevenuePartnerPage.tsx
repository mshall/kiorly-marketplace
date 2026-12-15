import { type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Banknote } from "lucide-react";
import { FeatureGate } from "@/hooks/useFeature";
import { PageHeader } from "@/components/kit";
import { CardSkeleton } from "@/components/states";
import { Button } from "@/components/ui/button";
import { money, raPath, useRaGet, useRaPost, type RaAction, type RaCommandCenter, type RaOverview, type RaStatementRow } from "@/api/revenueAssurance";

import { Intelligence, Twin } from "./RevenueAgencyIntelligence";

const field = "rounded-md border border-input bg-background px-2 py-1 text-sm";
const COST_KINDS = ["SURGEON", "HOSPITAL", "ACCOMMODATION", "TRANSPORT", "COORDINATOR_LABOUR", "MARKETING", "OTHER"];
const NEXT: Record<string, string[]> = {
  DETECTED: ["UNDER_REVIEW", "DISMISSED"], UNDER_REVIEW: ["ASSIGNED", "DISMISSED"], ASSIGNED: ["APPROVAL_REQUIRED", "IN_PROGRESS", "DISMISSED"],
  APPROVAL_REQUIRED: ["APPROVED", "DISMISSED"], APPROVED: ["IN_PROGRESS"], IN_PROGRESS: ["COMPLETED"], COMPLETED: ["VERIFIED", "REOPENED"],
  VERIFIED: ["REOPENED"], DISMISSED: ["REOPENED"], REOPENED: ["UNDER_REVIEW"],
};
const minor = (v: FormDataEntryValue | null) => Math.round(Number(v || 0) * 100);
const text = (v: FormDataEntryValue | null) => String(v ?? "").trim();
const submit = (fn: (data: FormData) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); fn(new FormData(e.currentTarget)); };

function Result({ m }: { m: { error: unknown; isSuccess: boolean } }) {
  const { t } = useTranslation();
  if (m.error) return <p role="alert" className="text-sm font-medium text-destructive">{t("ra.failed")}</p>;
  return m.isSuccess ? <p role="status" className="text-sm">{t("ra.saved")}</p> : null;
}

function Fees({ party, fees }: { party: string; fees: RaOverview["fees"] }) {
  const { t } = useTranslation();
  const pay = useRaPost<{ feeId: string }, { checkoutUrl: string | null }>((b) => raPath.checkout(party, b.feeId));
  return (
    <section className="kx-card space-y-2 p-4 text-sm">
      <h2 className="text-lg font-semibold">{t("ra.fees")}</h2>
      {fees.length === 0 ? <p className="text-muted-foreground">{t("ra.none")}</p> : null}
      <ul className="space-y-1">
        {fees.map((f) => (
          <li key={f.id}>
            <bdi>{money(f.amountMinor, f.currency)}</bdi> · {t("ra.collected")} <bdi>{money(f.collectedMinor, f.currency)}</bdi> · {t(`ra.state.${f.state}`, { defaultValue: f.state })}
            {f.state === "INVOICED" && f.payerPartyRef === party ? (
              <Button size="sm" className="ms-2" disabled={pay.isPending} data-testid={`ra-pay-${f.id}`}
                onClick={() => pay.mutate({ feeId: f.id }, { onSuccess: (r) => { if (r?.checkoutUrl) window.location.assign(r.checkoutUrl); } })}>
                {t("ra.payFee")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {pay.error ? <p role="alert" className="font-medium text-destructive">{t("ra.failed")}</p> : null}
    </section>
  );
}

function Statements({ party }: { party: string }) {
  const { t } = useTranslation();
  const list = useRaGet<RaStatementRow[]>(raPath.statements(party));
  const send = useRaPost<Record<string, unknown>>(() => "/partner/statements");
  return (
    <section className="kx-card space-y-2 p-4 text-sm">
      <h2 className="text-lg font-semibold">{t("ra.statements")}</h2>
      <ul>
        {(list.data ?? []).map((s) => (
          <li key={s.id}><bdi>{s.periodStart.slice(0, 10)} → {s.periodEnd.slice(0, 10)}</bdi> · <bdi>{money(s.closingMinor, s.currency)}</bdi> · {t(`ra.state.${s.state}`, { defaultValue: s.state })}</li>
        ))}
      </ul>
      <form className="grid gap-2 sm:grid-cols-2" onSubmit={submit((d) => {
        const fee = minor(d.get("fee")), paid = minor(d.get("paid")), opening = minor(d.get("opening"));
        send.mutate({
          partnerRef: party, currency: text(d.get("currency")).toUpperCase(), periodStart: text(d.get("from")), periodEnd: text(d.get("to")),
          openingMinor: opening, closingMinor: opening + fee - paid,
          lines: [{ caseRef: text(d.get("caseRef")), serviceCompleted: d.get("completed") === "on", feeMinor: fee, paidMinor: paid }],
        });
      })}>
        <label>{t("ra.from")}<input className={`${field} block w-full`} type="date" name="from" required /></label>
        <label>{t("ra.to")}<input className={`${field} block w-full`} type="date" name="to" required /></label>
        <label>{t("ra.currency")}<input className={`${field} block w-full`} name="currency" defaultValue="EGP" maxLength={3} required /></label>
        <label>{t("ra.opening")}<input className={`${field} block w-full`} type="number" step="0.01" name="opening" defaultValue="0" /></label>
        <label>{t("ra.caseRef")}<input className={`${field} block w-full`} name="caseRef" required /></label>
        <label>{t("ra.fee")}<input className={`${field} block w-full`} type="number" step="0.01" min="0" name="fee" required /></label>
        <label>{t("ra.paid")}<input className={`${field} block w-full`} type="number" step="0.01" min="0" name="paid" defaultValue="0" /></label>
        <label className="flex items-center gap-2"><input type="checkbox" name="completed" />{t("ra.completed")}</label>
        <Button type="submit" size="sm" disabled={send.isPending}>{t("ra.submitStatement")}</Button>
      </form>
      <Result m={send} />
    </section>
  );
}

function Disputes({ party, data }: { party: string; data: RaOverview }) {
  const { t } = useTranslation();
  const raise = useRaPost<Record<string, unknown>>(() => "/partner/disputes");
  const KINDS = ["ATTRIBUTION", "EXISTING_PATIENT", "SERVICE_COMPLETION", "QUOTATION", "FEE_CALCULATION", "REFUND", "SETTLEMENT", "CONTRACT_INTERPRETATION"];
  return (
    <section className="kx-card space-y-2 p-4 text-sm">
      <h2 className="text-lg font-semibold">{t("ra.disputes")}</h2>
      <ul>{data.disputes.map((d) => <li key={d.id}>{t(`ra.dispute.${d.kind}`, { defaultValue: d.kind })} · {t(`ra.state.${d.state}`, { defaultValue: d.state })}</li>)}</ul>
      {data.cases.length ? (
        <form className="grid gap-2" onSubmit={submit((d) => raise.mutate({ partnerRef: party, kind: text(d.get("kind")), caseId: text(d.get("caseId")), evidenceRef: text(d.get("evidenceRef")), description: text(d.get("description")) }))}>
          <label>{t("ra.caseRef")}<select className={`${field} block w-full`} name="caseId">{data.cases.map((c) => <option key={c.caseId} value={c.caseId}>{c.externalRef}</option>)}</select></label>
          <label>{t("ra.disputeKind")}<select className={`${field} block w-full`} name="kind">{KINDS.map((k) => <option key={k} value={k}>{t(`ra.dispute.${k}`)}</option>)}</select></label>
          <label>{t("ra.evidenceRef")}<input className={`${field} block w-full`} name="evidenceRef" minLength={2} required /></label>
          <label>{t("ra.description")}<textarea className={`${field} block w-full`} name="description" minLength={5} required /></label>
          <Button type="submit" size="sm" disabled={raise.isPending}>{t("ra.raiseDispute")}</Button>
        </form>
      ) : null}
      <Result m={raise} />
    </section>
  );
}

function DirectPayments({ cases }: { cases: RaOverview["cases"] }) {
  const { t } = useTranslation();
  const send = useRaPost<Record<string, unknown> & { caseId: string }>((b) => `/partner/cases/${encodeURIComponent(b.caseId)}/direct-payments`);
  if (!cases.length) return null;
  return (
    <section className="kx-card space-y-2 p-4 text-sm">
      <h2 className="text-lg font-semibold">{t("ra.direct.title")}</h2>
      <p className="text-muted-foreground">{t("ra.direct.hint")}</p>
      <form className="grid gap-2 sm:grid-cols-2" onSubmit={submit((d) => send.mutate({ caseId: text(d.get("caseId")), amountMinor: minor(d.get("amount")), currency: text(d.get("currency")).toUpperCase(), method: text(d.get("method")), reference: text(d.get("reference")), paidOn: text(d.get("paidOn")) }))}>
        <label>{t("ra.caseRef")}<select className={`${field} block w-full`} name="caseId">{cases.map((c) => <option key={c.caseId} value={c.caseId}>{c.externalRef}</option>)}</select></label>
        <label>{t("ra.amount")}<input className={`${field} block w-full`} type="number" step="0.01" min="0.01" name="amount" required /></label>
        <label>{t("ra.currency")}<input className={`${field} block w-full`} name="currency" defaultValue="EGP" maxLength={3} required /></label>
        <label>{t("ra.direct.method")}<select className={`${field} block w-full`} name="method">{["CASH", "BANK_TRANSFER", "CARD_TERMINAL", "OTHER"].map((m) => <option key={m} value={m}>{t(`ra.direct.m.${m}`)}</option>)}</select></label>
        <label>{t("ra.direct.reference")}<input className={`${field} block w-full`} name="reference" pattern="[A-Za-z0-9_.:\-]{1,80}" required /></label>
        <label>{t("ra.direct.paidOn")}<input className={`${field} block w-full`} type="date" name="paidOn" required /></label>
        <Button type="submit" size="sm" disabled={send.isPending}>{t("ra.direct.report")}</Button>
      </form>
      <Result m={send} />
    </section>
  );
}

function Agency({ party, cases }: { party: string; cases: RaOverview["cases"] }) {
  const { t } = useTranslation();
  const centre = useRaGet<RaCommandCenter>(raPath.agency(party, "command-center"));
  const actions = useRaGet<RaAction[]>(raPath.agency(party, "actions"));
  const refresh = useRaPost<Record<string, never>>(() => raPath.agency(party, "actions/refresh"));
  const move = useRaPost<{ id: string; to: string; measuredOutcome?: string }>((b) => raPath.agency(party, `actions/${encodeURIComponent(b.id)}/transition`));
  const cost = useRaPost<Record<string, unknown>>(() => raPath.agency(party, "costs"));
  const c = centre.data;
  return (
    <>
      {c ? (
        <section className="kx-card space-y-2 p-4 text-sm" data-testid="ra-command-center">
          <h2 className="text-lg font-semibold">{t("ra.centre")}</h2>
          <p>{t("ra.leads")}: {c.leads} · {t("ra.active")}: {c.activeCases} · {t("ra.conversion")}: {c.conversionBps === null ? "—" : `${(c.conversionBps / 100).toFixed(1)}%`} · {t("ra.operational")}: {c.operationalExceptions}</p>
          {c.money.map((m) => (
            <dl key={m.currency} className="grid gap-1 sm:grid-cols-2">
              {([["gross", m.grossPackageValueMinor], ["revenue", m.agencyRevenueMinor], ["margin", m.contributionMarginMinor], ["collections", m.feeCollectionsMinor], ["receivable", m.outstandingReceivablesMinor], ["payable", m.platformAndPartnerFeesPayableMinor], ["refunds", m.refundsMinor]] as const).map(([k, v]) => (
                <div key={k}><dt className="text-xs text-muted-foreground">{t(`ra.money.${k}`)}</dt><dd><bdi>{money(v, m.currency)}</bdi></dd></div>
              ))}
              {m.casesWithIncompleteCosts ? <p className="text-xs text-muted-foreground">{t("ra.incomplete", { n: m.casesWithIncompleteCosts })}</p> : null}
            </dl>
          ))}
        </section>
      ) : null}
      {c ? <Intelligence data={c} /> : null}
      <Twin party={party} />
      <section className="kx-card space-y-2 p-4 text-sm">
        <h2 className="text-lg font-semibold">{t("ra.actions")}</h2>
        <Button size="sm" variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate({})}>{t("ra.refresh")}</Button>
        <ul className="space-y-2">
          {(actions.data ?? []).map((a) => (
            <li key={a.id}>
              <p><strong>{a.severity}</strong> · {t(`ra.rule.${a.ruleId}`, { defaultValue: a.ruleId })} · {t(`ra.state.${a.status}`, { defaultValue: a.status })}</p>
              <p className="text-muted-foreground">{a.recommendation}</p>
              <form className="flex flex-wrap gap-2" onSubmit={submit((d) => move.mutate({ id: a.id, to: text(d.get("to")), ...(text(d.get("outcome")) ? { measuredOutcome: text(d.get("outcome")) } : {}) }))}>
                <select className={field} name="to" aria-label={t("ra.nextStep")}>{(NEXT[a.status] ?? []).map((s) => <option key={s} value={s}>{t(`ra.state.${s}`, { defaultValue: s })}</option>)}</select>
                {a.status === "COMPLETED" ? <input className={field} name="outcome" aria-label={t("ra.outcome")} placeholder={t("ra.outcome")} /> : null}
                <Button type="submit" size="sm">{t("ra.apply")}</Button>
              </form>
            </li>
          ))}
        </ul>
        <Result m={move} />
      </section>
      <section className="kx-card space-y-2 p-4 text-sm">
        <h2 className="text-lg font-semibold">{t("ra.addCost")}</h2>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={submit((d) => cost.mutate({ caseId: text(d.get("caseId")), kind: text(d.get("kind")), amountMinor: minor(d.get("amount")), currency: text(d.get("currency")).toUpperCase(), basis: text(d.get("basis")), sourceRef: text(d.get("sourceRef")) }))}>
          <label>{t("ra.caseRef")}<select className={`${field} block w-full`} name="caseId">{cases.map((x) => <option key={x.caseId} value={x.caseId}>{x.externalRef}</option>)}</select></label>
          <label>{t("ra.costKind")}<select className={`${field} block w-full`} name="kind">{COST_KINDS.map((k) => <option key={k} value={k}>{t(`ra.cost.${k}`)}</option>)}</select></label>
          <label>{t("ra.amount")}<input className={`${field} block w-full`} type="number" step="0.01" min="0" name="amount" required /></label>
          <label>{t("ra.currency")}<input className={`${field} block w-full`} name="currency" defaultValue="EGP" maxLength={3} required /></label>
          <label>{t("ra.basis")}<select className={`${field} block w-full`} name="basis"><option value="ACTUAL">{t("ra.actual")}</option><option value="ESTIMATE">{t("ra.estimate")}</option></select></label>
          <label>{t("ra.sourceRef")}<input className={`${field} block w-full`} name="sourceRef" minLength={2} required /></label>
          <Button type="submit" size="sm" disabled={cost.isPending}>{t("ra.addCost")}</Button>
        </form>
        <Result m={cost} />
      </section>
    </>
  );
}

function Workspace({ party }: { party: string }) {
  const { t } = useTranslation();
  const overview = useRaGet<RaOverview>(raPath.overview(party));
  if (overview.isLoading) return <CardSkeleton rows={3} />;
  if (!overview.data) return <p role="alert" className="text-sm text-muted-foreground">{t("ra.noAccess")}</p>;
  const o = overview.data;
  return (
    <>
      <p className="text-sm">{t("ra.cases")}: {o.cases.length}</p>
      {o.kind === "AGENCY" ? <Agency party={party} cases={o.cases} /> : null}
      <Fees party={party} fees={o.fees} />
      <DirectPayments cases={o.cases} />
      <Statements party={party} />
      <Disputes party={party} data={o} />
    </>
  );
}

function Body() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const party = params.get("org") ?? "";
  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="ra-partner">
      <PageHeader title={t("ra.partnerTitle")} hint={t("ra.partnerHint")} icon={<Banknote />} />
      <form className="flex gap-2" onSubmit={submit((d) => setParams({ org: text(d.get("org")) }))}>
        <input className={`${field} flex-1`} name="org" defaultValue={party} aria-label={t("ra.organisation")} placeholder={t("ra.organisation")} required />
        <Button type="submit" size="sm">{t("ra.open")}</Button>
      </form>
      {party ? <Workspace key={party} party={party} /> : null}
    </div>
  );
}

export default function RevenuePartnerPage() {
  return (
    <FeatureGate flag="kiorly.revenue_assurance">
      <Body />
    </FeatureGate>
  );
}
