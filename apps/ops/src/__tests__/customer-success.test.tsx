import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import ControlCenterCustomerSuccessPage from "@/pages/ControlCenterCustomerSuccessPage";
import ControlCenterCustomerSuccessOrgPage from "@/pages/ControlCenterCustomerSuccessOrgPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import { atRiskOrgs, csTitleLooksSensitive, healthTone, overviewQueryPath } from "@/lib/customerSuccess";
import { canOpen } from "@/lib/roleAccess";
import { workspaceForOpsPath } from "@/lib/workspaces";

const overview = {
  enabled: true,
  generatedAt: "2026-12-14T00:00:00.000Z",
  capabilities: { read: true, writeTasks: true, manageAccounts: true, reports: true, exportCsv: true },
  catalogue: [
    {
      key: "onboarding_progress",
      source: "ProviderApplication.record",
      formula: "verified ÷ mandatory",
      thresholds: "GREEN ACTIVATED",
    },
  ],
  milestones: ["ACTIVATED"],
  thresholds: { staleActivityDays: 7 },
  healthRule: "worst status among applicable indicators",
  summary: {
    total: 1,
    byHealth: { RED: 1, AMBER: 0, GREEN: 0, UNKNOWN: 0 },
    unassigned: 1,
    mine: 0,
    renewalsDue: 1,
    trialsEnding: 0,
    openEscalations: 1,
    overdueTasks: 0,
  },
  organisations: [
    {
      orgRef: "org_demo_1",
      name: "Demo Clinic",
      nameAr: "عيادة تجريبية",
      product: "CLINIC",
      market: "EG",
      ownerSub: null,
      health: "RED",
      indicators: { onboarding_progress: "RED", renewal_window: "RED" },
      onboardingPct: 40,
      milestonesReached: 2,
      milestonesTotal: 6,
      bookingsInWindow: 0,
      renewalDueAt: "2026-12-20T00:00:00.000Z",
      daysToRenewal: 6,
      trialEndsAt: null,
      daysToTrialEnd: null,
      openTasks: 1,
      openEscalations: 1,
      overdue: 0,
    },
  ],
  truncated: false,
};

const orgDetail = {
  generatedAt: "2026-12-14T00:00:00.000Z",
  capabilities: overview.capabilities,
  organisation: {
    orgRef: "org_demo_1",
    name: "Demo Clinic",
    nameAr: "عيادة تجريبية",
    product: "CLINIC",
    market: "EG",
    canonicalOrgId: null,
    applicationId: "app_1",
    partnerConnectionId: null,
  },
  health: "RED",
  indicators: [
    {
      key: "onboarding_progress",
      status: "RED",
      value: 40,
      source: "ProviderApplication.record",
      formula: "verified ÷ mandatory",
    },
  ],
  onboarding: { stage: "IN_REVIEW", mandatoryVerified: 2, mandatoryTotal: 5, pct: 40, daysSinceActivity: 2 },
  milestones: [
    { key: "APPLICATION_SUBMITTED", reached: true, at: "2026-11-01T00:00:00.000Z", applicable: true, source: "app" },
    { key: "ACTIVATED", reached: false, at: null, applicable: true, source: "app" },
  ],
  adoption: {
    listingsLive: 0,
    listingsPaused: 0,
    bookingsInWindow: 0,
    windowDays: 30,
    setupStepsDone: 1,
    setupStepsTotal: 4,
    setupPct: 25,
    openSignals: [],
    activationScore: 70,
  },
  renewals: {
    renewalDueAt: "2026-12-20T00:00:00.000Z",
    daysToRenewal: 6,
    trialEndsAt: null,
    daysToTrialEnd: null,
    datesSource: "CS_RECORDED",
    subscriptionReady: false,
    billing: { state: "needs_domain_api", owner: "product" },
  },
  support: { open: 2, high: 1 },
  account: { ownerSub: null, revision: null },
  tasks: [
    {
      id: "kx_cst_1",
      orgRef: "org_demo_1",
      market: "EG",
      kind: "ESCALATION",
      category: "RENEWAL",
      title: "Renewal follow-up",
      status: "OPEN",
      priority: "HIGH",
      escalationLevel: 1,
      escalationReason: "RENEWAL_RISK",
      supportTicketId: null,
      assigneeSub: null,
      dueAt: null,
      revision: 0,
      overdue: false,
    },
  ],
};

