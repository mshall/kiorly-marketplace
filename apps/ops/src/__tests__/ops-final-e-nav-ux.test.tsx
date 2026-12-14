import { Route, Routes } from "react-router-dom";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import ControlCenterContentPage from "@/pages/ControlCenterContentPage";
import ControlCenterCommercialPage from "@/pages/ControlCenterCommercialPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import {
  OPS_NAV_AUDIT,
  assertOpsNavExpectation,
  awaitingPrOpsNavAudit,
  wiredOpsNavAudit,
} from "@/lib/opsNavAudit";
import { workspaceForOpsPath } from "@/lib/workspaces";

describe("Workstream E — Ops nav audit (CMS + commercial + provider)", () => {
  it("wires tip-main CMS / commercial / legacy providers with correct workspace + role gates", () => {
    for (const row of wiredOpsNavAudit()) {
      expect(assertOpsNavExpectation(row), JSON.stringify(row)).toEqual([]);
    }
  });

  it("notes Commercial Management (#274) and Provider 360 (#275) as awaiting merge", () => {
    const awaiting = awaitingPrOpsNavAudit();
    expect(awaiting.map((r) => r.awaitsPr).sort()).toEqual([274, 275]);
    expect(workspaceForOpsPath("/control-center/commercial")).toBe("global");
    // Tip main does not yet map commercial-management / control-center/providers (those land with #274/#275).
    expect(workspaceForOpsPath("/control-center/commercial-management")).toBeUndefined();
    expect(workspaceForOpsPath("/control-center/providers")).toBeUndefined();
  });

  it("exposes EN+AR nav labels for every wired navKey", () => {
    for (const row of OPS_NAV_AUDIT) {
      if (row.status !== "wired" || !row.navKey) continue;
      expect((en.nav as Record<string, string>)[row.navKey], `en nav.${row.navKey}`).toBeTruthy();
      expect((ar.nav as Record<string, string>)[row.navKey], `ar nav.${row.navKey}`).toBeTruthy();
    }
  });
});

describe("Workstream E — CMS content UX honesty", () => {
  it("shows flag-off without fabricating ops counts", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({ code: "FEATURE_DISABLED", key: "CONTROL_CENTER_CMS_PUBLISH_ENABLED" }, { status: 403 }),
      ),
    );
    renderOps(
      <Routes>
        <Route path="/control-center/content/:surface" element={<ControlCenterContentPage />} />
      </Routes>,
      { route: "/control-center/content/marketplace" },
    );
    expect(await screen.findByTestId("cc-cms-publish-flag-off")).toBeInTheDocument();
    expect(screen.queryByTestId("cc-cms-ops-summary")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cc-cms-ops-documents")).not.toBeInTheDocument();
    expect(screen.getByTestId("cc-content-page")).toHaveAttribute("data-cms-mode", "marketplace");
  });

  it("renders empty ops honestly when pipeline has zero documents", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({
          enabled: true,
          pipeline: ["DRAFT", "PUBLISHED"],
          contentTypes: [{ type: "MARKETPLACE_PAGE", templateFields: ["title"] }],
        }),
      ),
      http.get("/api/v1/admin/internal/control-center/cms/ops-summary", () =>
        HttpResponse.json({
          contract: "kiorly.cms-ops-summary.v1",
          documents: 0,
          stagingLive: 0,
          surfaces: [],
          byStatus: {},
          note: "Counts from CmsContentDocument / CmsPublishStaging only — no fabricated traffic.",
        }),
      ),
    );
    renderOps(
      <Routes>
        <Route path="/control-center/content" element={<ControlCenterContentPage />} />
      </Routes>,
      { route: "/control-center/content" },
    );
    expect(await screen.findByTestId("cc-cms-ops-empty")).toBeInTheDocument();
    expect(screen.getByTestId("cc-cms-ops-documents")).toHaveTextContent("0");
    expect(screen.getByTestId("cc-cms-ops-note")).toHaveTextContent(/no fabricated traffic/i);
  });

  it("shows unavailable instead of inventing counts when fields are missing", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({ enabled: true, pipeline: ["DRAFT"], contentTypes: [] }),
      ),
      http.get("/api/v1/admin/internal/control-center/cms/ops-summary", () =>
        HttpResponse.json({ surfaces: ["shared"], byStatus: {}, note: "partial" }),
      ),
    );
    renderOps(<ControlCenterContentPage />);
    expect(await screen.findByTestId("cc-cms-ops-documents")).toHaveTextContent(/unavailable|غير متاح/i);
    expect(screen.getByTestId("cc-cms-ops-staging")).toHaveTextContent(/unavailable|غير متاح/i);
  });

  it("surfaces catalogue errors without fake metrics", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({ code: "INTERNAL_ERROR", message: "boom" }, { status: 500 }),
      ),
    );
    renderOps(<ControlCenterContentPage />);
    expect(await screen.findByTestId("cc-cms-publish-error")).toBeInTheDocument();
    expect(screen.queryByTestId("cc-cms-ops-documents")).not.toBeInTheDocument();
  });

  it("renders business surface mode for /content/business", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({ code: "FEATURE_DISABLED", key: "CONTROL_CENTER_CMS_PUBLISH_ENABLED" }, { status: 403 }),
      ),
    );
    renderOps(
      <Routes>
        <Route path="/control-center/content/:surface" element={<ControlCenterContentPage />} />
      </Routes>,
      { route: "/control-center/content/business" },
    );
    expect(await screen.findByTestId("cc-content-page")).toHaveAttribute("data-cms-mode", "business");
  });
});

