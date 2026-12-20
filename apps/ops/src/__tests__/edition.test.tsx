import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { KIORLY_ROUTES, parseHosts, pathInEdition, resolveEdition } from "@/lib/edition";
import { workspaceForOpsPath } from "@/lib/workspaces";
import { http, HttpResponse } from "msw";
import { server } from "@/test/mocks/server";

describe("edition resolution (same console on admin.<env>.kiorex.com and admin.<env>.kiorly.com)", () => {
  const hosts = "admin.test.kiorly.example, ADMIN.pilot.kiorly.example";
  it("follows the host when the build lists the Kiorly admin hosts", () => {
    expect(parseHosts(hosts)).toEqual(["admin.test.kiorly.example", "admin.pilot.kiorly.example"]);
    expect(resolveEdition({ VITE_KIORLY_ADMIN_HOSTS: hosts }, "admin.test.kiorly.example")).toBe("kiorly");
    expect(resolveEdition({ VITE_KIORLY_ADMIN_HOSTS: hosts }, "Admin.Pilot.Kiorly.Example")).toBe("kiorly");
    expect(resolveEdition({ VITE_KIORLY_ADMIN_HOSTS: hosts }, "admin.test.other.example")).toBe("marketplace");
  });
  it("defaults to the Kiorly super admin and lets a dedicated build force an edition", () => {
    expect(resolveEdition({}, "anything.example")).toBe("marketplace");
    expect(resolveEdition({ VITE_OPS_EDITION: "kiorly" }, "anything.example")).toBe("kiorly");
    expect(resolveEdition({ VITE_OPS_EDITION: "marketplace", VITE_KIORLY_ADMIN_HOSTS: hosts }, "admin.test.kiorly.example")).toBe("marketplace");
    expect(resolveEdition({ VITE_OPS_EDITION: "nonsense" }, "x")).toBe("marketplace");
  });
  it("Kiorly views are the provider-product views; patient-side and growth views stay with the Kiorly super admin", () => {
    for (const p of ["/providers", "/commissions/42", "/partner-leads", "/leads", "/kiorly-markets", "/leads/settings", "/flags"]) expect(pathInEdition("kiorly", p), p).toBe(true);
    for (const p of ["/bookings", "/moderation", "/safety", "/held-deposits", "/home-gate", "/growth", "/growth/campaigns", "/acquisition", "/providersx"]) expect(pathInEdition("kiorly", p), p).toBe(false);
    expect(pathInEdition("marketplace", "/growth")).toBe(true);
    expect(new Set(KIORLY_ROUTES).size).toBe(KIORLY_ROUTES.length);
  });
});

