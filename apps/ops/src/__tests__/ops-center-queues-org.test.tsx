import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import ControlCenterQueuesPage from "@/pages/ControlCenterQueuesPage";
import OrganizationOverviewPage from "@/pages/OrganizationOverviewPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";

const board = {
  generatedAt: "2026-12-13T08:00:00.000Z",
  totals: { open: 7, breached: 1, atRisk: 2, mine: 1, unassigned: 3, unavailable: 1 },
  items: [
    { id: "leads", to: "/leads", workspace: "business", state: "ok", count: 4, oldestAt: "2026-12-10T08:00:00.000Z", owner: { mine: 1, unassigned: 2 }, sla: { state: "BREACHED", breached: 1, atRisk: 2, nextDueAt: null }, marketFilter: null },
    { id: "support", to: "/control-center/support", workspace: "global", state: "ok", count: 3, oldestAt: null, owner: { mine: 0, unassigned: 1 }, sla: { state: "NO_SLA", breached: 0, atRisk: 0, nextDueAt: null }, highPriority: 2, marketFilter: null },
    { id: "outbox", to: "/outbox", workspace: "global", state: "unavailable", count: null, oldestAt: null, owner: null, sla: { state: "NO_SLA", breached: 0, atRisk: 0, nextDueAt: null }, marketFilter: null },
    { id: "resolution", to: "/resolution", workspace: "marketplace", state: "disabled", count: null, oldestAt: null, owner: null, sla: { state: "NO_SLA", breached: 0, atRisk: 0, nextDueAt: null }, marketFilter: null },
  ],
};
const markets = () => http.get("/api/v1/admin/internal/control-center/markets", () => HttpResponse.json({ allowedMarkets: ["EG"] }));
const mountQueues = (route = "/queues", lang: "en" | "ar" = "en") => renderOps(<Routes><Route path="/queues" element={<ControlCenterQueuesPage />} /></Routes>, { route, lang });

describe("Operations Center queue board", () => {
  it("shows counts, SLA badges, owners and labels unavailable or disabled sources instead of zero", async () => {
    server.use(markets(), http.get("/api/v1/admin/internal/control-center/queue-board", () => HttpResponse.json(board)));
    mountQueues();
    expect(await screen.findByTestId("queue-leads-sla")).toHaveTextContent("Breached · 1");
    expect(screen.getByTestId("queue-leads-owner")).toHaveTextContent("Mine 1 · Unassigned 2");
    expect(screen.getByTestId("queue-support")).toHaveTextContent("High priority 2");
    expect(screen.getByTestId("queue-outbox-count")).toHaveTextContent(/unavailable/i);
    expect(screen.getByTestId("queue-resolution-count")).toHaveTextContent("Feature off");
    expect(screen.getByTestId("queues-breached-total")).toHaveTextContent("1");
  });

  it("sends the chosen filters to the API", async () => {
    const seen: string[] = [];
    server.use(markets(), http.get("/api/v1/admin/internal/control-center/queue-board", ({ request }) => { seen.push(new URL(request.url).search); return HttpResponse.json(board); }));
    mountQueues();
    await screen.findByTestId("queue-leads");
    await userEvent.selectOptions(screen.getByTestId("filter-owner"), "mine");
    await userEvent.selectOptions(screen.getByTestId("filter-sla"), "breached");
    await waitFor(() => expect(seen.at(-1)).toBe("?owner=mine&sla=breached"));
  });

  it("falls back to the per-queue landing when the board refuses the role", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/queue-board", () => HttpResponse.json({ code: "FORBIDDEN_ROLE", message: "no" }, { status: 403 })),
      http.get("/api/v1/*", () => HttpResponse.json({ code: "FORBIDDEN_ROLE" }, { status: 403 })),
    );
    mountQueues();
    expect(await screen.findByText("One landing for existing queues. Counts come from live modules; unavailable sources are labelled, not zeroed.")).toBeInTheDocument();
    expect(screen.queryByTestId("queues-filters")).toBeNull();
  });

  it("renders in Arabic", async () => {
    server.use(markets(), http.get("/api/v1/admin/internal/control-center/queue-board", () => HttpResponse.json(board)));
    mountQueues("/queues", "ar");
    expect(await screen.findByTestId("queue-leads-sla")).toHaveTextContent("متجاوز");
  });
});

