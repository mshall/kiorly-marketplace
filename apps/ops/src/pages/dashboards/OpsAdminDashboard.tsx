import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Card, Figures, Shortcuts, arr, num, useDash } from "@/components/dash/Dash";
import { createRegistry, type WidgetDefinition } from "@/brand/cards/dashboard-engine";
import { Dashboard } from "@/brand/cards/Dashboard";
import { apiLayoutStore, dashboardLabels } from "@/lib/dashboardLayout";
import { JoinRequestsCard, PartnerQueueCard } from "./shared";

function TrustCard() {
  const { t } = useTranslation();
  const moderation = useDash<unknown[]>("moderation", "/admin/moderation?status=OPEN");
  const complaints = useDash<unknown[]>("complaints", "/admin/complaints?status=OPEN");
  return (
    <Card id="trust" title={t("roleHome.ops.trustTitle")} hint={t("roleHome.ops.trustHint")} to="/moderation" q={[moderation, complaints]}>
      <Figures items={[{ label: t("roleHome.ops.moderation"), value: num(arr(moderation.data).length), tone: arr(moderation.data).length ? "warn" : undefined, testid: "dash-moderation" }, { label: t("roleHome.ops.complaints"), value: num(arr(complaints.data).length), testid: "dash-complaints" }]} />
    </Card>
  );
}

function SafetyCard() {
  const { t } = useTranslation();
  const safety = useDash<{ open: number; unacknowledged: number; sloBreaches: number; unsafeAborts: number }>("safety", "/admin/safety/summary");
  const held = useDash<unknown[]>("held", "/admin/payments/held-for-review");
  return (
    <Card id="safety" title={t("roleHome.ops.safetyTitle")} hint={t("roleHome.ops.safetyHint")} to="/safety" q={[safety, held]}>
      <Figures items={[
        { label: t("roleHome.ops.safetyOpen"), value: num(safety.data?.open ?? 0), tone: (safety.data?.open ?? 0) > 0 ? "danger" : "ok", testid: "dash-safety-open" },
        { label: t("roleHome.ops.safetyUnack"), value: num(safety.data?.unacknowledged ?? 0) },
        { label: t("roleHome.ops.heldDeposits"), value: num(arr(held.data).length), tone: arr(held.data).length ? "warn" : undefined, testid: "dash-held" },
      ]} />
    </Card>
  );
}

function OutboxCard() {
  const { t } = useTranslation();
  const outbox = useDash<{ stats?: { dead: number; pending: number } }>("outbox", "/admin/outbox");
  return (
    <Card id="outbox" title={t("roleHome.ops.outboxTitle")} hint={t("roleHome.ops.outboxHint")} to="/outbox" q={[outbox]}>
      <Figures items={[{ label: t("roleHome.health.dead"), value: num(outbox.data?.stats?.dead ?? 0), tone: (outbox.data?.stats?.dead ?? 0) > 0 ? "danger" : "ok", testid: "dash-outbox-dead" }, { label: t("roleHome.health.pending"), value: num(outbox.data?.stats?.pending ?? 0) }]} />
    </Card>
  );
}

function ShortcutsCard() {
  const { t } = useTranslation();
  return (
    <Card id="shortcuts" title={t("roleHome.shortcuts.title")} hint={t("roleHome.shortcuts.hintOps")}>
      <Shortcuts items={[{ to: "/bookings", label: t("nav.bookings") }, { to: "/orders", label: t("nav.orders") }, { to: "/liquidity", label: t("nav.liquidity") }, { to: "/reconciliation", label: t("nav.recon") }, { to: "/home-gate", label: t("nav.homeGate") }]} />
    </Card>
  );
}

/** The cards, in the order they have always had. Safety is mandatory: it cannot be removed from anyone's layout. */
const WIDGETS: Array<{ id: string; title: string; mandatory?: boolean; render: () => ReactNode }> = [
  { id: "trust", title: "roleHome.ops.trustTitle", render: () => <TrustCard /> },
  { id: "safety", title: "roleHome.ops.safetyTitle", mandatory: true, render: () => <SafetyCard /> },
  { id: "outbox", title: "roleHome.ops.outboxTitle", render: () => <OutboxCard /> },
  { id: "partner-queue", title: "roleHome.partnerQueue.title", render: () => <PartnerQueueCard /> },
  { id: "join-requests", title: "roleHome.joinRequests.title", render: () => <JoinRequestsCard /> },
  { id: "shortcuts", title: "roleHome.shortcuts.title", render: () => <ShortcutsCard /> },
];
const registry = createRegistry(WIDGETS.map((w): WidgetDefinition => ({ typeId: w.id, version: 1, titleKey: w.title, category: "operations", supportedContexts: ["console"], requiredCapabilities: [], allowedSizes: ["s", "m", "xl"], defaultSize: "m", mandatory: w.mandatory })));
const template = { templateId: "ops-admin", version: 1, dashboardId: "ops-admin", widgets: WIDGETS.map((w) => ({ typeId: w.id })) };
const who = { context: "console", capabilities: new Set<string>() };
const storeKey = { product: "ops", dashboardId: "ops-admin", context: "console" };

/** ops_admin: the Kiorly operations queues. Counts and links only; the detail lives on the screens. */
export default function OpsAdminDashboard() {
  const { t } = useTranslation();
  return (
    <div data-testid="dashboard-ops_admin">
      <Dashboard registry={registry} template={template} who={who} store={apiLayoutStore} storeKey={storeKey} labels={dashboardLabels(t)}
        title={(d) => t(d.titleKey)} category={(key) => t(`dashLayout.${key}`)} renderWidget={(x) => WIDGETS.find((w) => w.id === x.typeId)?.render()} />
    </div>
  );
}
