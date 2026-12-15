import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, CircleDashed, Hand, Lock, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/auth/AuthProvider";
import { ApiError } from "@/api/errors";
import { useDocumentIntelligence, useLicenceAdvice, usePartnerAction, usePartnerAudit, usePartnerConnection, type GovernmentRegistryGate, type PartnerDetail, type PartnerStep } from "@/api/partnerOnboarding";
import { CardSkeleton, ErrorState } from "@/components/states";
import { PageHeader, StatusChip } from "@/components/kit";
import { formatDateTime } from "@/lib/format";
import { PARTNER_TONE } from "./PartnerOnboardingPage";

const ICON = { DONE: CheckCircle2, WARN: AlertTriangle, FAILED: XCircle, PENDING: CircleDashed, ACTION: Hand, LOCKED: Lock } as const;
const TONE = { DONE: "text-success", WARN: "text-warning", FAILED: "text-destructive", PENDING: "text-muted-foreground", ACTION: "text-primary", LOCKED: "text-muted-foreground" } as const;

/** One wizard step. AUTO steps run themselves; HUMAN steps in ACTION state are highlighted and carry their own form. */
function StepCard({ step, d, id }: { step: PartnerStep; d: PartnerDetail; id: string }) {
  const { t } = useTranslation(); const { user } = useAuth(); const act = usePartnerAction(id);
  const [text, setText] = useState(""); const [mode, setMode] = useState<"STANDARD" | "ORG_OVERRIDE">("STANDARD");
  const isSuper = !!user?.roles.includes("super_admin"); const me = user?.sub;
  const Icon = ICON[step.state]; const human = step.type === "HUMAN"; const live = ["LIVE", "REJECTED"].includes(d.status);
  const run = (path: string, body?: unknown, ok?: string) => act.mutate({ path, body }, { onSuccess: () => ok && toast.success(ok), onError: (e) => toast.error(e instanceof ApiError ? t(`pob.err.${e.code}`, { defaultValue: e.message }) : t("pob.err.generic")) });
  const actionable = human && step.state === "ACTION" && !live;
  const fail = step.state === "FAILED" || step.state === "WARN";
  const detailRows = Object.entries((step.detail ?? {}) as Record<string, unknown>).filter(([k, v]) => k !== "gates" && k !== "states" && (typeof v === "number" || typeof v === "string" || Array.isArray(v)));
  const gates = (step.detail?.gates ?? []) as Array<{ flag: string; satisfied: boolean }>;
  return (
    <li className={`rounded-2xl border bg-card p-4 ${actionable ? "ring-2 ring-primary/40" : ""}`} data-testid={`step-${step.key}`} data-state={step.state} data-type={step.type}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon className={`h-5 w-5 ${TONE[step.state]}`} aria-hidden="true" />
        <b>{t(`pob.step.${step.key}.title`)}</b>
        <Badge variant={human ? "info" : "secondary"}>{human ? t("pob.human") : t("pob.auto")}</Badge>
        {actionable && <Badge variant="warning" data-testid="action-needed">{t("pob.actionNeeded")}</Badge>}
        <span className="sr-only">{t(`pob.state.${step.state}`)}</span>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{t(`pob.step.${step.key}.hint`)}</p>
      {step.code && fail && <p className="mt-1 text-sm" data-testid={`code-${step.key}`}>{t(`pob.code.${step.code}`, { defaultValue: step.code })}</p>}
      {step.code && !fail && step.state === "ACTION" && <p className="mt-1 text-sm">{t(`pob.code.${step.code}`, { defaultValue: step.code })}</p>}
      {detailRows.length > 0 && step.type === "AUTO" && <p className="mt-1 text-xs text-muted-foreground" dir="ltr">{detailRows.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join(" · ")}</p>}
      {gates.length > 0 && <ul className="mt-2 space-y-1 text-sm">{gates.map((g) => <li key={g.flag} className="flex items-center gap-2"><code dir="ltr">{g.flag}</code><StatusChip tone={g.satisfied ? "success" : "warning"}>{g.satisfied ? t("pob.gateOk") : t("pob.gateOpen")}</StatusChip></li>)}</ul>}
      {step.key === "launch_gate" && step.state === "ACTION" && <p className="mt-2 text-sm" data-testid="gate-note">{t("pob.gateNote")} <Link className="font-semibold underline" to="/flags">{t("pob.openFlags")}</Link></p>}
      {actionable && step.key === "review_documents" && <div className="mt-3 flex flex-wrap gap-2"><Input aria-label={t("pob.note")} placeholder={t("pob.note")} className="w-64" dir="auto" value={text} onChange={(e) => setText(e.target.value)} /><Button disabled={act.isPending} onClick={() => run("steps/review_documents", { note: text || undefined }, t("pob.saved"))} data-testid="act-docs">{t("pob.step.review_documents.action")}</Button></div>}
      {actionable && step.key === "verify_licence" && <div className="mt-3 flex flex-wrap gap-2"><Input aria-label={t("pob.licenceRef")} placeholder={t("pob.licenceRef")} className="w-64" dir="ltr" value={text} onChange={(e) => setText(e.target.value)} data-testid="licence-ref" /><Button disabled={act.isPending || text.trim().length < 3} onClick={() => run("steps/verify_licence", { reference: text }, t("pob.saved"))} data-testid="act-licence">{t("pob.step.verify_licence.action")}</Button></div>}
      {actionable && step.key === "fees" && (
        <div className="mt-3 space-y-2">
          <div role="radiogroup" aria-label={t("pob.step.fees.title")} className="flex flex-wrap gap-3 text-sm">
            <label className="flex items-center gap-2"><input type="radio" checked={mode === "STANDARD"} onChange={() => setMode("STANDARD")} />{t("pob.fees.standard")}</label>
            <label className="flex items-center gap-2"><input type="radio" checked={mode === "ORG_OVERRIDE"} onChange={() => setMode("ORG_OVERRIDE")} data-testid="fees-override" />{t("pob.fees.override")} <Link className="underline" to="/policy">{t("pob.openPolicy")}</Link></label>
          </div>
          <div className="flex flex-wrap gap-2"><Input aria-label={t("pob.note")} placeholder={t("pob.note")} className="w-64" dir="auto" value={text} onChange={(e) => setText(e.target.value)} /><Button disabled={act.isPending || (mode === "ORG_OVERRIDE" && !text.trim())} onClick={() => run("steps/fees", { mode, note: text || undefined }, t("pob.saved"))} data-testid="act-fees">{t("pob.step.fees.action")}</Button></div>
        </div>
      )}
      {step.key === "approval" && step.state === "ACTION" && !live && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {d.status !== "AWAITING_APPROVAL" && <Button disabled={act.isPending} onClick={() => run("request-approval", {}, t("pob.requested"))} data-testid="act-request">{t("pob.requestApproval")}</Button>}
          {d.status === "AWAITING_APPROVAL" && isSuper && <Button disabled={act.isPending || me === d.requestedBy} onClick={() => run("approve", {}, t("pob.approved"))} data-testid="act-approve"><ShieldCheck aria-hidden="true" />{t("pob.approve")}</Button>}
          {d.status === "AWAITING_APPROVAL" && me === d.requestedBy && <span className="text-xs text-muted-foreground" data-testid="two-person-note">{t("pob.twoPerson")}</span>}
        </div>
      )}
      {step.key === "go_live" && step.state === "ACTION" && <Button className="mt-3" disabled={act.isPending || d.blockers.length > 0} onClick={() => run("go-live", {}, t("pob.liveDone"))} data-testid="act-go-live">{t("pob.goLive")}</Button>}
    </li>
  );
}

