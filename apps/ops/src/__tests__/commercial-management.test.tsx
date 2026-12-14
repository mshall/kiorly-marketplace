import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import ControlCenterCommercialManagementPage from "@/pages/ControlCenterCommercialManagementPage";
import { COM_API, COM_PANEL_IDS } from "@/lib/commercialManagement";
import { canOpen } from "@/lib/roleAccess";
import { workspaceForOpsPath } from "@/lib/workspaces";

const catalogue = {
  schema: "kiorly.commercial-management.catalogue.v1",
  competingCatalogue: false as const,
  panels: COM_PANEL_IDS.map((id, i) => ({
    id,
    comId: `COM-${String(i + 1).padStart(2, "0")}`,
    titleEn: id,
    titleAr: id,
    binds: ["admin/kiorly-plans"],
  })),
  capabilities: { canRead: true, canPropose: true, canApprove: true, marketplaceMutationDenied: false },
  residual: { dentalPlanPrice: "Founder publish" },
};

const dental = {
  product: "DENTAL" as const,
  marketCode: "EG",
  priceStatus: "NO_ACTIVE_PRICE" as const,
  reasonCode: "NO_ACTIVE_PRICE",
  editions: ["LITE", "PRO", "CHAIN"],
  activePriceCount: 0,
  configured: false,
  messageEn: "No active Dental PlanPrice. Leave NO_ACTIVE_PRICE until the founder publishes amounts — do not invent Egypt prices.",
  messageAr: "لا يوجد سعر نشط",
};

const overview = {
  schema: "kiorly.commercial-management.overview.v1",
  competingCatalogue: false as const,
  capabilities: catalogue.capabilities,
  packages: { dental },
  proposals: { total: 0, pending: 1, scheduled: 0 },
  offers: { count: 0, pending: 0 },
  deepLinks: { plans: "/kiorly-plans", approvals: "/control-center/approvals", simulator: "/control-center/commercial", renewals: "/control-center/renewals" },
  publicSync: { note: "Public pricing/checkout reads product PlanPrice (CMS text ≠ financial amounts)", publicPlansPath: "GET /api/v1/public/plans" },
};

const mount = () =>
  renderOps(
    <Routes>
      <Route path="/control-center/commercial-management" element={<ControlCenterCommercialManagementPage />} />
    </Routes>,
    { route: "/control-center/commercial-management" },
  );

describe("COM Commercial Management Center (ops)", () => {
  it("Business workspace path and role gate", () => {
    expect(workspaceForOpsPath("/control-center/commercial-management")).toBe("business");
    expect(canOpen(["business_super_admin"], "/control-center/commercial-management")).toBe(true);
    expect(canOpen(["marketplace_super_admin"], "/control-center/commercial-management")).toBe(false);
  });

  it("COM-AT overview + Dental NO_ACTIVE_PRICE (no invented Egypt amounts)", async () => {
    server.use(
      http.get(`*/api/v1${COM_API}/catalogue`, () => HttpResponse.json(catalogue)),
      http.get(`*/api/v1${COM_API}/overview`, () => HttpResponse.json(overview)),
      http.get(`*/api/v1${COM_API}/dental`, () => HttpResponse.json(dental)),
      http.get(`*/api/v1${COM_API}/change-history`, () => HttpResponse.json([])),
    );
    mount();
    expect(await screen.findByTestId("com-no-competing")).toBeInTheDocument();
    expect(screen.getByTestId("com-panel-overview")).toBeInTheDocument();
    expect(await screen.findByTestId("com-dental-chip")).toHaveTextContent("NO_ACTIVE_PRICE");
    expect(screen.getByTestId("com-dental-message").textContent ?? "").not.toMatch(/\d+\s*EGP/i);
  });

  it("COM-AT create draft posts propose body; marketplace denial is shown when capabilities say so", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get(`*/api/v1${COM_API}/catalogue`, () =>
        HttpResponse.json({ ...catalogue, capabilities: { ...catalogue.capabilities, marketplaceMutationDenied: false } }),
      ),
      http.get(`*/api/v1${COM_API}/overview`, () => HttpResponse.json(overview)),
      http.get(`*/api/v1${COM_API}/dental`, () => HttpResponse.json(dental)),
      http.post(`*/api/v1${COM_API}/proposals`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: "kpp_dental1", status: "PENDING", product: "DENTAL" }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("com-panel-dentalPlanPrice");
    await user.click(screen.getByTestId("com-panel-dentalPlanPrice"));
    await screen.findByTestId("com-dental-amount");
    await user.type(screen.getByTestId("com-dental-amount"), "999.00");
    await user.click(screen.getByTestId("com-dental-propose"));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ product: "DENTAL", marketCode: "EG", amount: "999.00", currency: "EGP" });
  });

  it("COM-AT deny unauthorized marketplace mutation surfaces in UI", async () => {
    server.use(
      http.get(`*/api/v1${COM_API}/catalogue`, () =>
        HttpResponse.json({
          ...catalogue,
          capabilities: { canRead: true, canPropose: false, canApprove: false, marketplaceMutationDenied: true },
        }),
      ),
      http.get(`*/api/v1${COM_API}/overview`, () => HttpResponse.json(overview)),
      http.get(`*/api/v1${COM_API}/dental`, () => HttpResponse.json(dental)),
    );
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId("com-panel-dentalPlanPrice"));
    expect(await screen.findByTestId("com-marketplace-denied")).toBeInTheDocument();
    expect(screen.queryByTestId("com-dental-propose")).toBeNull();
  });
});
