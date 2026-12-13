import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/PageHeader";
import { Card, Figures, arr, num, pending, useDash } from "@/components/dash/Dash";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

type Queue = { id: string; to: string; labelKey: string; count: number | null; state: "ok" | "unavailable" | "hidden" };

/** Unified ops work-queue landing — links existing queues; no new ticket SoR. */
export default function ControlCenterQueuesPage() {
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

  const q = (id: string, to: string, labelKey: string, count: number | null, err: boolean, needPath = to): Queue => {
    if (!canOpen(roles, needPath)) return { id, to, labelKey, count: null, state: "hidden" };
    return { id, to, labelKey, count: err ? null : count, state: err ? "unavailable" : "ok" };
  };

  const queues: Queue[] = [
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
