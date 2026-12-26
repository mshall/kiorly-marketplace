import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import axe from "axe-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { AuthContext, type AuthCtx } from "@/auth/AuthProvider";
import { CONSOLE_ROLES, canOpen } from "@/lib/roleAccess";
import { financeAllowsPath } from "@/lib/financeScopes";
import { server } from "@/test/mocks/server";
import PayControlLayout from "@/pages/pay-control/PayControlLayout";
import { PayRecoveryNavItemView } from "@/pages/pay-recovery/PayRecoveryNavItem";
import PayRecoveryAdminPage, { type ActionPortRequest } from "@/pages/pay-recovery/PayRecoveryAdminPage";
import { canSeePayControlNav, nextDialogFocusIndex } from "@/pages/pay-recovery/payRecoveryModel";

const TAB_IDS = ["overview", "policies", "parameters", "claims", "holds", "reconciliation", "approvals", "audit"] as const;

const authValue = (roles: readonly string[]): AuthCtx => ({
  status: "signedIn",
  user: { sub: "synthetic-user", name: "Synthetic Operator", token: "synthetic-token", roles: [...roles] },
  login: vi.fn(async () => {}),
  logout: vi.fn(async () => {}),
  completeLogin: vi.fn(async () => ""),
});

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="loc-probe">{loc.pathname}</span>;
}

const renderIntegrated = (options: { roles?: readonly string[]; initialPath?: string; pageProps?: Partial<React.ComponentProps<typeof PayRecoveryAdminPage>> } = {}) => {
  const roles = options.roles ?? ["finance"];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nextProvider i18n={i18n}>
        <AuthContext.Provider value={authValue(roles)}>
          <MemoryRouter initialEntries={[options.initialPath ?? "/pay-control"]}>
            <LocationProbe />
            <Routes>
              <Route path="pay-control" element={<PayControlLayout />}>
                <Route index element={<div data-testid="pcc-index-child">Overview child</div>} />
                <Route path="providers" element={<div data-testid="pcc-providers-child">Providers child</div>} />
              </Route>
              <Route path="pay-control/recovery" element={<PayRecoveryAdminPage {...(options.pageProps ?? {})} />} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nextProvider>
    </QueryClientProvider>,
  );
};

const axeIds = async () =>
  (await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] }, rules: { "color-contrast": { enabled: false } } })).violations.map((v) => v.id);

beforeAll(async () => {
  server.use(http.get("*/admin/payments/control-plane", () => HttpResponse.json({ version: 1, source: "fixture", killSwitches: [] })));
  await act(async () => { await i18n.changeLanguage("en"); });
});

afterEach(async () => {
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "en";
});

