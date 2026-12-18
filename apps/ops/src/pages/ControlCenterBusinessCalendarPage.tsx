import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { rawApi } from "@/api/client";
import { ErrorState } from "@/components/states";
import { useAuth } from "@/auth/AuthProvider";
import { canOpen } from "@/lib/roleAccess";

type View = "day" | "week" | "month" | "agenda";

type SourceRow = {
  id: string;
  status: "OK" | "UNAVAILABLE" | "DISABLED";
  reasonCode: string | null;
  limitation: string;
  eventCount: number | null;
};

type CalEvent = {
  id: string;
  source: string;
  kind: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  product: string;
  market: string | null;
  ownerSub: string | null;
  status: string | null;
  priority: string | null;
  href: string;
};

type Catalogue = {
  enabled: boolean;
  warehouse: false;
  views: View[];
  sources: Array<{ id: string; href: string; descriptionEn: string; descriptionAr: string }>;
};

type QueryResult = {
  view: View;
  timezone: string;
  date: string;
  from: string;
  to: string;
  markets: string[];
  products: string[];
  sources: SourceRow[];
  events: CalEvent[];
  warehouse: false;
};

const VIEWS: View[] = ["day", "week", "month", "agenda"];
const PRODUCTS = ["", "marketplace", "business", "global"] as const;
const PRIORITIES = ["", "LOW", "NORMAL", "HIGH", "URGENT", "P1", "P2", "P3", "P4"] as const;
const ZONES = ["Africa/Cairo", "Asia/Riyadh", "Asia/Dubai", "UTC", "Europe/Berlin"] as const;

function todayIso(timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return parts;
}

