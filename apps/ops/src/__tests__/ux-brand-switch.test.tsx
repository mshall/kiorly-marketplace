import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthContext, type AuthCtx } from "@/auth/AuthProvider";
import { configureApi } from "@/api/client";
import { server } from "@/test/mocks/server";
import { StaffPage } from "@/pages/internal/InternalPages";
import i18n from "@/i18n";

/** WS-E regression: the text-only naming sweep once made both brand buttons read "Kiorly", so a super admin could not tell Marketplace from Business. */
describe("WS-E: staff brand switch", () => {
  it("offers two distinguishable choices", async () => {
    await i18n.changeLanguage("en"); configureApi({ getToken: async () => "t" });
    server.use(http.get("*/api/v1/admin/internal/staff", () => HttpResponse.json([])));
    const ctx: AuthCtx = { status: "signedIn", user: { sub: "u1", name: "T", token: "t", roles: ["super_admin"] }, login: async () => {}, logout: async () => {}, completeLogin: async () => "/" };
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AuthContext.Provider value={ctx}><MemoryRouter><StaffPage /></MemoryRouter></AuthContext.Provider></QueryClientProvider>);
    const group = await screen.findByTestId("brand-switch");
    const labels = within(group).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["Marketplace", "Business"]);
    expect(new Set(labels).size).toBe(2);
  });
});