describe("W583-K1 pay recovery navigation inherits /pay-control role and finance scope", () => {
  it("pure canSeePayControlNav matches canOpen('/pay-control') for every console role and multi-role sets", () => {
    for (const r of CONSOLE_ROLES) expect(canSeePayControlNav([r])).toBe(canOpen([r], "/pay-control"));
    for (const roles of [[], ["finance", "support"], ["ops_admin", "marketing"], ["platform_owner"], ["support", "marketing"]]) {
      expect(canSeePayControlNav(roles)).toBe(canOpen(roles, "/pay-control"));
      expect(financeAllowsPath(roles, "/pay-control/recovery")).toBe(canOpen(roles, "/pay-control/recovery") && financeAllowsPath(roles, "/pay-control"));
    }
  });

  it("nav item marks aria-current=page when mounted on the recovery route", () => {
    render(
      <MemoryRouter initialEntries={["/pay-control/recovery"]}>
        <ul><PayRecoveryNavItemView roles={["finance"]} label="Recovery" /></ul>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("pay-recovery-nav-entry").getAttribute("aria-current")).toBe("page");
  });

  it("pure canSeePayControlNav explicit allow and deny cases", () => {
    expect(canSeePayControlNav(["finance"])).toBe(true);
    expect(canSeePayControlNav(["ops_admin"])).toBe(true);
    expect(canSeePayControlNav(["support"])).toBe(false);
    expect(canSeePayControlNav(["marketplace_super_admin"])).toBe(false);
    expect(canSeePayControlNav([])).toBe(false);
  });

  for (const role of ["finance", "ops_admin", "platform_owner"]) {
    it(`shows recovery navigation entry for ${role} inside pay-control nav list`, () => {
      renderIntegrated({ roles: [role], initialPath: "/pay-control" });
      const entry = screen.getByTestId("pay-recovery-nav-entry");
      expect(entry.getAttribute("href")).toBe("/pay-control/recovery");
      expect(entry.textContent).toBe(i18n.t("recoveryDesk.title"));
      expect(entry.parentElement?.tagName).toBe("LI");
      const nav = screen.getByRole("navigation", { name: i18n.t("pcc.modules") });
      expect(nav.contains(entry)).toBe(true);
    });
  }

  for (const role of ["support", "marketing", "marketplace_super_admin", "kiorly_support"]) {
    it(`hides recovery navigation entry when ${role} cannot open route`, () => {
      renderIntegrated({ roles: [role], initialPath: "/pay-control" });
      expect(screen.queryByTestId("pay-recovery-nav-entry")).toBeNull();
    });
  }

  it("hides recovery navigation entry for anonymous empty roles", () => {
    renderIntegrated({ roles: [], initialPath: "/pay-control" });
    expect(screen.queryByTestId("pay-recovery-nav-entry")).toBeNull();
  });

  it("keyboard Enter on focused recovery nav entry navigates to /pay-control/recovery and back link returns to /pay-control", async () => {
    renderIntegrated({ roles: ["finance"], initialPath: "/pay-control", pageProps: { actionPort: async () => ({ ok: false, code: "NOT_INTEGRATED" }) } });
    const entry = screen.getByTestId("pay-recovery-nav-entry");
    entry.focus();
    expect(document.activeElement).toBe(entry);
    await userEvent.setup().keyboard("{Enter}");
    await screen.findByTestId("pay-recovery-admin");
    expect(screen.getByTestId("loc-probe").textContent).toBe("/pay-control/recovery");

    const back = screen.getByTestId("pay-recovery-back-link");
    expect(back.getAttribute("href")).toBe("/pay-control");
    back.focus();
    await userEvent.setup().keyboard("{Enter}");
    await waitFor(() => expect(screen.getByTestId("loc-probe").textContent).toBe("/pay-control"));
    expect(screen.getByTestId("pcc-index-child")).toBeTruthy();
  });
});

describe("W583-K1 pure dialog focus index helper", () => {
  it("nextDialogFocusIndex handles zero/negative counts and out-of-range current index deterministically", () => {
    expect(nextDialogFocusIndex(0, 1, 0)).toBe(-1);
    expect(nextDialogFocusIndex(2, -1, 0)).toBe(-1);
    expect(nextDialogFocusIndex(0, 1, -3)).toBe(-1);
    expect(nextDialogFocusIndex(-1, 1, 4)).toBe(0);
    expect(nextDialogFocusIndex(-1, -1, 4)).toBe(3);
    expect(nextDialogFocusIndex(4, 1, 4)).toBe(0);
    expect(nextDialogFocusIndex(5, -1, 4)).toBe(3);
  });

  it("nextDialogFocusIndex moves forward/back and wraps both directions", () => {
    expect(nextDialogFocusIndex(1, 1, 4)).toBe(2);
    expect(nextDialogFocusIndex(1, -1, 4)).toBe(0);
    expect(nextDialogFocusIndex(3, 1, 4)).toBe(0);
    expect(nextDialogFocusIndex(0, -1, 4)).toBe(3);
    expect(nextDialogFocusIndex(0, 1, 1)).toBe(0);
    expect(nextDialogFocusIndex(0, -1, 1)).toBe(0);
  });
});

