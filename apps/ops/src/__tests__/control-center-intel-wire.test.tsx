import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import ControlCenterQueuesPage from "@/pages/ControlCenterQueuesPage";
import ControlCenterUnitEconomicsPage from "@/pages/ControlCenterUnitEconomicsPage";
import { ProviderRevenueBlock, type ProviderRevenue } from "@/components/ProviderRevenueBlock";
import { fmtMinor } from "@/api/ccUnitEconomics";
import { canOpen } from "@/lib/roleAccess";
import { financeAllowsPath } from "@/lib/financeScopes";
import { workspaceForOpsPath } from "@/lib/workspaces";
import { assertOpsNavExpectation, OPS_NAV_AUDIT } from "@/lib/opsNavAudit";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";

const API = "/api/v1/admin/internal/control-center";
const sla = { state: "NO_SLA", breached: 0, atRisk: 0, nextDueAt: null };
const board = { generatedAt: "2026-12-16T08:00:00.000Z", totals: { open: 3, breached: 0, atRisk: 0, mine: 0, unassigned: 0, unavailable: 0 }, items: [{ id: "outbox", to: "/outbox", workspace: "global", state: "ok", count: 3, oldestAt: null, owner: null, sla, marketFilter: null }] };
const feed = (over: Record<string, unknown> = {}) => ({
  feed: "operations", generatedAt: board.generatedAt, status: "OK", simulation: false, degraded: [], limit: 5, truncated: false, automaticActions: false,
  totals: { open: 1, critical: 0, overdue: 0, awaitingVerification: 0, complete: true },
  items: [{ rank: 1, queueId: "outbox", to: "/outbox", kind: "INTEGRATION", severity: "HIGH", state: "DETECTED", ownerGap: false, overdue: true, count: 3, reasons: ["BACKLOG"], nextAction: "OPEN_QUEUE", automaticAction: false }],
  ...over,
});
const mountQueues = (lang: "en" | "ar" = "en") => renderOps(<Routes><Route path="/queues" element={<ControlCenterQueuesPage />} /></Routes>, { route: "/queues", lang });

describe("exception top list on the queues page (flag control_center.exception_feed_v1)", () => {
  it("shows the ranked list, an advisory note and a link to the queue", async () => {
    server.use(http.get(`${API}/markets`, () => HttpResponse.json({ allowedMarkets: [] })), http.get(`${API}/queue-board`, () => HttpResponse.json(board)), http.get(`${API}/exceptions/feed`, () => HttpResponse.json(feed())));
    mountQueues();
    const row = await screen.findByTestId("exception-outbox");
    expect(row).toHaveTextContent("High");
    expect(row).toHaveTextContent("Overdue");
    expect(row.querySelector("a")?.getAttribute("href")).toBe("/outbox");
    expect(screen.getByTestId("exceptions-top")).toHaveTextContent("Advisory only");
  });

  it("renders nothing when the flag is OFF (status DISABLED) or the role has no feed (403)", async () => {
    server.use(http.get(`${API}/markets`, () => HttpResponse.json({ allowedMarkets: [] })), http.get(`${API}/queue-board`, () => HttpResponse.json(board)), http.get(`${API}/exceptions/feed`, () => HttpResponse.json(feed({ status: "DISABLED", items: [] }))));
    const first = mountQueues();
    await screen.findByTestId("queue-outbox");
    expect(screen.queryByTestId("exceptions-top")).toBeNull();
    first.unmount();
    server.use(http.get(`${API}/exceptions/feed`, () => HttpResponse.json({ code: "FEED_FORBIDDEN" }, { status: 403 })));
    mountQueues();
    await screen.findByTestId("queue-outbox");
    expect(screen.queryByTestId("exceptions-top")).toBeNull();
  });

  it("labels a degraded feed as possibly incomplete and renders in Arabic", async () => {
    server.use(http.get(`${API}/markets`, () => HttpResponse.json({ allowedMarkets: [] })), http.get(`${API}/queue-board`, () => HttpResponse.json(board)),
      http.get(`${API}/exceptions/feed`, () => HttpResponse.json(feed({ status: "DEGRADED", degraded: [{ queueId: "flags", dataState: "UNAVAILABLE", reason: "SOURCE_UNAVAILABLE" }], totals: { open: 1, critical: 0, overdue: 0, awaitingVerification: 0, complete: false } }))));
    mountQueues("ar");
    expect(await screen.findByTestId("exceptions-degraded")).toHaveTextContent("1");
    expect(screen.getByTestId("exception-outbox")).toHaveTextContent("مرتفع");
  });
});

const ue = {
  period: "2026-12", label: "CONTRIBUTION_MARGIN_NOT_NET_PROFIT", revenueFeed: "NOT_CONNECTED", revenueFeedReason: "REVENUE_FEED_NOT_CONNECTED", combined: null, excluded: [],
  perCurrency: { EGP: { currency: "EGP", revenueMinor: null, costMinor: "123456", acquisitionMinor: "0", costBySection: { DIRECT: "100000", VARIABLE_OPEX: "23456" }, basis: "ACTUAL", complete: false, incompleteReasons: ["REVENUE_FEED_NOT_CONNECTED"], contribution: { status: "UNAVAILABLE" }, contributionMarginPct: { status: "UNAVAILABLE" } } },
};
const mountUe = () => renderOps(<Routes><Route path="/control-center/unit-economics" element={<ControlCenterUnitEconomicsPage />} /></Routes>, { route: "/control-center/unit-economics" });

