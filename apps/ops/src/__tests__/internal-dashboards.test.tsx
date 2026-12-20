import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthContext, type AuthCtx } from "@/auth/AuthProvider";
import { configureApi } from "@/api/client";
import { server } from "@/test/mocks/server";
import RoleHomePage from "@/pages/RoleHomePage";
import { StaffPage, SupportLookupPage } from "@/pages/internal/InternalPages";
import i18n from "@/i18n";
import { CONSOLE_ROLES, STEWARDS, DASHBOARDS_BY_ROLE, ROLE_BRAND, canOpen, dashboardRole } from "@/lib/roleAccess";

/** Department dashboards (3 Dec 2026): every internal role lands on its own dashboard; HR, access review and the masked support lookup. */
let stepUps = 0;
const ctx = (roles: string[]): AuthCtx => ({ status: "signedIn", user: { sub: "u1", name: "Tester", token: "t", roles }, login: async () => {}, logout: async () => {}, stepUp: async () => { stepUps++; }, completeLogin: async () => "/" });
function mount(roles: string[], route: string, el: ReactElement, lang: "en" | "ar" = "en") {
  void i18n.changeLanguage(lang); configureApi({ getToken: async () => "t" });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><AuthContext.Provider value={ctx(roles)}><MemoryRouter initialEntries={[route]}><Routes><Route path={route.split("?")[0]} element={el} /></Routes></MemoryRouter></AuthContext.Provider></QueryClientProvider>);
}
const DASH = (key: string, brand: string) => ({ key, brand, generatedAt: new Date().toISOString(), sections: [
  { id: "seoSettings", state: "not_built", figures: [] },
  { id: "campaigns", to: "/growth/campaigns", figures: [{ key: "status:ACTIVE", value: 2 }] },
  { id: "consentedAnalytics", figures: [{ key: "consentRate30d", value: 64, unit: "percent" }, { key: "consentDecisions30d", value: 120 }] },
] });

describe("department dashboards", () => {
  it("every console role has a brand, at least one dashboard and its home; dashboard role picks a department role", () => {
    for (const r of CONSOLE_ROLES) {
      expect(ROLE_BRAND[r]).toMatch(/marketplace|kiorly/); expect(canOpen([r], "/home")).toBe(true);
      // identity stewards have no dashboard: their home is the governance center
      if (STEWARDS.includes(r)) expect(canOpen([r], "/identity-governance")).toBe(true); else expect(DASHBOARDS_BY_ROLE[r]?.length).toBeGreaterThan(0);
    }
    expect(canOpen(["identity_org_steward"], "/flags")).toBe(false);
    expect(dashboardRole(["marketing"])).toBe("marketing");
    expect(canOpen(["hr"], "/staff")).toBe(true); expect(canOpen(["marketing"], "/staff")).toBe(false); expect(canOpen(["kiorly_support"], "/support-lookup")).toBe(true); expect(canOpen(["sales"], "/flags")).toBe(false);
  });

  it("marketing lands on the marketing dashboard: figures, an honest not-built card, the audit note", async () => {
    let asked = "";
    server.use(http.get("*/api/v1/admin/internal/dashboards/:key", ({ params, request }) => { asked = `${params.key}?${new URL(request.url).searchParams.get("brand")}`; return HttpResponse.json(DASH(String(params.key), "marketplace")); }));
    mount(["marketing"], "/home", <RoleHomePage />);
    expect(await screen.findByTestId("dashboard-marketing")).toBeInTheDocument();
    // The shell mounts with data-testid before the query resolves — wait for the fetch, not only the shell.
    await waitFor(() => expect(asked).toBe("marketing?marketplace"));
    expect(await screen.findByTestId("not-built-seoSettings")).toBeInTheDocument();
    expect(screen.getByTestId("fig-consentedAnalytics-consentRate30d")).toHaveTextContent("64%");
    expect(screen.getByTestId("dash-audited")).toBeInTheDocument();
  });

  it("super admin keeps its overview and switches to any department of either brand; Arabic renders right to left", async () => {
    server.use(http.get("*/api/v1/admin/internal/dashboards/:key", ({ params, request }) => HttpResponse.json(DASH(String(params.key), new URL(request.url).searchParams.get("brand") ?? "marketplace"))));
    mount(["super_admin"], "/home?role=super_admin&dash=legal&brand=kiorly", <RoleHomePage />, "ar");
    const d = await screen.findByTestId("dashboard-legal"); expect(d.getAttribute("data-brand")).toBe("kiorly");
    expect(screen.getByTestId("dash-tab-overview")).toBeInTheDocument(); expect(screen.getByTestId("dash-tab-marketplace:finance")).toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
    await i18n.changeLanguage("en");
  });

  it("HR offboarding asks for a fresh step-up when the API says so, then sends the person through Passport", async () => {
    stepUps = 0;
    server.use(http.get("*/api/v1/admin/internal/staff", () => HttpResponse.json([{ id: "s1", brand: "marketplace", department: "marketing", displayName: "Demo Marketer", workEmail: "m@example.test", roles: ["marketing"], status: "ACTIVE", onboardedAt: new Date().toISOString() }])),
      http.post("*/api/v1/admin/internal/staff/s1/offboard", () => HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "x" }, { status: 401 })));
    mount(["hr"], "/staff", <StaffPage />);
    fireEvent.click(await screen.findByTestId("offboard-start"));
    fireEvent.change(screen.getByTestId("offboard-reason"), { target: { value: "left the company" } });
    fireEvent.click(screen.getByTestId("offboard-confirm"));
    fireEvent.click(await screen.findByTestId("step-up-go"));
    await waitFor(() => expect(stepUps).toBe(1));
  });

  it("support lookup shows a masked status card", async () => {
    server.use(http.get("*/api/v1/admin/internal/support/lookup", () => HttpResponse.json({ ref: "kx_bk_1", kind: "booking", status: "CONFIRMED", masked: true })));
    mount(["support"], "/support-lookup", <SupportLookupPage />);
    fireEvent.change(screen.getByTestId("lookup-ref"), { target: { value: "kx_bk_1" } });
    fireEvent.click(screen.getByTestId("lookup-go"));
    expect(await screen.findByTestId("lookup-card")).toHaveTextContent("CONFIRMED");
  });
});