describe("W583-K1 keyboard-only journey across 8 tabs, dialog trap, Escape and focus return", () => {
  it("arrow keys rove focus and selection across all 8 tabs with one tab stop, Home/End and wrap", async () => {
    renderIntegrated({ initialPath: "/pay-control/recovery" });
    const user = userEvent.setup();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(8);
    tabs[0]!.focus();

    for (let step = 1; step < 8; step++) {
      await user.keyboard("{ArrowRight}");
      const expected = tabs[step]!;
      expect(document.activeElement).toBe(expected);
      expect(expected.getAttribute("aria-selected")).toBe("true");
      expect(expected.getAttribute("data-tab-id")).toBe(TAB_IDS[step]);
      expect(tabs.filter((t) => t.tabIndex === 0)).toEqual([expected]);
    }
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tabs[0]!);
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(tabs[7]!);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(tabs[0]!);
  });

  it("Tab order from selected tab goes into active panel and never onto inactive roving tabs; Shift+Tab returns to tab", async () => {
    renderIntegrated({ initialPath: "/pay-control/recovery" });
    const user = userEvent.setup();
    const tabs = screen.getAllByRole("tab");
    tabs[0]!.focus();
    await user.keyboard("{ArrowRight}");
    const selected = document.activeElement as HTMLElement;
    expect(selected.getAttribute("data-tab-id")).toBe("policies");
    await user.tab();
    expect(selected.contains(document.activeElement)).toBe(false);
    expect(tabs.slice(1).includes(document.activeElement as HTMLElement)).toBe(false);
    const activePanel = document.querySelector('[role="tabpanel"]:not([hidden])');
    expect(activePanel?.contains(document.activeElement) || document.activeElement === activePanel).toBe(true);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(selected);
  });

  it("Arabic RTL maps ArrowLeft forward and ArrowRight backward across tabs", async () => {
    await act(async () => { await i18n.changeLanguage("ar"); });
    document.documentElement.dir = "rtl";
    renderIntegrated({ initialPath: "/pay-control/recovery" });
    const user = userEvent.setup();
    expect(screen.getByTestId("pay-recovery-admin").getAttribute("dir")).toBe("rtl");
    const tabs = screen.getAllByRole("tab");
    tabs[0]!.focus();
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement?.getAttribute("data-tab-id")).toBe("policies");
    expect(document.activeElement).toBe(tabs[1]!);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("data-tab-id")).toBe("overview");
    await act(async () => { await i18n.changeLanguage("en"); });
  });

  it("keyboard-only journey: rove to Claims, open dialog with Enter, Tab/Shift+Tab trapped inside dialog, Escape returns focus to trigger", async () => {
    const port = vi.fn(async (_req: ActionPortRequest) => ({ ok: false, code: "NOT_CONNECTED" }));
    renderIntegrated({ initialPath: "/pay-control/recovery", pageProps: { actionPort: port } });
    const user = userEvent.setup();
    const tabs = screen.getAllByRole("tab");
    tabs[0]!.focus();
    for (let k = 0; k < 3; k++) await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("data-tab-id")).toBe("claims");

    const trigger = screen.getByTestId("review-clm-syn-0001") as HTMLElement;
    expect(trigger.tabIndex).toBe(0);
    trigger.focus();
    await user.keyboard("{Enter}");

    const dialog = await waitFor(() => {
      const d = document.querySelector("dialog");
      if (!d || !d.hasAttribute("open")) throw new Error("dialog not open");
      return d as HTMLDialogElement;
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.textContent).toContain(i18n.t("recoveryDesk.makerCheckerRequired"));

    for (let i = 0; i < 10; i++) {
      const before = document.activeElement;
      await user.keyboard("{Tab}");
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(before);
    }
    for (let i = 0; i < 4; i++) {
      await user.keyboard("{Shift>}{Tab}{/Shift}");
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    expect(port).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("dialog")?.hasAttribute("open") ?? false).toBe(false));
    expect(document.activeElement).toBe(trigger);
    expect(port).not.toHaveBeenCalled();
  });

  it("focus returns to trigger also when dialog is closed via its Cancel button by keyboard", async () => {
    renderIntegrated({ initialPath: "/pay-control/recovery", pageProps: { actionPort: async () => ({ ok: true, code: "OK" }) } });
    const user = userEvent.setup();
    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    const trigger = screen.getByTestId("review-clm-syn-0001") as HTMLElement;
    trigger.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.querySelector("dialog")?.hasAttribute("open")).toBe(true));
    const cancelBtn = screen.getAllByRole("button", { name: i18n.t("recoveryDesk.dialogCancel") }).find((b) => b.closest("dialog"));
    expect(cancelBtn).toBeTruthy();
    cancelBtn!.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.querySelector("dialog")?.hasAttribute("open")).toBe(false));
    expect(document.activeElement).toBe(trigger);
  });
});