/** R11-21 Unified Business Calendar — live aggregation, flag OFF by default. */
export default function ControlCenterBusinessCalendarPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const ar = i18n.language?.startsWith("ar");
  const [view, setView] = useState<View>("week");
  const [timezone, setTimezone] = useState("Africa/Cairo");
  const [date, setDate] = useState(() => todayIso("Africa/Cairo"));
  const [product, setProduct] = useState("");
  const [market, setMarket] = useState("");
  const [owner, setOwner] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [runKey, setRunKey] = useState(0);

  const catalogue = useQuery({
    queryKey: ["cc-calendar-catalogue"],
    queryFn: () => rawApi<Catalogue>("GET", "/admin/internal/control-center/calendar/catalogue"),
    retry: false,
  });

  const query = useQuery({
    queryKey: ["cc-calendar-query", view, timezone, date, product, market, owner, status, priority, runKey],
    enabled: !!catalogue.data,
    queryFn: () => {
      const q = new URLSearchParams({ view, timezone, date });
      if (product) q.set("product", product);
      if (market.trim()) q.set("market", market.trim().toUpperCase());
      if (owner.trim()) q.set("owner", owner.trim());
      if (status.trim()) q.set("status", status.trim());
      if (priority) q.set("priority", priority);
      return rawApi<QueryResult>("GET", `/admin/internal/control-center/calendar?${q}`);
    },
    retry: false,
  });

  const sourceLabel = useMemo(() => {
    const map = new Map((catalogue.data?.sources ?? []).map((s) => [s.id, ar ? s.descriptionAr : s.descriptionEn]));
    return (id: string) => map.get(id) ?? id;
  }, [catalogue.data?.sources, ar]);

  if (catalogue.isError) {
    const err = catalogue.error as { code?: string };
    return (
      <div data-testid="control-center-calendar">
        <PageHeader title={t("controlCenter.calendar.title")} hint={t("controlCenter.calendar.hint")} />
        <p className="mb-3 text-sm text-muted-foreground">
          {err?.code === "FEATURE_DISABLED" ? t("controlCenter.calendar.disabled") : t("controlCenter.calendar.loadFailed")}
        </p>
        <ErrorState error={catalogue.error} onRetry={() => void catalogue.refetch()} />
      </div>
    );
  }

  return (
    <div data-testid="control-center-calendar">
      <PageHeader title={t("controlCenter.calendar.title")} hint={t("controlCenter.calendar.hint")} />
      <p className="mb-4 text-sm text-muted-foreground">{t("controlCenter.calendar.noWarehouse")}</p>

      <div className="mb-6 flex flex-wrap items-end gap-3">
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.view")}
          <select
            data-testid="calendar-view"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
            value={view}
            onChange={(e) => setView(e.target.value as View)}
          >
            {VIEWS.map((v) => (
              <option key={v} value={v}>
                {t(`controlCenter.calendar.views.${v}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.date")}
          <input
            data-testid="calendar-date"
            type="date"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="flex min-w-[10rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.timezone")}
          <select
            data-testid="calendar-timezone"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          >
            {ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.product")}
          <select
            data-testid="calendar-product"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
            value={product}
            onChange={(e) => setProduct(e.target.value)}
          >
            <option value="">{t("controlCenter.calendar.anyInScope")}</option>
            {PRODUCTS.filter(Boolean).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[6rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.market")}
          <input
            data-testid="calendar-market"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={market}
            onChange={(e) => setMarket(e.target.value)}
            placeholder="EG"
            autoComplete="off"
          />
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.owner")}
          <input
            data-testid="calendar-owner"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.status")}
          <input
            data-testid="calendar-status"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="flex min-w-[8rem] flex-col gap-1 text-xs text-muted-foreground">
          {t("controlCenter.calendar.priority")}
          <select
            data-testid="calendar-priority"
            className="min-h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            <option value="">{t("controlCenter.calendar.anyInScope")}</option>
            {PRIORITIES.filter(Boolean).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <Button type="button" data-testid="calendar-run" onClick={() => setRunKey((n) => n + 1)}>
          {t("controlCenter.calendar.refresh")}
        </Button>
      </div>

      {query.isFetching && <p className="text-sm text-muted-foreground">{t("controlCenter.calendar.loading")}</p>}
      {query.isError && (
        <div className="mb-4">
          <p className="mb-2 text-sm text-muted-foreground">{t("controlCenter.calendar.queryFailed")}</p>
          <ErrorState error={query.error} onRetry={() => setRunKey((n) => n + 1)} />
        </div>
      )}

      {query.data && (
        <>
          <p className="mb-3 text-xs text-muted-foreground" data-testid="calendar-window">
            {query.data.from} → {query.data.to} · {query.data.timezone} · {query.data.markets.join(", ")}
          </p>
          <h2 className="mb-2 text-base font-medium">{t("controlCenter.calendar.sourcesTitle")}</h2>
          <div className="mb-8 overflow-x-auto" data-testid="calendar-sources">
            <table className="w-full min-w-[36rem] border-collapse text-sm">
              <thead>
                <tr className="border-b text-start text-muted-foreground">
                  <th className="px-2 py-2">{t("controlCenter.calendar.source")}</th>
                  <th className="px-2 py-2">{t("controlCenter.calendar.sourceStatus")}</th>
                  <th className="px-2 py-2">{t("controlCenter.calendar.eventCount")}</th>
                  <th className="px-2 py-2">{t("controlCenter.calendar.limitation")}</th>
                </tr>
              </thead>
              <tbody>
                {query.data.sources.map((s) => (
                  <tr key={s.id} className="border-b border-border/60" data-source-status={s.status}>
                    <td className="px-2 py-2">{sourceLabel(s.id)}</td>
                    <td className="px-2 py-2 font-medium">{s.status}</td>
                    <td className="px-2 py-2">{s.eventCount == null ? "—" : s.eventCount}</td>
                    <td className="px-2 py-2 text-xs text-muted-foreground">{s.limitation || s.reasonCode || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 className="mb-2 text-base font-medium">
            {view === "agenda" ? t("controlCenter.calendar.agenda") : t("controlCenter.calendar.eventsTitle")}
          </h2>
          <div data-testid="calendar-events">
            <ul className="space-y-3 md:hidden">
              {query.data.events.map((ev) => (
                <li key={ev.id} className="rounded-lg border border-border/60 p-3 text-sm">
                  <p className="font-mono text-xs text-muted-foreground">
                    {new Date(ev.startsAt).toLocaleString(ar ? "ar" : "en", { timeZone: timezone })}
                  </p>
                  <p className="mt-1">
                    {ev.title}
                    <span className="ms-2 text-xs text-muted-foreground">{ev.kind}</span>
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {sourceLabel(ev.source)} · {ev.market ?? "—"}
                  </p>
                  <p className="mt-2">
                    {canOpen(roles, ev.href) ? (
                      <Link className="text-primary hover:underline" to={ev.href}>
                        {t("controlCenter.calendar.open")}
                      </Link>
                    ) : (
                      <span className="text-xs text-muted-foreground">{t("controlCenter.calendar.noOpenAccess")}</span>
                    )}
                  </p>
                </li>
              ))}
              {!query.data.events.length && (
                <li className="py-4 text-sm text-muted-foreground">{t("controlCenter.calendar.empty")}</li>
              )}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[40rem] border-collapse text-sm">
                <thead>
                  <tr className="border-b text-start text-muted-foreground">
                    <th className="px-2 py-2">{t("controlCenter.calendar.when")}</th>
                    <th className="px-2 py-2">{t("controlCenter.calendar.event")}</th>
                    <th className="px-2 py-2">{t("controlCenter.calendar.source")}</th>
                    <th className="px-2 py-2">{t("controlCenter.calendar.market")}</th>
                    <th className="px-2 py-2">{t("controlCenter.calendar.open")}</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.events.map((ev) => (
                    <tr key={ev.id} className="border-b border-border/60">
                      <td className="px-2 py-2 font-mono text-xs">
                        {new Date(ev.startsAt).toLocaleString(ar ? "ar" : "en", { timeZone: timezone })}
                      </td>
                      <td className="px-2 py-2">
                        {ev.title}
                        <span className="ms-2 text-xs text-muted-foreground">{ev.kind}</span>
                      </td>
                      <td className="px-2 py-2">{sourceLabel(ev.source)}</td>
                      <td className="px-2 py-2">{ev.market ?? "—"}</td>
                      <td className="px-2 py-2">
                        {canOpen(roles, ev.href) ? (
                          <Link className="text-primary hover:underline" to={ev.href}>
                            {t("controlCenter.calendar.open")}
                          </Link>
                        ) : (
                          <span className="text-xs text-muted-foreground">{t("controlCenter.calendar.noOpenAccess")}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!query.data.events.length && (
                    <tr>
                      <td className="px-2 py-4 text-muted-foreground" colSpan={5}>
                        {t("controlCenter.calendar.empty")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