const overview = {
  generatedAt: "2026-12-13T08:00:00.000Z",
  identity: { id: "org_1", market: "EG", status: "VERIFIED", legalName: "Acme Clinics", legalNameAr: "عيادات أكمي", tradingNames: [], classifications: ["CLINIC_ORGANIZATION"], registrationAuthority: "GAFI", registrationNumber: "CR-1", mergedIntoId: null, survivorId: null, registrations: [] },
  structure: { branches: [{ id: "br_1", nameEn: "Main", nameAr: "الرئيسي", status: "VERIFIED", market: "EG", facilityId: null }], facilities: [], activeUnits: 2 },
  verification: { record: { status: "VERIFIED", verified: true, makerChecker: true }, facilitiesByStatus: {}, credentialsByStatus: { SUBMITTED: 1 }, credentials: [], openDisputes: 0, openDuplicateCandidates: 1, control: [] },
  mappings: [{ id: "mp_1", entityType: "ORGANIZATION", canonicalId: "org_1", product: "KIORLY_CLINIC", localId: "clinic_9", status: "ACTIVE" }],
  participation: [{ mappingId: "mp_1", product: "KIORLY_CLINIC", kind: "CLINIC", localId: "clinic_9", state: "LIVE", partnerConnectionId: "pc_1", partnerStatus: "LIVE", approvedAt: null, liveAt: null, listingsByStatus: { LIVE: 2, PAUSED: 1 } }],
  subscription: { state: "needs_domain_api", owner: "product", tenants: [{ product: "KIORLY_CLINIC", localId: "clinic_9" }] },
};
const mountOrg = (route: string, lang: "en" | "ar" = "en") => renderOps(
  <Routes><Route path="/identity-governance/organizations" element={<OrganizationOverviewPage />} /><Route path="/identity-governance/organizations/:id" element={<OrganizationOverviewPage />} /></Routes>, { route, lang });

describe("organization overview", () => {
  it("shows identity, maker-checker verification, participation through mappings and where subscriptions live", async () => {
    server.use(http.get("/api/v1/identity/organizations/org_1/overview", () => HttpResponse.json(overview)));
    mountOrg("/identity-governance/organizations/org_1");
    expect(await screen.findByTestId("org-maker-checker")).toHaveTextContent("Verified by a second person");
    expect(screen.getByTestId("org-participation-KIORLY_CLINIC")).toHaveTextContent("Live");
    expect(screen.getByTestId("org-participation-KIORLY_CLINIC")).toHaveTextContent("Listings live 2 of 3");
    expect(screen.getByTestId("org-subscription-state")).toHaveTextContent("needs the product's API");
  });

  it("resolves by exact identifier only and links to the match", async () => {
    let body: unknown;
    server.use(http.post("/api/v1/identity/resolve", async ({ request }) => { body = await request.json(); return HttpResponse.json({ matches: [{ id: "org_1", status: "VERIFIED" }] }); }));
    mountOrg("/identity-governance/organizations");
    await userEvent.type(screen.getByLabelText("Authority"), "GAFI");
    await userEvent.type(screen.getByLabelText("Registration number"), "CR-1");
    await userEvent.click(screen.getByRole("button", { name: "Find by identifier" }));
    expect(await screen.findByTestId("org-matches")).toHaveTextContent("org_1");
    expect(body).toEqual({ entityType: "ORGANIZATION", market: "EG", authority: "GAFI", value: "CR-1" });
  });

  it("renders in Arabic", async () => {
    server.use(http.get("/api/v1/identity/organizations/org_1/overview", () => HttpResponse.json(overview)));
    mountOrg("/identity-governance/organizations/org_1", "ar");
    expect(await screen.findByRole("heading", { name: "نظرة عامة على المؤسسة" })).toBeInTheDocument();
    expect(await screen.findByText("عيادات أكمي")).toBeInTheDocument();
  });
});