describe("Workstream E — commercial simulate UX honesty", () => {
  it("starts empty with no fabricated dashboard metrics", () => {
    renderOps(<ControlCenterCommercialPage />);
    expect(screen.getByTestId("cc-commercial-page")).toBeInTheDocument();
    expect(screen.getByTestId("cc-commercial-idle")).toBeInTheDocument();
    expect(screen.getByTestId("cc-commercial-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("cc-commercial-result")).not.toBeInTheDocument();
  });

  it("shows error state when simulate fails (no fake numbers)", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/v1/admin/internal/control-center/commercial-simulate", () =>
        HttpResponse.json({ code: "FORBIDDEN_ROLE", message: "nope" }, { status: 403 }),
      ),
    );
    renderOps(<ControlCenterCommercialPage />);
    await user.click(screen.getByTestId("cc-commercial-run"));
    expect(await screen.findByTestId("cc-commercial-error")).toBeInTheDocument();
    expect(screen.queryByTestId("cc-commercial-result")).not.toBeInTheDocument();
  });

  it("renders SIMULATED result only from API payload", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/v1/admin/internal/control-center/commercial-simulate", () =>
        HttpResponse.json({
          mode: "SIMULATED",
          currency: "EGP",
          deltaMrrMinor: 12,
          estimatedCommissionMinor: 34,
          notes: ["operator inputs only"],
          saas: { recognizedMrrMinor: 100, grossMrrMinor: 100, deltaMrrMinor: 12 },
          marketplace: { completedGmvMinor: 200, netCommissionMinor: 34, commissionEngine: "COM-2", completedCount: 1 },
          ecosystem: {
            combinedPlatformTakeMinor: 46,
            saasRecognizedMrrMinor: 100,
            marketplaceNetCommissionMinor: 34,
            marketplaceCompletedGmvMinor: 200,
          },
        }),
      ),
    );
    renderOps(<ControlCenterCommercialPage />);
    await user.click(screen.getByTestId("cc-commercial-run"));
    await waitFor(() => expect(screen.getByTestId("cc-commercial-mode")).toHaveTextContent("SIMULATED"));
    expect(screen.getByTestId("cc-commercial-result")).toHaveTextContent("12");
  });
});