/** The edition is read once at import time (a build-time and host-time fact), so each case loads fresh modules with its own environment. */
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  await import("@/i18n");
  const [{ OpsLayout }, { EditionHead }, edition, { renderOps }] = await Promise.all([import("@/components/OpsLayout"), import("@/components/EditionHead"), import("@/lib/edition"), import("@/test/utils")]);
  return { OpsLayout, EditionHead, edition, renderOps };
}
beforeEach(() => { sessionStorage.clear(); server.use(http.get("*/api/v1/admin/partner-leads/unread", () => HttpResponse.json({ count: 0 })), http.get("*/api/v1/admin/leads/summary", () => HttpResponse.json({ byStatus: { NEW: 2 }, newLastSevenDays: 2, unassignedOpen: 2, testLeads: 0 }))); });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("layout per edition", () => {
  const shell = (OpsLayout: React.ComponentType) => (
    <Routes><Route element={<OpsLayout />}><Route path="/providers" element={<p>providers page</p>} /></Route></Routes>
  );
  it("Kiorly super admin: full navigation, Growth group, Kiorly logo", async () => {
    const { OpsLayout, renderOps } = await load({ VITE_OPS_EDITION: "marketplace" });
    renderOps(shell(OpsLayout), { route: "/providers" });
    const nav = screen.getByTestId("sidebar-nav");
    // Control Center: the nav is filtered by workspace, so the whole console is the union over the three workspaces.
    expect(screen.getByTestId("kiorly-logo")).toBeInTheDocument(); // one brand in both editions
    const seen = new Set<string>();
    for (const w of ["global", "business", "marketplace"]) { fireEvent.click(screen.getByTestId(`workspace-${w}`)); screen.getByTestId("sidebar-nav").querySelectorAll("a").forEach((a) => seen.add(a.getAttribute("href") ?? "")); }
    expect(seen.size).toBeGreaterThan(20); expect(nav).toBeTruthy();
    expect(screen.getByTestId("growth-nav")).toBeInTheDocument(); // Growth belongs to the Marketplace workspace (the last one opened)
  });
  it("Kiorly admin: only provider views, no Growth group, Kiorly lockup (Arabic lockup in Arabic), no Kiorly logo", async () => {
    const { OpsLayout, renderOps } = await load({ VITE_OPS_EDITION: "kiorly" });
    const { unmount } = renderOps(shell(OpsLayout), { route: "/providers" });
    const links = [...screen.getByTestId("sidebar-nav").querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links.length).toBeGreaterThan(5);
    // Business workspace: never a Marketplace-only route.
    for (const href of links) expect(workspaceForOpsPath(String(href)), String(href)).not.toBe("marketplace");
    expect(links).not.toContain("/bookings"); expect(links).not.toContain("/safety"); expect(links).not.toContain("/growth-analytics");
    expect(screen.queryByTestId("growth-nav")).toBeNull(); expect(screen.queryByTestId("mobile-growth-link")).toBeNull();
    const logo = screen.getByTestId("kiorly-logo"); expect(logo.querySelector("svg[data-product=business]")).not.toBeNull();
    expect(document.body.innerHTML).not.toMatch(/kiorex-logo|KIOREX/i); expect(logo.querySelector("svg[data-kiorly-logo]")).not.toBeNull();
    unmount();
    renderOps(shell(OpsLayout), { route: "/providers", lang: "ar" });
    expect(screen.getByTestId("kiorly-logo").querySelector("svg")?.getAttribute("aria-label")).toBe("كيورلي");
    expect(screen.getByText("مركز تحكم كيورلي")).toBeInTheDocument();
  });
  it("Marketplace edition replaces legacy Ops title; Business edition sets Control Center title, icon and noindex", async () => {
    document.head.innerHTML = '<title>Kiorly Ops</title><meta name="description" content="x"><link rel="icon" href="/favicon.svg"><link rel="manifest" href="/manifest.webmanifest">';
    const k = await load({ VITE_OPS_EDITION: "marketplace" }); k.renderOps(<k.EditionHead />);
    expect(document.title).toBe("Kiorly Control Center (Marketplace)");
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe("Kiorly Control Center for the marketplace host");
    const { EditionHead, renderOps } = await load({ VITE_OPS_EDITION: "kiorly" });
    renderOps(<EditionHead />);
    expect(document.title).toBe("Kiorly Control Center");
    expect(document.head.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/favicon.svg");
    expect(document.head.querySelector('link[rel="manifest"]')).toBeNull();
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex,nofollow");
  });
  it("a Kiorly-only path is not routed in the Kiorly admin (redirects to the role home)", async () => {
    const { edition, renderOps } = await load({ VITE_OPS_EDITION: "kiorly" });
    const Where = () => <p data-testid="at">{useLocation().pathname}</p>;
    const Gate = () => { const { pathname } = useLocation(); return edition.pathInEdition(edition.OPS_EDITION, pathname) ? <Where /> : <Navigate to={edition.KIORLY_HOME_ROUTE} replace />; };
    renderOps(<Routes><Route path="*" element={<><Gate /></>} /></Routes>, { route: "/growth/campaigns" });
    expect(screen.getByTestId("at")).toHaveTextContent("/home");
  });
});
