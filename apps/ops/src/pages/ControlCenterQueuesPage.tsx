import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { StatusChip, type Tone } from "@/components/kit";
import { ExceptionTopList } from "@/components/ExceptionTopList";
import { CardSkeleton, ErrorState } from "@/components/states";
import { Card, Figures, arr, num, pending, useAge, useDash, when } from "@/components/dash/Dash";
import { ApiError } from "@/api/errors";
import { useAllowedMarkets, useQueueBoard, type BoardFilters, type BoardItem, type SlaState, type Workspace } from "@/api/opsQueueBoard";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

const select = "h-11 rounded-lg border bg-background px-3 text-sm";
const WORKSPACES: readonly Workspace[] = ["global", "marketplace", "business"];
const SLA_TONE: Record<SlaState, Tone> = { BREACHED: "danger", AT_RISK: "warning", ON_TRACK: "success", NO_SLA: "neutral" };

const readFilters = (p: URLSearchParams): BoardFilters => {
  const f: BoardFilters = {};
  const ws = p.get("workspace"); if (ws && (WORKSPACES as readonly string[]).includes(ws)) f.workspace = ws as Workspace;
  const owner = p.get("owner"); if (owner === "mine" || owner === "unassigned") f.owner = owner;
  const sla = p.get("sla"); if (sla === "breached" || sla === "at_risk") f.sla = sla;
  const market = p.get("market"); if (market && /^[A-Z]{2}$/.test(market)) f.market = market;
  return f;
};

/** Unified Operations Center work queues: one board over existing domain queues (counts, owners, SLA badges). No new ticket system; every action opens the domain page. */
export default function ControlCenterQueuesPage() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const board = useQueueBoard(filters);
  const err = board.error instanceof ApiError ? board.error : null;
  // Roles the board API does not serve (scoped department roles) keep the per-queue landing they had.
  if (err && err.status === 403 && (err.code === "FORBIDDEN_ROLE" || err.code === "FORBIDDEN_WORKSPACE")) return <LegacyQueueLanding />;

  const set = (k: keyof BoardFilters, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };

  return (
    <div data-testid="control-center-queues">
      <PageHeader title={t("controlCenter.queues.title")} hint={t("controlCenter.board.hint")} />
      <Filters filters={filters} set={set} />
      {board.isLoading ? <CardSkeleton rows={4} /> : !board.data ? <ErrorState error={board.error} onRetry={() => void board.refetch()} /> : (
        <>
          <Card id="queues-total" title={t("controlCenter.queues.openTotal")} className="mb-4">
            <Figures items={[
              { label: t("controlCenter.queues.openTotal"), value: num(board.data.totals.open), tone: board.data.totals.open > 0 ? "warn" : "ok", testid: "queues-open-total" },
              { label: t("controlCenter.board.totals.breached"), value: num(board.data.totals.breached), tone: board.data.totals.breached > 0 ? "danger" : "ok", testid: "queues-breached-total" },
              { label: t("controlCenter.board.totals.atRisk"), value: num(board.data.totals.atRisk), tone: board.data.totals.atRisk > 0 ? "warn" : "ok", testid: "queues-at-risk-total" },
              { label: t("controlCenter.board.totals.mine"), value: num(board.data.totals.mine), testid: "queues-mine-total" },
              { label: t("controlCenter.board.totals.unassigned"), value: num(board.data.totals.unassigned), tone: board.data.totals.unassigned > 0 ? "warn" : "ok", testid: "queues-unassigned-total" },
            ]} />
          </Card>
          <ExceptionTopList />
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="queues-list">
            {board.data.items.map((x) => <QueueCard key={x.id} item={x} />)}
          </ul>
          {board.data.items.length === 0 && <p className="mt-4 text-sm text-muted-foreground" data-testid="queues-none">{t(Object.keys(filters).length ? "controlCenter.board.noneFiltered" : "controlCenter.queues.none")}</p>}
          <p className="mt-4 text-xs text-muted-foreground">{t("controlCenter.board.footnote", { at: when(board.data.generatedAt, i18n.language) })}</p>
        </>
      )}
    </div>
  );
}