describe("unit economics page (flag CONTROL_CENTER_UNIT_ECONOMICS_ENABLED)", () => {
  it("shows cost, never zero revenue or margin, and the not-net-profit label", async () => {
    server.use(http.get(`${API}/unit-economics/contribution`, () => HttpResponse.json(ue)), http.get(`${API}/unit-economics/cost-lines`, () => HttpResponse.json([])));
    mountUe();
    const card = await screen.findByTestId("ue-currency-EGP");
    expect(card).toHaveTextContent("1,234.56");
    expect(screen.getByTestId("ue-margin-EGP")).toHaveTextContent("Unavailable");
    expect(screen.getByTestId("ue-label")).toHaveTextContent("not net profit");
    expect(screen.getByTestId("ue-revenue-feed")).toHaveTextContent("not connected");
  });

  it("shows the off state when the API answers 404 (flag OFF)", async () => {
    server.use(http.get(`${API}/unit-economics/contribution`, () => HttpResponse.json({ code: "NOT_FOUND" }, { status: 404 })), http.get(`${API}/unit-economics/cost-lines`, () => HttpResponse.json({ code: "NOT_FOUND" }, { status: 404 })));
    mountUe();
    expect(await screen.findByText("Unit economics is off")).toBeInTheDocument();
  });

  it("formats minor units exactly", () => {
    expect(fmtMinor("5")).toBe("0.05");
    expect(fmtMinor("123456789")).toBe("1,234,567.89");
    expect(fmtMinor(null)).toBe("");
  });

  it("access: finance scope and role allow-list agree; Global finance roles only; product supers and support are not offered it", () => {
    expect(workspaceForOpsPath("/control-center/unit-economics")).toBe("global");
    for (const r of ["platform_owner", "super_admin", "ops_admin", "finance"]) { expect(canOpen([r], "/control-center/unit-economics")).toBe(true); expect(financeAllowsPath([r], "/control-center/unit-economics")).toBe(true); }
    for (const r of ["support", "sales", "marketing", "kiorly_support", "business_super_admin", "kiorly_finance"]) expect(canOpen([r], "/control-center/unit-economics")).toBe(false);
    expect(financeAllowsPath(["support"], "/control-center/unit-economics")).toBe(false);
    const row = OPS_NAV_AUDIT.find((x) => x.path === "/control-center/unit-economics")!;
    expect(assertOpsNavExpectation(row)).toEqual([]);
  });
});

const rev = (over: Partial<ProviderRevenue> = {}): ProviderRevenue => ({
  status: "VERIFIED", statusReasons: [], source: { door: "pharmacy", freshness: "FRESH", asOf: "2026-12-16T00:00:00Z", fetchedAt: null, ageSeconds: 10, staleAfterSeconds: 86400 },
  totalsByCurrency: [{ currency: "EGP", paidMrrMinor: 150000, paidArrMinor: 1800000, atRiskMrrMinor: 0, atRiskArrMinor: 0, paidSubscriptions: 1, atRiskSubscriptions: 0 }],
  subscriptions: [], opportunities: [{ ruleId: "TRIAL_CONVERSION", subscriptionId: "s1", product: "pharmacy", potentialMonthlyMinor: 50000, currency: "EGP" }], ...over,
});

describe("Provider 360 revenue block (flag CONTROL_CENTER_PROVIDER_REVENUE_ENABLED)", () => {
  it("shows per-currency MRR and labels opportunities as potential and not contracted", () => {
    renderOps(<ProviderRevenueBlock revenue={rev()} />, { route: "/" });
    expect(screen.getByTestId("prov-revenue-EGP")).toHaveTextContent("1,500.00");
    expect(screen.getByTestId("prov-revenue-opps")).toHaveTextContent("Not contracted");
    expect(screen.getByTestId("prov-revenue-founder")).toHaveTextContent("Needs founder decision");
  });

  it("unavailable totals read as unavailable, never zero, with a translated reason", () => {
    renderOps(<ProviderRevenueBlock revenue={rev({ status: "UNAVAILABLE", statusReasons: ["TIMEOUT"], totalsByCurrency: null, opportunities: [] })} />, { route: "/" });
    expect(screen.getByTestId("prov-revenue-unavailable")).toHaveTextContent("not zero");
    expect(screen.getByTestId("prov-revenue-reasons")).toHaveTextContent("did not answer in time");
  });

  it("renders Arabic copy", () => {
    renderOps(<ProviderRevenueBlock revenue={rev({ status: "STALE" })} />, { route: "/", lang: "ar" });
    expect(screen.getByTestId("prov-revenue-status")).toHaveTextContent("قديم");
  });
});
