import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/PageHeader";
import { Card, Figures, num, useDash } from "@/components/dash/Dash";
import { useAuth } from "@/auth/AuthProvider";
import { canAccessWorkspace, defaultWorkspace, type ControlWorkspace } from "@/lib/workspaces";
import { OPS_EDITION } from "@/lib/edition";

type Metric = { label: string; value: string | number; tone?: "ok" | "warn" | "danger"; state: "ok" | "unavailable" | "forbidden"; to?: string };

/**
 * Control Center executive strip — reuses existing aggregate endpoints only.
 * Never fabricates zeros: failed or unauthorized calls show unavailable / forbidden.
 */
export default function ControlCenterExecutivePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const ws: ControlWorkspace = defaultWorkspace(roles, OPS_EDITION);
  const showMx = canAccessWorkspace(roles, "marketplace");
  const showBiz = canAccessWorkspace(roles, "business");
  const showGlobal = canAccessWorkspace(roles, "global");

  const outbox = useDash<{ stats?: { dead: number; pending: number } }>("cc-outbox", "/admin/outbox?status=DEAD");
  const flags = useDash<unknown[]>("cc-flags", "/admin/flags/requests");
  const partners = useDash<Array<{ status: string }>>("cc-partners", "/admin/onboarding/partners");
  const pay = useDash<{ volume7d?: { count?: number }; refunds7d?: { count?: number } }>("cc-pay", "/admin/payments/control-center/summary");
  const leads = useDash<{ byStatus?: Record<string, number> }>("cc-leads", "/admin/leads/summary");
  const growth = useDash<{ decisions?: number }>("cc-growth", "/ops/growth/overview");

  const metric = (m: Metric) => m;

  const globalMetrics: Metric[] = showGlobal ? [
    metric({
      label: t("controlCenter.exec.outboxDead"),
      value: outbox.error ? "—" : num(outbox.data?.stats?.dead ?? 0),
      tone: !outbox.error && (outbox.data?.stats?.dead ?? 0) > 0 ? "danger" : "ok",
      state: outbox.error ? "unavailable" : "ok",
      to: "/outbox",
    }),
    metric({
      label: t("controlCenter.exec.flagRequests"),
      value: flags.error ? "—" : num(Array.isArray(flags.data) ? flags.data.length : 0),
      state: flags.error ? "unavailable" : "ok",
      to: "/flags",
    }),
    metric({
      label: t("controlCenter.exec.payVolume7d"),
      value: pay.error ? "—" : num(pay.data?.volume7d?.count ?? 0),
      state: pay.error ? (String((pay.error as { status?: number })?.status) === "403" ? "forbidden" : "unavailable") : "ok",
      to: "/pay-control",
    }),
  ] : [];

  const mxMetrics: Metric[] = showMx ? [
    metric({
      label: t("controlCenter.exec.growthDecisions"),
      value: growth.error ? "—" : num((growth.data as { decisions?: number } | undefined)?.decisions ?? 0),
      state: growth.error ? "unavailable" : "ok",
      to: "/growth",
    }),
  ] : [];

  const bizMetrics: Metric[] = showBiz ? [
    metric({
      label: t("controlCenter.exec.partnerAwaiting"),
      value: partners.error ? "—" : num((partners.data ?? []).filter((p) => p.status === "AWAITING_APPROVAL").length),
      tone: !partners.error && (partners.data ?? []).some((p) => p.status === "AWAITING_APPROVAL") ? "warn" : "ok",
      state: partners.error ? "unavailable" : "ok",
      to: "/partner-onboarding",
    }),
    metric({
      label: t("controlCenter.exec.joinNew"),
      value: leads.error ? "—" : num(leads.data?.byStatus?.NEW ?? 0),
      state: leads.error ? "unavailable" : "ok",
      to: "/leads",
    }),
  ] : [];

  const sections: Array<{ id: string; title: string; items: Metric[] }> = [
    { id: "global", title: t("controlCenter.workspace.global"), items: globalMetrics },
    { id: "marketplace", title: t("controlCenter.workspace.marketplace"), items: mxMetrics },
    { id: "business", title: t("controlCenter.workspace.business"), items: bizMetrics },
  ].filter((s) => s.items.length > 0);

  return (
    <div data-testid="control-center-executive" data-workspace={ws}>
      <PageHeader title={t("controlCenter.exec.title")} hint={t("controlCenter.exec.hint")} />
      <p className="mb-4 text-xs text-muted-foreground" data-testid="exec-disclaimer">{t("controlCenter.exec.disclaimer")}</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {sections.map((s) => (
          <Card key={s.id} id={`exec-${s.id}`} title={s.title} className="lg:col-span-1">
            <Figures
              items={s.items.map((m) => ({
                label: m.label,
                value: m.state === "ok" ? m.value : t(`controlCenter.exec.state.${m.state}`),
                tone: m.state === "ok" ? m.tone : "warn",
                testid: `exec-${s.id}-${m.label}`,
              }))}
            />
            <ul className="mt-2 flex flex-wrap gap-2 text-sm">
              {s.items.filter((m) => m.to).map((m) => (
                <li key={m.to}><Link className="underline-offset-2 hover:underline" to={m.to!}>{m.label}</Link></li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
      {sections.length === 0 && <p className="text-sm text-muted-foreground">{t("controlCenter.exec.noScopes")}</p>}
    </div>
  );
}
