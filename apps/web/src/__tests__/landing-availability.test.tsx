import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import LandingPage from "@/pages/LandingPage";
import { PrelaunchPanel } from "@/components/search/PrelaunchPanel";
import obAr from "@/i18n/ob.ar.json";
import obEn from "@/i18n/ob.en.json";

const closed = (availability?: object) =>
  http.get("/api/v1/markets", () =>
    HttpResponse.json([{
      code: "EG", live: false, flag: "market.eg.live", state: "GATE",
      availability: availability ?? { state: "PRELAUNCH", bookingOpen: false, showProviderCount: false, publicNotice: "prelaunch", cta: "NOTIFY" },
    }]));

const coverage = http.get("/api/v1/markets", () =>
  HttpResponse.json([{
    code: "EG", live: true, flag: "market.eg.live", state: "LIVE",
    availability: { state: "UNSUPPORTED_AREA", bookingOpen: false, showProviderCount: false, publicNotice: null, cta: "COVERAGE_REQUEST" },
  }]));

const live = http.get("/api/v1/markets", () =>
  HttpResponse.json([{
    code: "EG", live: true, flag: "market.eg.live", state: "LIVE",
    availability: { state: "LIVE", bookingOpen: true, showProviderCount: true, publicNotice: null, cta: "NONE" },
  }]));

describe("guest home: one availability notice (V4 P0)", () => {
  it("closed: launch notification only — no pilot chip and no repeated hero sign-in", async () => {
    server.use(closed());
    renderApp(<LandingPage />, { route: "/" });
    expect(await screen.findByTestId("hero-launch-notice")).toBeInTheDocument();
    expect(screen.getByTestId("prelaunch-inline")).toHaveAttribute("data-kind", "LAUNCH");
    expect(screen.getByTestId("prelaunch-notify")).toBeInTheDocument();
    expect(screen.queryByTestId("hero-status")).toBeNull();
    expect(screen.queryByTestId("hero-join")).toBeNull();
    expect(screen.queryByTestId("hero-signin")).toBeNull();
    expect(screen.getByTestId("landing")).toHaveAttribute("data-cta", "notify");
  });

  it("limited pilot: coverage discovery is the primary CTA", async () => {
    server.use(coverage);
    renderApp(<LandingPage />, { route: "/" });
    expect(await screen.findByTestId("hero-launch-notice")).toBeInTheDocument();
    expect(screen.getByTestId("prelaunch-inline")).toHaveAttribute("data-kind", "COVERAGE");
    expect(screen.getByTestId("prelaunch-notify")).toHaveTextContent(/coverage|تغطية/i);
    expect(screen.queryByTestId("hero-status")).toBeNull();
  });

  it("live: booking badge only, no launch panel", async () => {
    server.use(live);
    renderApp(<LandingPage />, { route: "/" });
    expect(await screen.findByTestId("hero-status")).toBeInTheDocument();
    expect(screen.queryByTestId("hero-launch-notice")).toBeNull();
    expect(screen.getByTestId("landing")).toHaveAttribute("data-cta", "booking");
  });

  it("inline notify form posts LAUNCH interest after consent", async () => {
    server.use(closed());
    let body: Record<string, unknown> | undefined;
    server.use(http.post("/api/v1/launch-interest", async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 });
    }));
    renderApp(<PrelaunchPanel variant="inline" />, { route: "/" });
    const u = userEvent.setup();
    expect(screen.getByTestId("prelaunch-explore")).toHaveAttribute("href", "/discover");
    await u.click(screen.getByTestId("prelaunch-notify"));
    await u.type(screen.getByTestId("prelaunch-contact"), "01012345678");
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    expect(await screen.findByTestId("prelaunch-done")).toBeInTheDocument();
    expect(body).toMatchObject({ kind: "LAUNCH", consent: true, contact: "01012345678" });
  });
});

describe("Arabic auth copy", () => {
  it("replaces the Passport sign-in promise with phone + verification code", () => {
    expect(obAr.entry.signinLead).toBe("سجّل دخولك برقم هاتفك ورمز تحقق يُرسل إليك");
    expect(obAr.entry.passportNote).not.toContain("حساب كيورلي هو طريقة تسجيل الدخول إلى كيورلي");
    expect(obEn.entry.signinLead).toBe("Sign in with your phone number and a verification code sent to you.");
    expect(obEn.entry.passportNote).not.toMatch(/Passport is Kiorly/i);
  });
});
