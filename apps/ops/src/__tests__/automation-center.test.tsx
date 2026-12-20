import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import "@/i18n";
import AutomationCenterPage from "@/pages/AutomationCenterPage";

vi.mock("@/api/client", () => ({
  rawApi: vi.fn(async (_m: string, path: string) => {
    if (path.endsWith("/status")) return { enabled: false, flag: "automation.workflow_runtime", switches: { global: true, tenants: [], products: [], workflows: [] }, actions: [], taxBoundary: "PROHIBITED_BY_FOUNDER_POLICY", valueResults: "NOT_MEASURED" };
    if (path.endsWith("/templates")) return { counts: {}, templates: [{ id: "tpl.ops.stale_followup", version: 1, name: { en: "Stale item follow-up", ar: "x" }, product: "kiorly", riskTier: "R2", lifecycle: "DRAFT", qualification: "FIXTURE_TESTED", requiredReviews: ["template-reviewer", "security"], reviews: [], authorId: "system", workflowId: "ops.stale_followup", executableActions: ["ops.task.create"] }] };
    if (path.includes("platform-center")) return { workflows: [], tenants: 0, killSwitches: { global: true, tenants: 0, products: 0, workflows: 0 } };
    if (path.includes("org-center")) return { tenant: "platform", active: 0, waitingApproval: 0, failed: 0, unknownOutcome: 0, completed: 0, stp: { numerator: 0, denominator: 0, rate: null }, pendingApprovals: [], failures: [] };
    return [];
  }),
  configureApi: vi.fn(),
}));

describe("workflow automation console", () => {
  it("shows the flag OFF state, the tax boundary, NOT_MEASURED value and the template lifecycle", async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><AutomationCenterPage /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId("auto-flag")).toBeTruthy());
    expect(screen.getByTestId("auto-flag").textContent).toMatch(/OFF/);
    expect(screen.getByTestId("auto-flag").textContent).toMatch(/PROHIBITED/);
    expect(screen.getByTestId("auto-flag").textContent).toMatch(/NOT_MEASURED/);
    await waitFor(() => expect(screen.getByTestId("auto-template").textContent).toMatch(/DRAFT/));
    expect(screen.getByTestId("auto-move-VALIDATED")).toBeTruthy();
  });
});