/** EMS/EDA/MOH advisory lookup — never closes verify_licence; live APIs await founder confirmation. */
function LicenceAdvicePanel({ id, registries }: { id: string; registries: GovernmentRegistryGate[] }) {
  const { t } = useTranslation();
  const advice = useLicenceAdvice(id);
  const defaultReg = registries[0]?.registry ?? "EMS";
  const [registry, setRegistry] = useState<"EMS" | "EDA" | "MOH">(defaultReg);
  const [licenceNumber, setLicenceNumber] = useState("");
  const [last, setLast] = useState<string | null>(null);
  return (
    <div className="mt-4 border-t pt-3" data-testid="pob-licence-advice">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.policy.licenceAdvice")}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t("pob.policy.licenceAdviceHint")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <select
          aria-label={t("pob.policy.registry")}
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={registry}
          onChange={(e) => setRegistry(e.target.value as "EMS" | "EDA" | "MOH")}
          data-testid="licence-advice-registry"
        >
          {(["EMS", "EDA", "MOH"] as const).map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        <Input
          aria-label={t("pob.licenceRef")}
          placeholder={t("pob.licenceRef")}
          className="w-48"
          dir="ltr"
          value={licenceNumber}
          onChange={(e) => setLicenceNumber(e.target.value)}
          data-testid="licence-advice-number"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={advice.isPending || licenceNumber.trim().length < 3}
          data-testid="act-licence-advice"
          onClick={() =>
            advice.mutate(
              { registry, licenceNumber: licenceNumber.trim() },
              {
                onSuccess: (r) => {
                  const reg = r.governmentRegistry?.registry ?? registry;
                  setLast(`${reg}: ${r.recommendation} (${r.result})`);
                  toast.success(t("pob.policy.licenceAdviceDone", { rec: r.recommendation }));
                },
                onError: (e) => toast.error(e instanceof ApiError ? t(`pob.err.${e.code}`, { defaultValue: e.message }) : t("pob.err.generic")),
              },
            )
          }
        >
          {t("pob.policy.licenceAdviceRun")}
        </Button>
      </div>
      {last && <p className="mt-2 text-sm" data-testid="licence-advice-last" dir="ltr">{last} · {t("pob.policy.manualReview")}</p>}
    </div>
  );
}

/** E09 document-intelligence fixture runner — advisory only; never ticks human licence/docs steps. */
function DocumentIntelPanel({ id, verification }: { id: string; verification: PartnerDetail["verification"] }) {
  const { t } = useTranslation();
  const di = useDocumentIntelligence(id);
  const [label, setLabel] = useState("licence.pdf");
  const last = verification?.documentIntelligence ?? null; // OB-13: only the Kiorly-held record, never the partner's readiness snapshot
  return (
    <div className="mt-4 border-t pt-3" data-testid="pob-doc-intel">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.policy.docIntel")}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t("pob.policy.docIntelHint")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Input aria-label={t("pob.policy.docIntelLabel")} placeholder="licence.pdf or licence#blur" className="w-64" dir="ltr" value={label} onChange={(e) => setLabel(e.target.value)} data-testid="doc-intel-label" />
        <Button
          size="sm"
          variant="outline"
          disabled={di.isPending || !label.trim()}
          data-testid="act-doc-intel"
          onClick={() =>
            di.mutate(
              { documentRef: `ops-${id.slice(0, 8)}`, mimeType: label.includes(".pdf") ? "application/pdf" : "image/jpeg", byteLength: 48_000, label: label.trim() },
              {
                onSuccess: (r) => toast.success(t("pob.policy.docIntelDone", { rec: r.recommendation, q: r.quality })),
                onError: (e) => toast.error(e instanceof ApiError ? t(`pob.err.${e.code}`, { defaultValue: e.message }) : t("pob.err.generic")),
              },
            )
          }
        >
          {t("pob.policy.docIntelRun")}
        </Button>
      </div>
      {last?.recommendation && (
        <p className="mt-2 text-sm" data-testid="doc-intel-last" dir="ltr">
          {last.classification} · {last.quality} · {last.recommendation}
          {last.decisionRequired ? ` · ${t("pob.policy.manualReview")}` : ""}
        </p>
      )}
    </div>
  );
}

/** Partner onboarding wizard: automated checks run themselves, human steps are highlighted, Go live opens only when every gate is green. */
export default function PartnerOnboardingDetailPage() {
  const { id = "" } = useParams(); const { t, i18n } = useTranslation(); const q = usePartnerConnection(id); const audit = usePartnerAudit(id); const act = usePartnerAction(id);
  const [reason, setReason] = useState("");
  if (q.isLoading) return <CardSkeleton rows={4} />; if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data; const locked = ["LIVE", "REJECTED"].includes(d.status);
  const call = (path: string, body?: unknown, ok?: string) => act.mutate({ path, body }, { onSuccess: () => { if (ok) toast.success(ok); setReason(""); }, onError: (e) => toast.error(e instanceof ApiError ? t(`pob.err.${e.code}`, { defaultValue: e.message }) : t("pob.err.generic")) });
  const auto = d.steps.filter((s) => s.type === "AUTO"); const humanSteps = d.steps.filter((s) => s.type === "HUMAN");
  return (
    <div>
      <PageHeader title={<span dir="auto">{i18n.language.startsWith("ar") && d.nameAr ? d.nameAr : d.name}</span>} hint={`${t(`pob.kind.${d.kind}`)} · ${d.market} · ${d.orgRef}`} badge={<StatusChip tone={PARTNER_TONE[d.status] ?? "neutral"}>{t(`pob.st.${d.status}`)}</StatusChip>}
        actions={<Button variant="outline" disabled={act.isPending} onClick={() => call("run-checks", {}, t("pob.checksDone"))} data-testid="act-rerun"><RefreshCw aria-hidden="true" />{t("pob.rerun")}</Button>} />
      <div className="mb-5" role="progressbar" aria-valuenow={d.progress} aria-valuemin={0} aria-valuemax={100} aria-label={t("pob.progress")} data-testid="pob-progress">
        <div className="mb-1 flex justify-between text-sm"><span>{t("pob.progress")}</span><b className="kx-label-num">{d.progress}%</b></div>
        <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${d.progress}%` }} /></div>
        {d.checksRunAt && <p className="mt-1 text-xs text-muted-foreground">{t("pob.lastRun", { at: formatDateTime(d.checksRunAt, i18n.language) })}</p>}
      </div>
      {d.humanActions.length > 0 && !locked && <p className="mb-4 flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm" data-testid="human-banner"><Hand className="h-4 w-4" aria-hidden="true" />{t("pob.humanBanner", { n: d.humanActions.length })}</p>}
      {d.decisionReason && ["CHANGES_REQUESTED", "REJECTED", "PAUSED"].includes(d.status) && <p className="mb-4 rounded-xl border p-3 text-sm" dir="auto">{t("pob.reasonLabel")}: {d.decisionReason}</p>}
      {d.rotationPending && <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-warning/40 p-3 text-sm" data-testid="rotation"><span>{t("pob.rotationPending")}</span><Button size="sm" disabled={act.isPending} onClick={() => call("apply-rotation", {}, t("pob.saved"))}>{t("pob.applyRotation")}</Button></div>}
      {d.providerPolicy && (
        <section className="mb-5 rounded-2xl border bg-card p-4" data-testid="pob-provider-policy" aria-labelledby="pob-policy-title">
          <h2 id="pob-policy-title" className="text-sm font-semibold">{t("pob.policy.title")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("pob.policy.hint")}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <StatusChip tone={d.providerPolicy.risk.forceManualReview ? "warning" : "success"}>{t("pob.policy.risk", { tier: d.providerPolicy.risk.tier })}</StatusChip>
            <StatusChip tone={d.providerPolicy.straightThroughEligible ? "success" : "neutral"}>{d.providerPolicy.straightThroughEligible ? t("pob.policy.straightThrough") : t("pob.policy.manualReview")}</StatusChip>
            <Badge variant="secondary" dir="ltr">{d.providerPolicy.policyVersion}</Badge>
            <Badge variant="secondary" dir="ltr">{d.providerPolicy.operatingMode}</Badge>
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.policy.documents")}</h3>
              <ul className="mt-1 space-y-1 text-sm" data-testid="pob-policy-docs">
                {d.providerPolicy.documents.filter((x) => x.required).map((doc) => (
                  <li key={doc.key} dir="ltr"><code>{doc.key}</code> <span className="text-muted-foreground">({doc.kind})</span></li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.policy.credentials")}</h3>
              <ul className="mt-1 space-y-1 text-sm" data-testid="pob-policy-creds">
                {d.providerPolicy.credentials.filter((x) => x.required).map((cred) => (
                  <li key={cred.key} dir="ltr"><code>{cred.key}</code>{cred.registry ? <span className="text-muted-foreground"> · {cred.registry}</span> : null}</li>
                ))}
              </ul>
            </div>
          </div>
          {d.governmentRegistries && d.governmentRegistries.length > 0 && (
            <div className="mt-4 border-t pt-3" data-testid="pob-gov-registries">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.policy.govTitle")}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{t("pob.policy.govHint")}</p>
              <ul className="mt-2 space-y-1 text-sm">
                {d.governmentRegistries.map((g) => (
                  <li key={g.registry} className="flex flex-wrap items-center gap-2" data-testid={`gov-reg-${g.registry}`}>
                    <code dir="ltr">{g.registry}</code>
                    <StatusChip tone={g.liveIntegrationAllowed ? "success" : "warning"}>{t(`pob.policy.govStatus.${g.integrationStatus}`)}</StatusChip>
                    <span className="text-xs text-muted-foreground">{t("pob.policy.manualReview")}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!locked && <LicenceAdvicePanel id={id} registries={d.governmentRegistries ?? []} />}
          {!locked && <DocumentIntelPanel id={id} verification={d.verification} />}
        </section>
      )}
      <Tabs defaultValue="steps">
        <TabsList><TabsTrigger value="steps" data-testid="tab-steps">{t("pob.tab.steps")}</TabsTrigger><TabsTrigger value="audit" data-testid="tab-audit">{t("pob.tab.audit")}</TabsTrigger></TabsList>
        <TabsContent value="steps">
          <h2 className="mb-2 mt-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.autoSection")}</h2>
          <ul className="space-y-3" data-testid="auto-steps">{auto.map((s) => <StepCard key={s.key} step={s} d={d} id={id} />)}</ul>
          <h2 className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t("pob.humanSection")}</h2>
          <ul className="space-y-3" data-testid="human-steps">{humanSteps.map((s) => <StepCard key={s.key} step={s} d={d} id={id} />)}</ul>
          {d.blockers.length > 0 && !locked && <p className="mt-4 text-sm text-muted-foreground" data-testid="blockers">{t("pob.blockers")}: {d.blockers.map((b) => t(`pob.blocker.${b}`, { defaultValue: b })).join(" · ")}</p>}
          {!locked && (
            <div className="mt-5 flex flex-wrap items-end gap-2 border-t pt-4">
              <Input aria-label={t("pob.reason")} placeholder={t("pob.reason")} className="w-72" dir="auto" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="decision-reason" />
              <Button variant="outline" disabled={act.isPending || !reason.trim()} onClick={() => call("request-changes", { reason }, t("pob.saved"))} data-testid="act-changes">{t("pob.requestChanges")}</Button>
              <Button variant="destructive" disabled={act.isPending || !reason.trim()} onClick={() => call("reject", { reason }, t("pob.saved"))} data-testid="act-reject">{t("pob.reject")}</Button>
            </div>
          )}
          {d.status === "LIVE" && <div className="mt-5 flex gap-2"><Input aria-label={t("pob.reason")} placeholder={t("pob.reason")} className="w-72" dir="auto" value={reason} onChange={(e) => setReason(e.target.value)} /><Button variant="outline" disabled={!reason.trim() || act.isPending} onClick={() => call("pause", { reason }, t("pob.saved"))} data-testid="act-pause">{t("pob.pause")}</Button></div>}
          {d.status === "PAUSED" && <Button className="mt-5" variant="outline" disabled={act.isPending} onClick={() => call("resume", {}, t("pob.saved"))} data-testid="act-resume">{t("pob.resume")}</Button>}
        </TabsContent>
        <TabsContent value="audit"><ul className="divide-y rounded-2xl border bg-card text-sm">{(audit.data ?? []).map((a) => <li key={a.id} className="flex flex-wrap justify-between gap-2 p-3"><code dir="ltr">{a.action}</code><span className="text-xs text-muted-foreground" dir="ltr">{a.actor} · {formatDateTime(a.createdAt, i18n.language)}</span></li>)}</ul></TabsContent>
      </Tabs>
    </div>
  );
}
