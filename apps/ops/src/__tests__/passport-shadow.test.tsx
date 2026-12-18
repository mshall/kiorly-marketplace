import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthContext, type AuthCtx } from "@/auth/AuthProvider";
import { configureApi } from "@/api/client";
import { server } from "@/test/mocks/server";
import { renderOps } from "@/test/utils";
import ControlCenterPassportShadowPage, { canRunShadow } from "@/pages/ControlCenterPassportShadowPage";
import { canOpen } from "@/lib/roleAccess";

const URL = "*/api/v1/admin/passport-v2/shadow/runs";
const row = { id: "run_0", zeroLive: true, seed: 7, providers: 40, load: 0, createdAt: new Date().toISOString() };

function renderAs(roles: string[], stepUp?: () => Promise<void>) {
  const auth: AuthCtx = { status: "signedIn", user: { sub: "u1", name: "U", token: "t", roles }, login: async () => {}, logout: async () => {}, completeLogin: async () => "/", stepUp };
  const W = ({ children }: { children: ReactNode }) => { configureApi({ getToken: async () => "t" }); return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>; };
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><W><MemoryRouter><ControlCenterPassportShadowPage /></MemoryRouter></W></QueryClientProvider>);
}

describe("ops: Passport shadow check", () => {
  it("super admin: confirm dialog, then one POST, shows run id and status", async () => {
    let posts = 0;
    server.use(http.get(URL, () => HttpResponse.json([row])), http.post(URL, () => { posts++; return HttpResponse.json({ id: "run_123", zeroLive: true }, { status: 201 }); }));
    renderOps(<ControlCenterPassportShadowPage />);
    await userEvent.click(await screen.findByTestId("psr-run"));
    expect(posts).toBe(0); // nothing is sent before the confirmation
    await userEvent.click(await screen.findByTestId("psr-confirm"));
    expect(await screen.findByTestId("psr-run-id")).toHaveTextContent("run_123");
    expect(screen.getByTestId("psr-result")).toHaveTextContent("Zero live mutations");
    expect(posts).toBe(1);
  });
  it("cancel sends nothing", async () => {
    let posts = 0;
    server.use(http.get(URL, () => HttpResponse.json([])), http.post(URL, () => { posts++; return HttpResponse.json({}); }));
    renderOps(<ControlCenterPassportShadowPage />);
    await userEvent.click(await screen.findByTestId("psr-run"));
    await userEvent.click(await screen.findByText("Cancel"));
    expect(posts).toBe(0);
  });
  it("non-super-admin: no button, no calls, route closed", async () => {
    let calls = 0;
    server.use(http.get(URL, () => { calls++; return HttpResponse.json([]); }), http.post(URL, () => { calls++; return HttpResponse.json({}); }));
    renderAs(["ops_admin", "support"]);
    expect(await screen.findByTestId("psr-denied")).toBeInTheDocument();
    expect(screen.queryByTestId("psr-run")).toBeNull();
    expect(calls).toBe(0);
    expect(canRunShadow(["ops_admin"])).toBe(false);
    expect(canOpen(["ops_admin"], "/control-center/passport-shadow")).toBe(false);
    expect(canOpen(["super_admin"], "/control-center/passport-shadow")).toBe(true);
  });
  it("missing MFA: STEP_UP_REQUIRED shows the step-up action and no run id", async () => {
    let stepped = false;
    server.use(http.get(URL, () => HttpResponse.json([])), http.post(URL, () => HttpResponse.json({ code: "STEP_UP_REQUIRED", message: "x" }, { status: 401 })));
    renderAs(["super_admin"], async () => { stepped = true; });
    await userEvent.click(await screen.findByTestId("psr-run"));
    await userEvent.click(await screen.findByTestId("psr-confirm"));
    expect(await screen.findByTestId("psr-error")).toHaveTextContent("fresh MFA");
    expect(screen.queryByTestId("psr-result")).toBeNull();
    await userEvent.click(screen.getByTestId("psr-stepup"));
    await waitFor(() => expect(stepped).toBe(true));
  });
  it("other API errors show an alert", async () => {
    server.use(http.get(URL, () => HttpResponse.json([])), http.post(URL, () => HttpResponse.json({ code: "SHADOW_ONLY_IN_ISOLATED_TEST", message: "x" }, { status: 403 })));
    renderOps(<ControlCenterPassportShadowPage />);
    await userEvent.click(await screen.findByTestId("psr-run"));
    await userEvent.click(await screen.findByTestId("psr-confirm"));
    expect(await screen.findByRole("alert")).toHaveTextContent("isolated TEST");
  });
  it("Arabic renders", async () => {
    server.use(http.get(URL, () => HttpResponse.json([])));
    renderOps(<ControlCenterPassportShadowPage />, { lang: "ar" });
    expect(await screen.findByText("تشغيل الفحص الظلّي")).toBeInTheDocument();
  });
});