function Filters({ filters, set }: { filters: BoardFilters; set: (k: keyof BoardFilters, v: string) => void }) {
  const { t } = useTranslation();
  const markets = useAllowedMarkets();
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3" role="group" aria-label={t("controlCenter.board.filters")} data-testid="queues-filters">
      <label className="flex flex-col gap-1 text-sm">{t("controlCenter.board.workspace")}
        <select className={select} value={filters.workspace ?? ""} onChange={(e) => set("workspace", e.target.value)} data-testid="filter-workspace">
          <option value="">{t("controlCenter.board.all")}</option>
          {WORKSPACES.map((w) => <option key={w} value={w}>{t(`controlCenter.board.workspaces.${w}`)}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">{t("controlCenter.board.owner")}
        <select className={select} value={filters.owner ?? ""} onChange={(e) => set("owner", e.target.value)} data-testid="filter-owner">
          <option value="">{t("controlCenter.board.all")}</option>
          <option value="mine">{t("controlCenter.board.owners.mine")}</option>
          <option value="unassigned">{t("controlCenter.board.owners.unassigned")}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">{t("controlCenter.board.sla")}
        <select className={select} value={filters.sla ?? ""} onChange={(e) => set("sla", e.target.value)} data-testid="filter-sla">
          <option value="">{t("controlCenter.board.all")}</option>
          <option value="breached">{t("controlCenter.board.slaStates.BREACHED")}</option>
          <option value="at_risk">{t("controlCenter.board.slaStates.AT_RISK")}</option>
        </select>
      </label>
      {!!markets.data?.allowedMarkets?.length && (
        <label className="flex flex-col gap-1 text-sm">{t("controlCenter.board.market")}
          <select className={select} value={filters.market ?? ""} onChange={(e) => set("market", e.target.value)} data-testid="filter-market">
            <option value="">{t("controlCenter.board.all")}</option>
            {markets.data.allowedMarkets.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

function QueueCard({ item: x }: { item: BoardItem }) {
  const { t } = useTranslation();
  const age = useAge();
  return (
    <li className="rounded-xl border p-4" data-testid={`queue-${x.id}`}>
      <div className="flex items-center justify-between gap-3">
        <Link to={x.to} className="font-medium underline-offset-2 hover:underline">{t(`controlCenter.queues.${x.id}`)}</Link>
        <span className="kx-label-num text-sm" data-testid={`queue-${x.id}-count`}>
          {x.state === "unavailable" ? t("controlCenter.exec.state.unavailable") : x.state === "disabled" ? t("controlCenter.board.disabled") : num(x.count ?? 0)}
        </span>
      </div>
      {x.state === "ok" && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <StatusChip tone={SLA_TONE[x.sla.state]} data-testid={`queue-${x.id}-sla`}>
            {t(`controlCenter.board.slaStates.${x.sla.state}`)}{x.sla.state === "BREACHED" ? ` · ${num(x.sla.breached)}` : x.sla.state === "AT_RISK" ? ` · ${num(x.sla.atRisk)}` : ""}
          </StatusChip>
          {x.oldestAt && <span className="text-muted-foreground" data-testid={`queue-${x.id}-oldest`}>{t("controlCenter.board.oldest", { age: age(x.oldestAt) })}</span>}
          {x.owner && <span className="text-muted-foreground" data-testid={`queue-${x.id}-owner`}>{t("controlCenter.board.ownerSummary", { mine: num(x.owner.mine), unassigned: num(x.owner.unassigned) })}</span>}
          {!!x.highPriority && <StatusChip tone="warning">{t("controlCenter.board.highPriority", { n: num(x.highPriority) })}</StatusChip>}
          {x.marketFilter === "not_supported" && <span className="text-muted-foreground" data-testid={`queue-${x.id}-all-markets`}>{t("controlCenter.board.allMarkets")}</span>}
        </div>
      )}
    </li>
  );
}

type LegacyQueue = { id: string; to: string; labelKey: string; count: number | null; state: "ok" | "unavailable" | "hidden" };

/** Per-queue landing for roles the board API does not serve: each count is read from the domain's own route with the person's token. */
function LegacyQueueLanding() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];

  const partners = useDash<Array<{ status: string }>>("q-partners", "/admin/onboarding/partners");
  const flags = useDash<Array<{ status?: string }>>("q-flags", "/admin/flags/requests");
  const leads = useDash<{ byStatus?: Record<string, number> }>("q-leads", "/admin/leads/summary");
  const outbox = useDash<{ stats?: { dead: number; pending: number } }>("q-outbox", "/admin/outbox?status=DEAD");
  const safety = useDash<{ open?: number; unacked?: number }>("q-safety", "/admin/safety/summary");
  const holds = useDash<{ held?: number }>("q-holds", "/admin/lab/result-holds/count");
  const inbox = useDash<{ items?: Array<{ id: string; count: number }> }>("q-inbox", "/admin/internal/control-center/approvals-inbox");
  const supportOpen = inbox.error ? null : (inbox.data?.items?.find((x) => x.id === "support-tickets")?.count ?? 0);

  const q = (id: string, to: string, labelKey: string, count: number | null, err: boolean, needPath = to): LegacyQueue => {
    if (!canOpen(roles, needPath)) return { id, to, labelKey, count: null, state: "hidden" };
    return { id, to, labelKey, count: err ? null : count, state: err ? "unavailable" : "ok" };
  };

  const queues: LegacyQueue[] = [
    q("partners", "/partner-onboarding", "controlCenter.queues.partners", partners.error ? null : arr<{ status: string }>(partners.data).filter((p) => p.status === "AWAITING_APPROVAL").length, !!partners.error),
    q("leads", "/leads", "controlCenter.queues.leads", leads.error ? null : (leads.data?.byStatus?.NEW ?? 0), !!leads.error),
    q("flags", "/flags", "controlCenter.queues.flags", flags.error ? null : arr<{ status?: string }>(flags.data).filter((f) => pending(f.status ?? "PENDING")).length, !!flags.error),
    q("outbox", "/outbox", "controlCenter.queues.outbox", outbox.error ? null : (outbox.data?.stats?.dead ?? 0), !!outbox.error),
    q("safety", "/safety", "controlCenter.queues.safety", safety.error ? null : (safety.data?.open ?? safety.data?.unacked ?? 0), !!safety.error),
    q("labHolds", "/lab-result-holds", "controlCenter.queues.labHolds", holds.error ? null : (holds.data?.held ?? 0), !!holds.error),
    q("support", "/control-center/support", "controlCenter.queues.support", supportOpen, !!inbox.error, "/control-center/support"),
    q("resolution", "/resolution", "controlCenter.queues.resolution", 0, false),
  ].filter((x) => x.state !== "hidden");

  const openTotal = queues.reduce((n, x) => n + (typeof x.count === "number" ? x.count : 0), 0);

  return (
    <div data-testid="control-center-queues">
      <PageHeader title={t("controlCenter.queues.title")} hint={t("controlCenter.queues.hint")} />
      <Card id="queues-total" title={t("controlCenter.queues.openTotal")} className="mb-4">
        <Figures items={[{ label: t("controlCenter.queues.openTotal"), value: num(openTotal), tone: openTotal > 0 ? "warn" : "ok", testid: "queues-open-total" }]} />
      </Card>
      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="queues-list">
        {queues.map((x) => (
          <li key={x.id} className="rounded-xl border p-4" data-testid={`queue-${x.id}`}>
            <div className="flex items-center justify-between gap-3">
              <Link to={x.to} className="font-medium underline-offset-2 hover:underline">{t(x.labelKey)}</Link>
              <span className="kx-label-num text-sm">{x.state === "unavailable" ? t("controlCenter.exec.state.unavailable") : num(x.count ?? 0)}</span>
            </div>
          </li>
        ))}
      </ul>
      {queues.length === 0 && <p className="mt-4 text-sm text-muted-foreground">{t("controlCenter.queues.none")}</p>}
    </div>
  );
}
