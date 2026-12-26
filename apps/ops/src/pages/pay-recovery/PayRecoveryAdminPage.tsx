import "@kiorly/ui-components/tokens.css";
import "@kiorly/ui-components/styles.css";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Button, Dialog, EmptyState, KiorlyUIProvider, StatusPill, Table, Tabs, TextField,
  type TableColumn,
} from "@kiorly/ui-components/react";
import { formatMinor } from "@/lib/format";
import { SYNTHETIC_ACTOR_ID, SYNTHETIC_NOW_ISO, SYNTHETIC_PAY_RECOVERY_DATA } from "./payRecoveryFixtures";
import {
  agingSummaryRows, ageBucketLabelKey, blockReasonLabelKey, buildProposalPreview, canApproveItem, canAttemptAction,
  claimStateTone, filterRowsByText, genericStateLabelKey, holdClassLabelKey, holdStateTone, parameterStatusLabelKey, parameterTone,
  policyStatusLabelKey, policyTone, summarizeExposure,
  nextDialogFocusIndex,
  type ActionBlockReason, type ActionPortRequest, type ActionPortResult, type ApprovalRow, type ClaimRow,
  type AgingBucketLine, type ExposureSummaryLine, type HoldRow, type PayRecoveryPageData, type PolicyParameterRow, type PolicyVersionRow, type Tone,
} from "./payRecoveryModel";

export type { ActionPortRequest, ActionPortResult } from "./payRecoveryModel";

export interface PayRecoveryAdminPageProps {
  readonly data?: PayRecoveryPageData;
  readonly flags?: { readonly recoveryEnabled?: boolean; readonly holdsEnabled?: boolean };
  readonly actionPort?: (req: ActionPortRequest) => Promise<ActionPortResult>;
  readonly actorId?: string;
  readonly policyVersionId?: string;
  readonly nowIso?: string;
  readonly initialTab?: string;
}

const DIALOG_FOCUSABLE_SELECTOR = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex=\"-1\"])";
const dialogFocusables = (d: HTMLElement | null): HTMLElement[] =>
  d ? Array.from(d.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR)).filter((el) => el.tabIndex >= 0) : [];

type Tr = (key: string) => string;
const fmtIso = (iso: string) => iso.slice(0, 16).replace("T", " ");

interface PendingDialog {
  readonly req: ActionPortRequest;
  readonly moneyMoving: boolean;
  readonly flagOn: boolean;
}

const actionLabelKey = (code: string): string => {
  if (code === "POLICY_PUBLISH_PROPOSE") return "policyActionPropose";
  if (code === "CLAIM_REVIEW") return "reviewAction";
  if (code === "WRITE_OFF_PROPOSE") return "writeOffAction";
  if (code === "HOLD_REVIEW") return "reviewHoldAction";
  if (code === "HOLD_PARTIAL_RELEASE_PROPOSE") return "partialReleaseAction";
  return "approveAction";
};

