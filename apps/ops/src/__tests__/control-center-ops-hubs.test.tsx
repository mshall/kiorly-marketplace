import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import ControlCenterHealthPage from "@/pages/ControlCenterHealthPage";
import ControlCenterCompliancePage from "@/pages/ControlCenterCompliancePage";
import ControlCenterContentPage from "@/pages/ControlCenterContentPage";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";

describe("Control Center R-19 ops hubs", () => {
  it("health hub aggregates ready + outbox + adapters links", async () => {
    server.use(
      http.get("/api/v1/health/ready", () => HttpResponse.json({ status: "ready", db: "up" })),
      http.get("/api/v1/admin/outbox", () => HttpResponse.json({ stats: { dead: 1, pending: 2 } })),
      http.get("/api/v1/admin/integrations-center", () =>
        HttpResponse.json({ summary: { total: 4, real: 1, mock: 3, drift: 0, notReady: 1 } }),
      ),
    );
    renderOps(<ControlCenterHealthPage />);
    expect(await screen.findByTestId("cc-health-page")).toBeInTheDocument();
    expect(await screen.findByTestId("cc-health-ready-status")).toHaveTextContent("ready");
    expect(screen.getByTestId("cc-health-link-outbox")).toHaveAttribute("href", "/outbox");
    expect(screen.getByTestId("cc-health-link-integrations")).toHaveAttribute("href", "/integrations");
  });

  it("compliance hub links existing seal / access-review / growth audit / partner surfaces", () => {
    renderOps(<ControlCenterCompliancePage />);
    expect(screen.getByTestId("cc-compliance-page")).toBeInTheDocument();
    expect(screen.getByTestId("cc-compliance-link-seal")).toHaveAttribute("href", "/comms");
    expect(screen.getByTestId("cc-compliance-link-access-review")).toHaveAttribute("href", "/access-review");
    expect(screen.getByTestId("cc-compliance-link-growth-audit")).toHaveAttribute("href", "/growth/audit");
    expect(screen.getByTestId("cc-compliance-link-partner-verification")).toHaveAttribute("href", "/partner-onboarding");
  });

  it("content hub reuses growth landing + growth SEO links for supers and shows CMS publish panel", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({ code: "FEATURE_DISABLED", key: "CONTROL_CENTER_CMS_PUBLISH_ENABLED" }, { status: 403 }),
      ),
    );
    renderOps(<ControlCenterContentPage />);
    expect(screen.getByTestId("cc-content-link-landing-pages")).toHaveAttribute("href", "/growth/landing-pages");
    expect(screen.getByTestId("cc-content-link-growth-seo")).toHaveAttribute("href", "/growth/seo");
    expect(screen.getByTestId("cc-cms-publish-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("cc-cms-publish-flag-off")).toBeInTheDocument();
  });

  it("content ops summary shows real pipeline counts when CMS flag is on", async () => {
    server.use(
      http.get("/api/v1/admin/internal/control-center/cms/catalogue", () =>
        HttpResponse.json({
          enabled: true,
          pipeline: ["DRAFT", "VALIDATED", "PREVIEWED", "IN_REVIEW", "APPROVED", "SCHEDULED", "PUBLISHED", "VERIFIED"],
          contentTypes: [{ type: "MARKETPLACE_PAGE", templateFields: ["title"] }],
        }),
      ),
      http.get("/api/v1/admin/internal/control-center/cms/ops-summary", () =>
        HttpResponse.json({
          contract: "kiorly.cms-ops-summary.v1",
          documents: 2,
          stagingLive: 1,
          surfaces: ["marketplace"],
          byStatus: { DRAFT: 1, PUBLISHED: 1 },
          note: "Counts from CmsContentDocument / CmsPublishStaging only — no fabricated traffic.",
        }),
      ),
    );
    renderOps(<ControlCenterContentPage />);
    expect(await screen.findByTestId("cc-cms-ops-summary")).toBeInTheDocument();
    expect(screen.getByTestId("cc-cms-ops-documents")).toHaveTextContent("2");
    expect(screen.getByTestId("cc-cms-ops-staging")).toHaveTextContent("1");
    expect(screen.getByTestId("cc-cms-ops-note")).toHaveTextContent(/no fabricated traffic/i);
  });
});