describe("customerSuccess helpers", () => {
  it("builds overview query and health tone", () => {
    expect(overviewQueryPath({ health: "RED", owner: "me", q: "demo" })).toContain("health=RED");
    expect(healthTone("RED")).toBe("danger");
    expect(csTitleLooksSensitive("call +201234567890")).toBe(true);
    expect(csTitleLooksSensitive("Follow up onboarding")).toBe(false);
  });

  it("flags at-risk orgs", () => {
    expect(atRiskOrgs(overview.organisations as never).map((r) => r.orgRef)).toEqual(["org_demo_1"]);
  });

  it("wires Business workspace + CS roles", () => {
    expect(workspaceForOpsPath("/control-center/customer-success")).toBe("business");
    expect(workspaceForOpsPath("/control-center/customer-success/orgs/x")).toBe("business");
    expect(canOpen(["kiorly_ops"], "/control-center/customer-success")).toBe(true);
    expect(canOpen(["marketplace_super_admin"], "/control-center/customer-success")).toBe(false);
    expect(canOpen(["kiorly_sales"], "/control-center/customer-success")).toBe(true);
  });
});

describe("Control Center Customer Success UI (OPS-01)", () => {
  it("shows disabled state when FEATURE_DISABLED", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/customer-success/overview", () =>
        HttpResponse.json(
          { code: "FEATURE_DISABLED", message: "off", key: "CONTROL_CENTER_CUSTOMER_SUCCESS_ENABLED", scope: "env" },
          { status: 403 },
        ),
      ),
    );
    renderOps(<ControlCenterCustomerSuccessPage />);
    expect(await screen.findByTestId("cc-cs-disabled")).toBeInTheDocument();
    expect(screen.getByTestId("cc-cs-page")).toHaveAttribute("data-cs-enabled", "false");
  });

  it("renders portfolio summary and opens health catalogue", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/v1/admin/internal/control-center/customer-success/overview", () => HttpResponse.json(overview)),
      http.get("/api/v1/admin/internal/control-center/customer-success/tasks", () => HttpResponse.json([])),
    );
    renderOps(<ControlCenterCustomerSuccessPage />);
    expect(await screen.findByTestId("cc-cs-page")).toHaveAttribute("data-cs-enabled", "true");
    expect(screen.getByTestId("cc-cs-total")).toHaveTextContent("1");
    expect(screen.getByTestId("cc-cs-org-org_demo_1")).toBeInTheDocument();
    await user.click(screen.getByTestId("cc-cs-tab-health"));
    expect(await screen.findByTestId("cc-cs-indicator-onboarding_progress")).toBeInTheDocument();
    expect(screen.getByTestId("cc-cs-health-rule")).toHaveTextContent("worst status");
  });

  it("renders org profile with indicator explanations", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/customer-success/orgs/:orgRef", () => HttpResponse.json(orgDetail)),
    );
    renderOps(
      <Routes>
        <Route path="/control-center/customer-success/orgs/:orgRef" element={<ControlCenterCustomerSuccessOrgPage />} />
      </Routes>,
      { route: "/control-center/customer-success/orgs/org_demo_1" },
    );
    expect(await screen.findByTestId("cc-cs-org-page")).toBeInTheDocument();
    expect(screen.getByTestId("cc-cs-org-overall")).toHaveTextContent(/Red|أحمر/i);
    expect(screen.getByTestId("cc-cs-org-ind-onboarding_progress")).toHaveTextContent("ProviderApplication.record");
    expect(screen.getByTestId("cc-cs-org-support")).toHaveTextContent("2");
    expect(screen.getByTestId("cc-cs-org-task-kx_cst_1")).toBeInTheDocument();
  });

  it("creates a task through the API", async () => {
    const user = userEvent.setup();
    const created: { body: { orgRef?: string; title?: string } | null } = { body: null };
    server.use(
      http.get("/api/v1/admin/internal/control-center/customer-success/overview", () => HttpResponse.json(overview)),
      http.get("/api/v1/admin/internal/control-center/customer-success/tasks", () => HttpResponse.json([])),
      http.post("/api/v1/admin/internal/control-center/customer-success/tasks", async ({ request }) => {
        created.body = (await request.json()) as { orgRef?: string; title?: string };
        return HttpResponse.json({ id: "kx_cst_new", ...created.body, status: "OPEN", revision: 0, overdue: false, market: "EG" });
      }),
    );
    renderOps(<ControlCenterCustomerSuccessPage />);
    await screen.findByTestId("cc-cs-page");
    await user.click(screen.getByTestId("cc-cs-tab-tasks"));
    await user.type(screen.getByTestId("cc-cs-task-org"), "org_demo_1");
    await user.type(screen.getByTestId("cc-cs-task-title"), "Check activation blockers");
    await user.click(screen.getByTestId("cc-cs-task-submit"));
    await waitFor(() => expect(created.body?.orgRef).toBe("org_demo_1"));
    expect(created.body?.title).toBe("Check activation blockers");
  });
});