export default function PayRecoveryAdminPage(props: PayRecoveryAdminPageProps) {
  const { t, i18n } = useTranslation();
  const tr: Tr = (k) => t(`recoveryDesk.${k}`);
  const lang = i18n.language || "en";
  const isAr = lang.startsWith("ar");
  const dir = isAr ? "rtl" : "ltr";

  const data = props.data ?? SYNTHETIC_PAY_RECOVERY_DATA;
  const isPreview = !props.data;
  const recoveryOn = props.flags?.recoveryEnabled !== false;
  const holdsOn = props.flags?.holdsEnabled !== false;
  const actorId = props.actorId ?? SYNTHETIC_ACTOR_ID;
  const policyVersionId = props.policyVersionId ?? (data.policies[0]?.id ?? "policy-none");
  const nowIso = props.nowIso ?? SYNTHETIC_NOW_ISO;

  const [tab, setTab] = useState(props.initialTab ?? "overview");
  const [qPolicies, setQPolicies] = useState("");
  const [qClaims, setQClaims] = useState("");
  const [qHolds, setQHolds] = useState("");
  const [pending, setPending] = useState<PendingDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; code: string } | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const wasDialogOpenRef = useRef(false);
  const busyRef = useRef(busy);
  useEffect(() => { busyRef.current = busy; }, [busy]);
  const dialogOpen = pending !== null;

  useEffect(() => {
    if (!dialogOpen) return;
    const d = dialogRef.current;
    const initial = dialogFocusables(d)[0];
    if (initial) initial.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!busyRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setPending(null);
        }
        return;
      }
      if (e.key !== "Tab") return;
      const els = dialogFocusables(dialogRef.current);
      const next = nextDialogFocusIndex(els.indexOf(document.activeElement as HTMLElement), e.shiftKey ? -1 : 1, els.length);
      e.preventDefault();
      if (next >= 0) els[next]?.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [dialogOpen]);

  useEffect(() => {
    if (dialogOpen) {
      wasDialogOpenRef.current = true;
    } else if (wasDialogOpenRef.current) {
      wasDialogOpenRef.current = false;
      const target = returnFocusRef.current;
      if (target && target.isConnected) target.focus();
    }
  }, [dialogOpen]);

  const money = (minor: number, currency: string) => <span dir="ltr" data-testid="ltr-money">{formatMinor(minor, lang, currency)}</span>;
  const pill = (label: string, pillTone: Tone, status?: string) => <StatusPill tone={pillTone} {...(status ? { status } : {})} dot={false}>{label}</StatusPill>;
  const reasonText = (code: ActionBlockReason) => tr(blockReasonLabelKey(code));

  const openDialog = (code: string, subjectRef: string, moneyMoving: boolean, flagOn: boolean, pv = policyVersionId) => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOutcome(null);
    setPending({ req: { actionCode: code, subjectRef, actorId, policyVersionId: pv, requestedAtIso: nowIso }, moneyMoving, flagOn });
  };

  const dialogGate = pending
    ? canAttemptAction({ moneyMoving: pending.moneyMoving, gate: data.gate, flagOn: pending.flagOn, portAvailable: !!props.actionPort })
    : { allowed: false, reasonCode: "PORT_UNAVAILABLE" as const };

  const submitAction = async () => {
    if (!pending || !dialogGate.allowed || !props.actionPort || busy) return;
    setBusy(true);
    try {
      const r = await props.actionPort(pending.req);
      setOutcome(r.ok ? { ok: true, code: r.code || "OK" } : { ok: false, code: r.code || "REFUSED" });
      if (r.ok) setPending(null);
    } catch {
      setOutcome({ ok: false, code: "PORT_REJECTED" });
    } finally {
      setBusy(false);
    }
  };

  const policyCols: TableColumn<PolicyVersionRow>[] = [
    { id: "country", header: tr("countryCol"), cell: (r) => <span dir="ltr">{r.country}</span>, sortable: true, sortValue: (r) => r.country },
    { id: "version", header: tr("versionCol"), numeric: true, cell: (r) => <span dir="ltr">{r.version}</span> },
    { id: "status", header: tr("statusCol"), cell: (r) => pill(tr(policyStatusLabelKey(r.status)), policyTone(r.status)) },
    { id: "maker", header: tr("makerCol"), cell: (r) => <code dir="ltr">{r.makerId}</code> },
    { id: "checker", header: tr("checkerCol"), cell: (r) => (r.checkerId ? <code dir="ltr">{r.checkerId}</code> : tr("na")) },
    { id: "updated", header: tr("timeCol"), cell: (r) => <span dir="ltr">{fmtIso(r.updatedAtIso)}</span> },
  ];

  const paramCols: TableColumn<PolicyParameterRow>[] = [
    { id: "key", header: tr("paramKeyCol"), cell: (r) => <code dir="ltr">{r.key}</code>, rowHeader: true },
    { id: "country", header: tr("countryCol"), cell: (r) => <span dir="ltr">{r.country}</span> },
    { id: "val", header: tr("paramValueCol"), cell: (r) => (r.valueSummary ? <span dir="ltr">{r.valueSummary}</span> : <em>{tr("noValueSet")}</em>) },
    { id: "validation", header: tr("paramValidationCol"), cell: (r) => pill(tr(parameterStatusLabelKey(r.validation)), parameterTone(r.validation)) },
    { id: "counsel", header: tr("counselRefCol"), cell: (r) => (r.counselRef ? <code dir="ltr">{r.counselRef}</code> : tr("na")) },
  ];

  const claimCols: TableColumn<ClaimRow>[] = [
    { id: "id", header: tr("claimIdCol"), cell: (r) => <code dir="ltr">{r.id}</code>, rowHeader: true, sortable: true, sortValue: (r) => r.id },
    { id: "country", header: tr("countryCol"), cell: (r) => <span dir="ltr">{r.country}</span> },
    { id: "amount", header: tr("amountCol"), numeric: true, cell: (r) => money(r.amountMinor, r.currency) },
    { id: "state", header: tr("statusCol"), cell: (r) => pill(tr(genericStateLabelKey(r.state)), claimStateTone(r.state)) },
    { id: "age", header: tr("ageCol"), numeric: true, cell: (r) => <span dir="ltr">{r.ageDays}</span> },
    { id: "ledger", header: tr("ledgerLinksCol"), numeric: true, cell: (r) => <span dir="ltr">{r.ledgerTxCount}</span> },
    {
      id: "actions", header: tr("actionsCol"), cell: (r) => {
        const review = canAttemptAction({ moneyMoving: false, gate: data.gate, flagOn: recoveryOn, portAvailable: !!props.actionPort });
        const wo = canAttemptAction({ moneyMoving: true, gate: data.gate, flagOn: recoveryOn, portAvailable: !!props.actionPort });
        return (
          <div className="flex flex-wrap gap-2">
            <div>
              <Button type="button" size="sm" variant="outline" disabled={!review.allowed} data-testid={`review-${r.id}`} onClick={() => openDialog("CLAIM_REVIEW", r.id, false, recoveryOn, r.policyVersionId)}>{tr("reviewAction")}</Button>
              {!review.allowed ? <div className="text-xs">{reasonText(review.reasonCode)}</div> : null}
            </div>
            <div>
              <Button type="button" size="sm" variant="secondary" disabled={!wo.allowed} data-testid={`writeoff-${r.id}`} onClick={() => openDialog("WRITE_OFF_PROPOSE", r.id, true, recoveryOn, r.policyVersionId)}>{tr("writeOffAction")}</Button>
              {!wo.allowed ? <div className="text-xs" data-testid={`writeoff-reason-${r.id}`}>{reasonText(wo.reasonCode)}</div> : null}
            </div>
          </div>
        );
      },
    },
  ];

  const holdCols: TableColumn<HoldRow>[] = [
    { id: "id", header: tr("holdIdCol"), cell: (r) => <code dir="ltr">{r.id}</code>, rowHeader: true },
    { id: "class", header: tr("holdClassCol"), cell: (r) => tr(holdClassLabelKey(r.holdClass)) },
    { id: "amount", header: tr("amountCol"), numeric: true, cell: (r) => money(r.amountMinor, r.currency) },
    { id: "state", header: tr("statusCol"), cell: (r) => pill(tr(genericStateLabelKey(r.state)), holdStateTone(r.state)) },
    { id: "reviewDue", header: tr("reviewDueCol"), cell: (r) => <span dir="ltr">{fmtIso(r.reviewDueIso)}</span> },
    {
      id: "actions", header: tr("actionsCol"), cell: (r) => {
        const review = canAttemptAction({ moneyMoving: false, gate: data.gate, flagOn: holdsOn, portAvailable: !!props.actionPort });
        const rel = canAttemptAction({ moneyMoving: true, gate: data.gate, flagOn: holdsOn, portAvailable: !!props.actionPort });
        return (
          <div className="flex flex-wrap gap-2">
            <div>
              <Button type="button" size="sm" variant="outline" disabled={!review.allowed} onClick={() => openDialog("HOLD_REVIEW", r.id, false, holdsOn)}>{tr("reviewHoldAction")}</Button>
              {!review.allowed ? <div className="text-xs">{reasonText(review.reasonCode)}</div> : null}
            </div>
            <div>
              <Button type="button" size="sm" variant="secondary" disabled={!rel.allowed} data-testid={`release-${r.id}`} onClick={() => openDialog("HOLD_PARTIAL_RELEASE_PROPOSE", r.id, true, holdsOn)}>{tr("partialReleaseAction")}</Button>
              {!rel.allowed ? <div className="text-xs">{reasonText(rel.reasonCode)}</div> : null}
            </div>
          </div>
        );
      },
    },
  ];

  const approvalCols: TableColumn<ApprovalRow>[] = [
    { id: "id", header: tr("approvalIdCol"), cell: (r) => <code dir="ltr">{r.id}</code>, rowHeader: true },
    { id: "kind", header: tr("approvalKindCol"), cell: (r) => <code dir="ltr">{r.kind}</code> },
    { id: "subject", header: tr("subjectCol"), cell: (r) => <code dir="ltr">{r.subjectRef}</code> },
    { id: "maker", header: tr("makerCol"), cell: (r) => <code dir="ltr">{r.makerId}</code> },
    { id: "state", header: tr("statusCol"), cell: (r) => pill(tr(genericStateLabelKey(r.state)), r.state === "PENDING" ? "info" : "neutral") },
    {
      id: "actions", header: tr("actionsCol"), cell: (r) => {
        const d = canApproveItem(r, actorId, data.gate, true, !!props.actionPort);
        return (
          <div>
            <Button type="button" size="sm" variant="primary" disabled={!d.allowed} data-testid={`approve-${r.id}`} onClick={() => openDialog("APPROVE_ITEM", r.id, r.moneyMoving, true)}>{tr("approveAction")}</Button>
            {!d.allowed ? <div className="text-xs" data-testid={`approve-reason-${r.id}`}>{tr(blockReasonLabelKey(d.reasonCode))}</div> : null}
          </div>
        );
      },
    },
  ];

  const exposure = summarizeExposure(data.claims, data.holds);
  const exposureCols: TableColumn<ExposureSummaryLine>[] = [
    { id: "cur", header: tr("currencyCol"), cell: (r) => <span dir="ltr">{r.currency}</span>, rowHeader: true },
    { id: "claimMinor", header: tr("exposureClaims"), numeric: true, cell: (r) => money(r.claimMinor, r.currency) },
    { id: "holdMinor", header: tr("exposureHolds"), numeric: true, cell: (r) => money(r.holdMinor, r.currency) },
    { id: "claimCount", header: tr("claimCount"), numeric: true, cell: (r) => <span dir="ltr">{r.claimCount}</span> },
    { id: "holdCount", header: tr("holdCount"), numeric: true, cell: (r) => <span dir="ltr">{r.holdCount}</span> },
  ];

  const buckets = agingSummaryRows(data.claims);
  const ageCols: TableColumn<AgingBucketLine>[] = [
    { id: "cur", header: tr("currencyCol"), cell: (r) => <span dir="ltr">{r.currency}</span> },
    { id: "b", header: tr("agingBucketCol"), cell: (r) => tr(ageBucketLabelKey(r.bucket)), rowHeader: true },
    { id: "n", header: tr("claimCount"), numeric: true, cell: (r) => <span dir="ltr">{r.count}</span> },
    { id: "m", header: tr("amountCol"), numeric: true, cell: (r) => money(r.amountMinor, r.currency) },
  ];

  const auditCols: TableColumn<PayRecoveryPageData["audit"][number]>[] = [
    { id: "at", header: tr("timeCol"), cell: (r) => <span dir="ltr">{r.atIso}</span>, sortable: true, sortValue: (r) => r.atIso },
    { id: "actor", header: tr("actorCol"), cell: (r) => <code dir="ltr">{r.actorId}</code> },
    { id: "action", header: tr("actionCodeCol"), cell: (r) => <code dir="ltr">{r.actionCode}</code> },
    { id: "reason", header: tr("reasonCodeCol"), cell: (r) => <code dir="ltr">{r.reasonCode}</code> },
  ];

  const fPolicies = filterRowsByText(data.policies, qPolicies, (r) => [r.id, r.country, r.status, r.makerId]);
  const fClaims = filterRowsByText(data.claims, qClaims, (r) => [r.id, r.country, r.state, r.currency]);
  const fHolds = filterRowsByText(data.holds, qHolds, (r) => [r.id, r.country, r.holdClass, r.state]);
  const preview = pending ? buildProposalPreview(pending.req) : null;

  const items = [
    {
      id: "overview", label: tr("tabOverview"), panel: (
        <div className="space-y-4" data-testid="panel-overview">
          <section aria-label={tr("gateTitle")} className="rounded-xl border p-4 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <strong>{tr("gateTitle")}</strong>
              {pill(tr(data.gate.state === "ACTIVE" ? "gateActiveLabel" : "gateInactiveLabel"), data.gate.state === "ACTIVE" ? "success" : "warning", data.gate.state)}
            </div>
            <p>{tr(data.gate.state === "ACTIVE" ? "gateActiveNote" : "gateInactiveNote")}</p>
            {data.gate.missingKeys.length ? (
              <div><span>{tr("gateMissingLabel")} </span><ul className="list-disc ps-5">{data.gate.missingKeys.map((k) => <li key={k}><code dir="ltr">{k}</code></li>)}</ul></div>
            ) : null}
          </section>
          <Table caption={tr("exposureTitle")} captionHidden columns={exposureCols} rows={exposure} getRowId={(r) => r.currency} empty={<EmptyState title={tr("emptyFiltered")} />} />
          <Table caption={tr("agingTitle")} captionHidden columns={ageCols} rows={buckets} getRowId={(r) => `${r.currency}:${r.bucket}`} />
        </div>
      ),
    },
    {
      id: "policies", label: tr("tabPolicies"), panel: (
        <div className="space-y-3" data-testid="panel-policies">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <TextField label={tr("searchLabel")} placeholder={tr("searchPlaceholder")} value={qPolicies} onChange={(e) => setQPolicies(e.target.value)} />
            <Button type="button" variant="primary" data-testid="propose-policy" disabled={!props.actionPort} onClick={() => openDialog("POLICY_PUBLISH_PROPOSE", "new-policy-draft", false, recoveryOn)}>
              {tr("policyActionPropose")}
            </Button>
          </div>
          {!props.actionPort ? <p className="text-sm">{tr("reasonPortUnavailable")}</p> : null}
          <Table caption={tr("tabPolicies")} captionHidden columns={policyCols} rows={fPolicies} getRowId={(r) => r.id} empty={<EmptyState title={tr("emptyFiltered")} />} />
        </div>
      ),
    },
    {
      id: "parameters", label: tr("tabParameters"), panel: (
        <div className="space-y-3" data-testid="panel-parameters">
          <p className="text-sm">{tr("parametersNote")}</p>
          <Table caption={tr("tabParameters")} captionHidden columns={paramCols} rows={data.parameters} getRowId={(r) => `${r.country}:${r.key}`} />
        </div>
      ),
    },
    {
      id: "claims", label: tr("tabClaims"), panel: recoveryOn ? (
        <div className="space-y-3" data-testid="panel-claims">
          <p className="text-sm">{tr("moneyBlockedExplain")}</p>
          <TextField label={tr("searchLabel")} placeholder={tr("searchPlaceholder")} value={qClaims} onChange={(e) => setQClaims(e.target.value)} />
          <Table caption={tr("tabClaims")} captionHidden columns={claimCols} rows={fClaims} getRowId={(r) => r.id} empty={<EmptyState title={tr("emptyFiltered")} />} />
        </div>
      ) : <EmptyState title={tr("flagOffRecovery")} />,
    },
    {
      id: "holds", label: tr("tabHolds"), panel: (
        <div className="space-y-3" data-testid="panel-holds">
          {!holdsOn ? <p className="text-sm">{tr("flagOffHolds")}</p> : <p className="text-sm">{tr("moneyBlockedExplain")}</p>}
          <TextField label={tr("searchLabel")} placeholder={tr("searchPlaceholder")} value={qHolds} onChange={(e) => setQHolds(e.target.value)} />
          <Table caption={tr("tabHolds")} captionHidden columns={holdCols} rows={fHolds} getRowId={(r) => r.id} empty={<EmptyState title={tr("emptyFiltered")} />} />
        </div>
      ),
    },
    {
      id: "reconciliation", label: tr("tabReconciliation"), panel: (
        <div className="space-y-3" data-testid="panel-reconciliation">
          {pill(tr("reconPendingBadge"), "warning")}
          <p>{tr("reconPendingNote")}</p>
          <Table caption={tr("exposureTitle")} captionHidden columns={exposureCols} rows={exposure} getRowId={(r) => r.currency} />
        </div>
      ),
    },
    {
      id: "approvals", label: tr("tabApprovals"), panel: (
        <div className="space-y-3" data-testid="panel-approvals">
          <p className="text-sm">{tr("approvalsNote")}</p>
          <Table caption={tr("tabApprovals")} captionHidden columns={approvalCols} rows={data.approvals} getRowId={(r) => r.id} />
        </div>
      ),
    },
    {
      id: "audit", label: tr("tabAudit"), panel: (
        <div className="space-y-3" data-testid="panel-audit">
          <Table caption={tr("tabAudit")} captionHidden columns={auditCols} rows={data.audit} getRowId={(r) => r.id} />
        </div>
      ),
    },
  ];

  return (
    <KiorlyUIProvider lang={lang} dir={dir}>
      <div dir={dir} className="space-y-4 p-4" data-testid="pay-recovery-admin" data-gate-state={data.gate.state}>
        <header className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold">{tr("title")}</h1>
            {isPreview ? pill(tr("previewBadge"), "info") : null}
          </div>
          <p>{tr("subtitle")}</p>
          <Link to="/pay-control" data-testid="pay-recovery-back-link" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline">{t("pcc.title")}</Link>
          {isPreview ? <p className="text-sm" data-testid="preview-banner">{tr("previewBanner")}</p> : null}
        </header>
        {outcome ? (
          <div role="status" aria-live="polite" data-testid="action-outcome" className="rounded-xl border p-3">
            <span>{tr(outcome.ok ? "actionSuccess" : "actionFailed")} </span><code dir="ltr">{outcome.code}</code>
          </div>
        ) : null}
        <Tabs label={tr("tabsAria")} items={items} value={tab} onValueChange={setTab} dir={dir} />
        <Dialog
          ref={dialogRef}
          open={pending !== null}
          onOpenChange={(open) => { if (!open && !busy) setPending(null); }}
          title={pending ? tr(actionLabelKey(pending.req.actionCode)) : tr("dialogTitleFallback")}
          description={tr("dialogDescription")}
          closeLabel={tr("dialogCancel")}
          dismissible={!busy}
          data-testid="confirm-dialog"
          footer={(
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setPending(null)}>{tr("dialogCancel")}</Button>
              <Button type="button" variant="primary" disabled={!dialogGate.allowed || busy} loading={busy} loadingLabel={tr("dialogWorking")} data-testid="confirm-action" onClick={() => void submitAction()}>
                {tr("dialogConfirm")}
              </Button>
            </div>
          )}
        >
          {preview ? (
            <div className="space-y-2" data-testid="proposal-preview">
              <p><span>{tr("trailActor")} </span><code dir="ltr">{preview.actorId}</code></p>
              <p><span>{tr("subjectCol")} </span><code dir="ltr">{preview.subjectRef}</code></p>
              <p><span>{tr("policyVersionCol")} </span><code dir="ltr">{preview.policyVersionId}</code></p>
              <p><span>{tr("trailTime")} </span><span dir="ltr">{preview.requestedAtIso}</span></p>
              <p><span>{tr("trailMakerChecker")} </span>{tr("makerCheckerRequired")}</p>
              {!dialogGate.allowed ? <p role="note" data-testid="dialog-block-reason">{reasonText(dialogGate.reasonCode)}</p> : null}
            </div>
          ) : null}
        </Dialog>
      </div>
    </KiorlyUIProvider>
  );
}