describe("W583-K1 axe on all 8 tabs x en/ar (16 renders), RTL money and negative paths", () => {
  for (const lang of ["en", "ar"] as const) {
    for (const tabId of TAB_IDS) {
      it(`axe 0 violations on tab ${tabId} in ${lang}`, async () => {
        await act(async () => { await i18n.changeLanguage(lang); });
        if (lang === "ar") document.documentElement.dir = "rtl";
        renderIntegrated({ initialPath: "/pay-control/recovery", pageProps: { initialTab: tabId, actionPort: async () => ({ ok: false, code: "NI" }) } });
        expect(screen.getByTestId("panel-" + tabId)).toBeTruthy();
        expect(await axeIds()).toEqual([]);
        await act(async () => { await i18n.changeLanguage("en"); });
      });
    }
  }

  it("Arabic RTL container has dir=rtl and every money span has dir=ltr", async () => {
    await act(async () => { await i18n.changeLanguage("ar"); });
    document.documentElement.dir = "rtl";
    renderIntegrated({ initialPath: "/pay-control/recovery" });
    const root = screen.getByTestId("pay-recovery-admin");
    expect(root.getAttribute("dir")).toBe("rtl");
    const moneySpans = root.querySelectorAll('[data-testid="ltr-money"]');
    expect(moneySpans.length).toBeGreaterThan(0);
    for (const s of moneySpans) {
      expect(s.getAttribute("dir")).toBe("ltr");
      expect(s.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    }
  });

  it("negative path 1: unvalidated parameters keep money actions disabled with reason and port never called", async () => {
    const port = vi.fn(async (_req: ActionPortRequest) => ({ ok: true, code: "SHOULD_NOT_HAPPEN" }));
    renderIntegrated({ initialPath: "/pay-control/recovery", pageProps: { actionPort: port } });
    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    const wo = screen.getByTestId("writeoff-clm-syn-0001");
    expect(wo).toHaveProperty("disabled", true);
    expect(screen.getByTestId("writeoff-reason-clm-syn-0001").textContent).toBe(i18n.t("recoveryDesk.reasonGateInactive"));
    fireEvent.click(wo);
    expect(port).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabHolds") }));
    const rel = screen.getByTestId("release-hld-syn-0001");
    expect(rel).toHaveProperty("disabled", true);
    fireEvent.click(rel);
    expect(port).not.toHaveBeenCalled();
  });

  it("negative path 2: kill switch off renders neutral unavailable state, disabled holds actions and readable audit without success", async () => {
    const port = vi.fn(async (_req: ActionPortRequest) => ({ ok: true, code: "SHOULD_NOT_HAPPEN" }));
    renderIntegrated({ initialPath: "/pay-control/recovery", pageProps: { flags: { recoveryEnabled: false, holdsEnabled: false }, actionPort: port } });
    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabClaims") }));
    expect(screen.getByText(i18n.t("recoveryDesk.flagOffRecovery"))).toBeTruthy();
    expect(screen.queryByText(i18n.t("recoveryDesk.actionSuccess"))).toBeNull();
    expect(screen.queryByTestId("writeoff-clm-syn-0001")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabHolds") }));
    const rel = screen.getByTestId("release-hld-syn-0001");
    expect(rel).toHaveProperty("disabled", true);
    fireEvent.click(rel);

    fireEvent.click(screen.getByRole("tab", { name: i18n.t("recoveryDesk.tabAudit") }));
    expect(screen.getByText("POLICY_DRAFT_CREATED")).toBeTruthy();
    expect(port).not.toHaveBeenCalled();
  });
});
