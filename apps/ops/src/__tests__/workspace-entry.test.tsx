import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthContext, type AuthCtx } from "@/auth/AuthProvider";
import { configureApi } from "@/api/client";
import { server } from "@/test/mocks/server";
import { AppRoutes } from "@/App";
import i18n from "@/i18n";
import { canOpen } from "@/lib/roleAccess";
import { entryPathForRoles, entryWorkspaceForRoles, workspaceForOpsPath, workspaceFromEntryPath } from "@/lib/workspaces";

const ctx = (roles: string[]): AuthCtx => ({ status: "signedIn", user: { sub: "u1", name: "Synthetic", token: "t", roles }, login: async () => {}, logout: async () => {}, completeLogin: async () => "/" });
function mount(roles: string[], route: string, apiStatus = 200) {
  server.use(
    http.get("*/api/v1/admin/internal/me", () => HttpResponse.json({ controlCenter: { enabled: true } })),
    http.get("*/api/v1/admin/*", () => HttpResponse.json(apiStatus === 200 ? [] : { code: "ERR" }, { status: apiStatus })),
  );
  void i18n.changeLanguage("en"); configureApi({ getToken: async () => "t" }); sessionStorage.clear();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><AuthContext.Provider value={ctx(roles)}><MemoryRouter initialEntries={[route]}><AppRoutes /></MemoryRouter></AuthContext.Provider></QueryClientProvider>);
}

describe("workspace entry helpers (single admin origin)", () => {
  it("each super role has its own stable entry; platform_owner defaults to global", () => {
    expect(entryPathForRoles(["platform_owner"])).toBe("/global");
    expect(entryPathForRoles(["platform_owner", "marketplace_super_admin"])).toBe("/global");
    expect(entryPathForRoles(["marketplace_super_admin"])).toBe("/marketplace");
    expect(entryPathForRoles(["business_super_admin"])).toBe("/business");
    expect(entryPathForRoles(["kiorly_support"])).toBe("/business");
    expect(entryWorkspaceForRoles(["patient"])).toBeUndefined();
    expect(entryPathForRoles([])).toBe("/no-access");
  });
  it("only the exact entry paths select a workspace; the host and query never do", () => {
    expect(workspaceFromEntryPath("/global")).toBe("global");
    expect(workspaceFromEntryPath("/marketplace/")).toBe("marketplace");
    expect(workspaceFromEntryPath("/business")).toBe("business");
    expect(workspaceFromEntryPath("/business/x")).toBeUndefined();
    expect(workspaceFromEntryPath("/businessx")).toBeUndefined();
    expect(workspaceForOpsPath("/marketplace")).toBe("marketplace");
    for (const p of ["/global", "/marketplace", "/business"]) expect(canOpen(["platform_owner"], p)).toBe(true);
  });
});

describe("workspace entry routes", () => {
  beforeEach(() => { vi.stubEnv("VITE_ADMIN_SINGLE_ORIGIN", "1"); });
  afterEach(() => { vi.unstubAllEnvs(); });
  it.each([["platform_owner", "global"], ["marketplace_super_admin", "marketplace"], ["business_super_admin", "business"]])("%s lands on %s from /", async (role, ws) => {
    mount([role], "/");
    expect((await screen.findByTestId("workspace-entry")).getAttribute("data-workspace")).toBe(ws);
  });
  it("platform_owner may open all three entries", async () => {
    for (const ws of ["global", "marketplace", "business"]) {
      const { unmount } = mount(["platform_owner"], `/${ws}`);
      expect((await screen.findByTestId("workspace-entry")).getAttribute("data-workspace")).toBe(ws);
      unmount();
    }
  });
  it("a product super admin typing the other entry gets the access-denied page, with a way back that is not the refused address and no loop", async () => {
    mount(["marketplace_super_admin"], "/business");
    const denied = await screen.findByTestId("no-access-page");
    expect(screen.queryByTestId("workspace-entry")).toBeNull();
    expect(screen.getByTestId("no-access-home").getAttribute("href")).toBe("/marketplace");
    expect(denied.textContent).not.toMatch(/marketplace_super_admin|business_super_admin|platform_owner/);
  });
  it("business_super_admin typing /global is refused and sent back to /business only by link", async () => {
    mount(["business_super_admin"], "/global");
    await screen.findByTestId("no-access-page");
    expect(screen.getByTestId("no-access-home").getAttribute("href")).toBe("/business");
  });
  it("when the workspace APIs fail the cards say so; they do not show zero counts", async () => {
    mount(["platform_owner"], "/global", 500);
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("dash-outbox-dead")).toBeNull();
  });
});

describe("single-origin flag defaults OFF", () => {
  it("without the flag a Business-only role is still sent to the Business host (previous behaviour, rollback path)", async () => {
    mount(["business_super_admin"], "/");
    expect((await screen.findByTestId("no-access-reason")).textContent).toMatch(/Kiorly-only role/);
    expect(screen.queryByTestId("workspace-entry")).toBeNull();
  });
});
