import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader, StatTile } from "@/components/PageHeader";
import { Card, Figures, num, useDash } from "@/components/dash/Dash";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

type Ready = { status?: string; db?: string };
type Outbox = { stats?: { dead?: number; pending?: number; lagMs?: number; lagAlert?: boolean } };
type IcSummary = {
  summary?: { total?: number; real?: number; mock?: number; drift?: number; notReady?: number };
};

/**
 * R-19 Platform health hub — read-only aggregation of existing outbox, Integrations Center
 * adapter readiness, and /health/ready. No new SoR; unavailable sources stay labelled.
 */
export default function ControlCenterHealthPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];

  const canOutbox = canOpen(roles, "/outbox");
  const canIc = canOpen(roles, "/integrations");

  const ready = useDash<Ready>("cc-health-ready", "/health/ready");
  const outbox = useDash<Outbox>("cc-health-outbox", "/admin/outbox", canOutbox);
  const ic = useDash<IcSummary>("cc-health-ic", "/admin/integrations-center", canIc);

  const readyStatus = ready.error ? null : (ready.data?.status ?? null);
  const dead = canOutbox && !outbox.error ? (outbox.data?.stats?.dead ?? 0) : null;
  const pending = canOutbox && !outbox.error ? (outbox.data?.stats?.pending ?? 0) : null;
  const notReady = canIc && !ic.error ? (ic.data?.summary?.notReady ?? 0) : null;
  const drift = canIc && !ic.error ? (ic.data?.summary?.drift ?? 0) : null;

  const links = [
    canOutbox
      ? { to: "/outbox", id: "outbox", label: t("controlCenter.health.outbox"), hint: t("controlCenter.health.outboxHint") }
      : null,
    canIc
      ? { to: "/integrations", id: "integrations", label: t("controlCenter.health.adapters"), hint: t("controlCenter.health.adaptersHint") }
      : null,
  ].filter(Boolean) as Array<{ to: string; id: string; label: string; hint: string }>;

  return (
    <div className="space-y-4" data-testid="cc-health-page">
      <PageHeader title={t("controlCenter.health.title")} hint={t("controlCenter.health.hint")} />

      <Card id="cc-health-ready" title={t("controlCenter.health.readyTitle")} hint={t("controlCenter.health.readyHint")} q={[ready]}>
        <Figures
          items={[
            {
              label: t("controlCenter.health.readyStatus"),
              value: readyStatus ?? t("controlCenter.exec.state.unavailable"),
              tone: readyStatus === "ready" ? "ok" : "warn",
              testid: "cc-health-ready-status",
            },
            ...(ready.data?.db
              ? [{ label: t("controlCenter.health.db"), value: ready.data.db, tone: ready.data.db === "up" ? ("ok" as const) : ("danger" as const), testid: "cc-health-db" }]
              : []),
          ]}
        />
        <p className="mt-2 text-xs text-muted-foreground" data-testid="cc-health-ready-endpoint">
          {t("controlCenter.health.readyEndpoint")}
        </p>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="cc-health-tiles">
        <StatTile
          label={t("controlCenter.health.dead")}
          value={dead == null ? t("controlCenter.exec.state.unavailable") : num(dead)}
          tone={dead != null && dead > 0 ? "warn" : dead === 0 ? "ok" : undefined}
        />
        <StatTile
          label={t("controlCenter.health.pending")}
          value={pending == null ? t("controlCenter.exec.state.unavailable") : num(pending)}
        />
        <StatTile
          label={t("controlCenter.health.notReady")}
          value={notReady == null ? t("controlCenter.exec.state.unavailable") : num(notReady)}
          tone={notReady != null && notReady > 0 ? "warn" : notReady === 0 ? "ok" : undefined}
        />
        <StatTile
          label={t("controlCenter.health.drift")}
          value={drift == null ? t("controlCenter.exec.state.unavailable") : num(drift)}
          tone={drift != null && drift > 0 ? "warn" : drift === 0 ? "ok" : undefined}
        />
      </div>

      <ul className="grid gap-3 md:grid-cols-2">
        {links.map((l) => (
          <li key={l.to}>
            <Link
              to={l.to}
              className="block rounded-xl border p-4 hover:bg-accent"
              data-testid={`cc-health-link-${l.id}`}
            >
              <p className="font-semibold">{l.label}</p>
              <p className="text-sm text-muted-foreground">{l.hint}</p>
            </Link>
          </li>
        ))}
      </ul>
      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("controlCenter.health.none")}</p>
      ) : null}
    </div>
  );
}
