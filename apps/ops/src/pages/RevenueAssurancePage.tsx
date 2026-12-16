import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable } from "@/components/DataTable";
import { CardSkeleton, ErrorState, UnavailableState } from "@/components/states";
import { PageHeader, StatCard, StatusChip, type Tone } from "@/components/kit";
import { ApiError } from "@/api/errors";
import { useRaOpenInvestigation, useRaScan, useRaStatementDecision, useRaTrace, useRaWorkspace, type Filters } from "@/api/revenueAssurance";
import { AgreementsPanel, CaseCommands } from "./RevenueAssuranceActions";
import { formatDateTime } from "@/lib/format";

const SEVERITY: Record<string, Tone> = { CRITICAL: "danger", HIGH: "warning", ANALYTICAL: "info" };
const FILTERS = ["from", "to", "market", "source", "facilityRef", "agencyRef", "clinicianRef", "procedureId", "feeState", "investigationState"] as const;

export default function RevenueAssurancePage() {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState<Filters>({});
  const [filters, setFilters] = useState<Filters>({});
  const [caseId, setCaseId] = useState<string | null>(null);
  const ws = useRaWorkspace(filters);
  const trace = useRaTrace(caseId);
  const scan = useRaScan();
  const investigate = useRaOpenInvestigation();
  const decide = useRaStatementDecision();
  const onError = (e: unknown) => toast.error(e instanceof ApiError ? t("ra.actionFailed", { code: e.code }) : t("ra.actionFailed", { code: "NETWORK" }));
  const money = (minor: number | null, currency: string) => (minor === null ? t("ra.unknown") : new Intl.NumberFormat(i18n.language, { style: "currency", currency }).format(minor / 100));
  const pct = (bps: number | null) => (bps === null ? t("ra.unknown") : new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 1 }).format(bps / 10_000));
  const when = (s: string) => formatDateTime(s, i18n.language);

  const header = (
    <PageHeader title={t("ra.title")} hint={t("ra.hint")}
      actions={<Button disabled={scan.isPending || !ws.data} onClick={() => scan.mutate(undefined, { onSuccess: (r) => toast.success(t("ra.scanDone", { cases: r.casesScanned, raised: r.raised, cleared: r.cleared })), onError })} data-testid="ra-scan">{t("ra.scan")}</Button>} />
  );
  if (ws.isLoading) return <>{header}<CardSkeleton rows={6} /></>;
  if (ws.error instanceof ApiError && ws.error.code === "FEATURE_DISABLED") return <>{header}<UnavailableState featureKey="kiorly.revenue_assurance" /></>;
  if (!ws.data) return <>{header}<ErrorState error={ws.error} onRetry={() => void ws.refetch()} /></>;
  const d = ws.data;
  const empty = t("ra.empty");

  return (
    <div className="space-y-4">
      {header}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setFilters(draft); }}>
        {FILTERS.map((k) => (
          <div key={k} className="space-y-1">
            <Label htmlFor={`ra-${k}`}>{t(`ra.filter.${k}`)}</Label>
            <Input id={`ra-${k}`} className="w-40" dir="ltr" type={k === "from" || k === "to" ? "date" : "text"} value={draft[k] ?? ""} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
          </div>
        ))}
        <Button type="submit" variant="outline">{t("ra.apply")}</Button>
      </form>
      <p className="text-xs text-muted-foreground">{t("ra.timezone", { zone: d.timezone })} · {t("ra.offPlatform")}</p>

      <Tabs defaultValue="overview">
        <TabsList className="flex-wrap">
          {["overview", "cases", "exceptions", "investigations", "statements", "deadlines", "agreements"].map((k) => <TabsTrigger key={k} value={k}>{t(`ra.tabs.${k}`)}</TabsTrigger>)}
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label={t("ra.m.cases")} value={d.cases.total} />
            <StatCard label={t("ra.m.active")} value={d.cases.active} />
            <StatCard label={t("ra.m.exceptions")} value={d.queues.exceptions.length} tone={d.queues.exceptions.length ? "warn" : "ok"} />
            <StatCard label={t("ra.m.disputes")} value={d.queues.disputes.length} />
          </div>
          {d.money.map((m) => (
            <section key={m.currency} aria-label={m.currency} className="space-y-2" data-testid="ra-money">
              <h2 className="text-sm font-semibold"><bdi>{m.currency}</bdi></h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {(["quotationValueMinor", "eligibleFeeMinor", "invoicedMinor", "collectedMinor", "outstandingMinor", "overdueMinor", "disputedMinor", "unreconciledEligibleMinor", "confirmedLeakageMinor", "suspectedLeakageMinor", "recoveredMinor", "netRecoveryMinor"] as const).map((k) => (
                  <StatCard key={k} label={t(`ra.m.${k}`)} value={money(m[k], m.currency)} />
                ))}
                <StatCard label={t("ra.m.evidenceCoverage")} value={pct(m.evidenceCoverageBps)} />
                <StatCard label={t("ra.m.reportingCompleteness")} value={pct(m.reportingCompletenessBps)} />
                <StatCard label={t("ra.m.leakageRate")} value={pct(m.confirmedLeakageRateBps)} hint={m.confirmedLeakageRateBps === null ? t("ra.rateWithheld") : undefined} />
                <StatCard label={t("ra.m.unknownExposure")} value={m.suspectedWithUnknownAmount} />
              </div>
            </section>
          ))}
          <div className="grid gap-3 md:grid-cols-2">
            {(["bySource", "byHospital", "bySurgeon", "byAgency"] as const).map((k) => (
              <DataTable key={k} caption={t(`ra.${k}`)} empty={empty} rows={Object.entries(d.cases[k])} rowKey={([name]) => name}
                columns={[{ key: "name", header: t(`ra.${k}`), cell: ([name]) => <bdi>{name}</bdi> }, { key: "n", header: t("ra.m.cases"), cell: ([, n]) => n }]} />
            ))}
          </div>
        </TabsContent>

        <TabsContent value="cases" className="space-y-3">
          <DataTable caption={t("ra.tabs.cases")} empty={empty} rows={d.caseList} rowKey={(r) => r.caseId} onRowClick={(r) => setCaseId(r.caseId)}
            columns={[
              { key: "ref", header: t("ra.col.case"), cell: (r) => <button type="button" className="underline" onClick={() => setCaseId(r.caseId)}><bdi>{r.externalRef ?? r.caseId}</bdi></button> },
              { key: "source", header: t("ra.col.source"), cell: (r) => r.source ?? t("ra.notRecorded") },
              { key: "status", header: t("ra.col.status"), cell: (r) => r.journeyStatus },
              { key: "facility", header: t("ra.col.facility"), cell: (r) => <bdi>{r.facilityRef ?? t("ra.unknown")}</bdi> },
              { key: "fees", header: t("ra.col.fees"), cell: (r) => r.feeCount },
            ]} />
          {trace.data && (
            <section className="space-y-3 rounded-xl border bg-card p-4" aria-label={t("ra.trace")} data-testid="ra-trace">
              <h2 className="font-semibold">{t("ra.trace")} · <bdi>{trace.data.case.externalRef ?? trace.data.case.id}</bdi></h2>
              <DataTable caption={t("ra.col.attribution")} empty={empty} rows={trace.data.attribution} rowKey={(r) => String(r.version)} columns={[{ key: "v", header: t("ra.col.version"), cell: (r) => r.version }, { key: "s", header: t("ra.col.source"), cell: (r) => r.source }, { key: "st", header: t("ra.col.status"), cell: (r) => r.status }]} />
              <DataTable caption={t("ra.col.quotations")} empty={empty} rows={trace.data.quotations} rowKey={(r) => r.quotationId} columns={[{ key: "v", header: t("ra.col.version"), cell: (r) => r.revision }, { key: "st", header: t("ra.col.status"), cell: (r) => r.status }, { key: "a", header: t("ra.col.amount"), cell: (r) => money(r.patientPayableMinor, r.currency) }]} />
              <DataTable caption={t("ra.col.evidence")} empty={empty} rows={trace.data.evidence} rowKey={(r) => r.id} columns={[{ key: "c", header: t("ra.col.category"), cell: (r) => r.category }, { key: "s", header: t("ra.col.source"), cell: (r) => r.sourceKind }, { key: "k", header: t("ra.col.claim"), cell: (r) => r.claim }, { key: "at", header: t("ra.col.when"), cell: (r) => when(r.occurredAt) }]} />
              <DataTable caption={t("ra.col.fees")} empty={empty} rows={trace.data.fees} rowKey={(r) => r.id} columns={[{ key: "g", header: t("ra.col.agreement"), cell: (r) => <bdi>{r.agreementKey}</bdi> }, { key: "st", header: t("ra.col.status"), cell: (r) => r.state }, { key: "a", header: t("ra.col.amount"), cell: (r) => money(r.amountMinor, r.currency) }, { key: "c", header: t("ra.col.collected"), cell: (r) => money(r.collectedMinor, r.currency) }]} />
              <CaseCommands key={trace.data.case.id} trace={trace.data} />
              <DataTable caption={t("ra.col.history")} empty={empty} rows={trace.data.feeEvents} rowKey={(r) => r.id} columns={[{ key: "k", header: t("ra.col.status"), cell: (r) => r.kind }, { key: "at", header: t("ra.col.when"), cell: (r) => when(r.at) }, { key: "l", header: t("ra.col.ledger"), cell: (r) => <bdi>{r.ledgerKey ?? t("ra.notPosted")}</bdi> }]} />
            </section>
          )}
        </TabsContent>

        <TabsContent value="exceptions">
          <DataTable caption={t("ra.tabs.exceptions")} empty={empty} rows={d.queues.exceptions} rowKey={(r) => r.id}
            columns={[
              { key: "sev", header: t("ra.col.severity"), cell: (r) => <StatusChip tone={SEVERITY[r.severity]}>{t(`ra.severity.${r.severity}`)}</StatusChip> },
              { key: "rule", header: t("ra.col.rule"), cell: (r) => r.ruleId },
              { key: "cat", header: t("ra.col.category"), cell: (r) => r.category },
              { key: "exp", header: t("ra.col.exposure"), cell: (r) => (r.currency ? money(r.exposureMinor, r.currency) : t("ra.unknown")) },
              { key: "ev", header: t("ra.col.evidence"), cell: (r) => <code className="block max-w-sm break-all text-xs" dir="ltr">{JSON.stringify(r.evidence)}</code> },
              { key: "go", header: "", cell: (r) => (r.investigationId ? <span>{t("ra.underReview")}</span> : <Button size="sm" variant="outline" disabled={investigate.isPending} onClick={() => investigate.mutate({ alertId: r.id, note: t("ra.openedNote") }, { onError })}>{t("ra.investigate")}</Button>) },
            ]} />
        </TabsContent>

        <TabsContent value="investigations" className="space-y-3">
          <DataTable caption={t("ra.tabs.investigations")} empty={empty} rows={d.queues.investigations} rowKey={(r) => r.id}
            columns={[{ key: "s", header: t("ra.col.status"), cell: (r) => r.state }, { key: "c", header: t("ra.col.case"), cell: (r) => <bdi>{r.caseId}</bdi> }, { key: "a", header: t("ra.col.assignee"), cell: (r) => <bdi>{r.assigneeSub ?? t("ra.unknown")}</bdi> }, { key: "o", header: t("ra.col.when"), cell: (r) => when(r.openedAt) }]} />
          <DataTable caption={t("ra.m.disputes")} empty={empty} rows={d.queues.disputes} rowKey={(r) => r.id}
            columns={[{ key: "k", header: t("ra.col.category"), cell: (r) => r.kind }, { key: "s", header: t("ra.col.status"), cell: (r) => r.state }, { key: "c", header: t("ra.col.case"), cell: (r) => <bdi>{r.caseId}</bdi> }, { key: "d", header: t("ra.col.due"), cell: (r) => when(r.reviewDueAt) }]} />
        </TabsContent>

        <TabsContent value="statements">
          <DataTable caption={t("ra.tabs.statements")} empty={empty} rows={d.queues.statements} rowKey={(r) => r.id}
            columns={[
              { key: "p", header: t("ra.col.partner"), cell: (r) => <bdi>{r.partnerRef}</bdi> },
              { key: "per", header: t("ra.col.period"), cell: (r) => <bdi dir="ltr">{r.periodStart.slice(0, 10)} – {r.periodEnd.slice(0, 10)}</bdi> },
              { key: "c", header: t("ra.col.amount"), cell: (r) => money(r.closingMinor, r.currency) },
              { key: "rej", header: t("ra.col.rejectedLines"), cell: (r) => r.rejectedLines },
              { key: "go", header: "", cell: (r) => (
                <span className="flex gap-2">
                  <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true }, { onError })}>{t("ra.approve")}</Button>
                  <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: false }, { onError })}>{t("ra.reject")}</Button>
                </span>
              ) },
            ]} />
        </TabsContent>

        <TabsContent value="agreements"><AgreementsPanel /></TabsContent>

        <TabsContent value="deadlines" className="space-y-3">
          <DataTable caption={t("ra.settlementDeadlines")} empty={empty} rows={d.queues.settlementDeadlines} rowKey={(r) => r.feeId}
            columns={[{ key: "c", header: t("ra.col.case"), cell: (r) => <bdi>{r.caseId}</bdi> }, { key: "d", header: t("ra.col.due"), cell: (r) => when(r.dueAt) }, { key: "a", header: t("ra.col.amount"), cell: (r) => money(r.outstandingMinor, r.currency) }]} />
          <DataTable caption={t("ra.contractExpiry")} empty={empty} rows={d.queues.contractExpiry} rowKey={(r) => r.id}
            columns={[{ key: "k", header: t("ra.col.agreement"), cell: (r) => <bdi>{r.agreementKey}</bdi> }, { key: "d", header: t("ra.col.due"), cell: (r) => when(r.effectiveTo) }]} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
