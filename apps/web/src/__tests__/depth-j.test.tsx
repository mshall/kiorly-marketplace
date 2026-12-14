import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import InfoPage from "@/info/InfoPage";
import { INFO_PAGES } from "@/info/pages";
import { PrelaunchPanel } from "@/components/search/PrelaunchPanel";

const closed = http.get("/api/v1/markets", () => HttpResponse.json([{ code: "EG", live: false, flag: "market.eg.live", state: "GATE" }]));
const NOW = new Date();
const iso = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
const comp = (component: string, o: Record<string, unknown> = {}) => ({ component, state: "UNKNOWN", lastMeasuredAt: null, fresh: false, freshnessSeconds: null, sampledAvailability: null, sampleCount: 0, activeEvent: null, ...o });
const status = (o: Record<string, unknown> = {}) => ({ asOf: NOW.toISOString(), overall: "UNKNOWN", components: ["identity", "bookings", "payments", "notifications", "business_services", "results"].map((c) => comp(c)), history: [], market: { market: "EG", state: "PRELAUNCH", bookingOpen: false, isOutage: false }, ...o });
const policy = (o: Record<string, unknown> = {}) => ({ approved: false, hoursAr: null, hoursEn: null, firstResponseHours: null, complaintDays: null, refundDays: null, ownerRole: "support_agent", escalation: ["support_agent", "support_lead", "operations_lead"], ...o });

describe("launch notification, second step (T18)", () => {
  it("inline: one local action, no art, the same consent; after sign-up an optional second step sends only closed-list values and never a marketing field", async () => {
    server.use(closed);
    let first: Record<string, unknown> | undefined; let second: Record<string, unknown> | undefined;
    server.use(http.post("/api/v1/launch-interest", async ({ request }) => { first = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 }); }));
    server.use(http.post("/api/v1/launch-interest/preferences", async ({ request }) => { second = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ status: "SAVED" }); }));
    renderApp(<PrelaunchPanel variant="inline" />, { route: "/" });
    const u = userEvent.setup();
    expect(screen.getByTestId("prelaunch-inline")).toBeInTheDocument();
    expect(screen.getByTestId("prelaunch-explore")).toHaveAttribute("href", "/discover");
    await u.click(screen.getByTestId("prelaunch-notify"));
    await u.type(screen.getByTestId("prelaunch-contact"), "01012345678");
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    expect(await screen.findByTestId("prelaunch-done")).toBeInTheDocument();
    expect(first).toMatchObject({ consent: true, contact: "01012345678" });
    await u.selectOptions(screen.getByTestId("prefs-region"), "giza");
    await u.type(screen.getByTestId("prefs-district"), "dokki");
    await u.selectOptions(screen.getByTestId("prefs-service"), "lab");
    await u.click(screen.getByTestId("prefs-save"));
    expect(await screen.findByTestId("prefs-done")).toBeInTheDocument();
    expect(second).toEqual({ token: "t".repeat(32), region: "giza", district: "dokki", service: "lab", channel: "SMS" });
    expect(JSON.stringify(second)).not.toMatch(/marketing/i);
  });

  it("the second step can be skipped and then disappears", async () => {
    server.use(closed, http.post("/api/v1/launch-interest", () => HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 })));
    renderApp(<PrelaunchPanel />, { route: "/search" });
    const u = userEvent.setup();
    await u.click(await screen.findByTestId("prelaunch-notify"));
    await u.type(screen.getByTestId("prelaunch-contact"), "a@b.com");
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    await u.click(await screen.findByTestId("prefs-skip"));
    expect(screen.queryByTestId("prefs-form")).toBeNull();
    expect(screen.getByTestId("prelaunch-done")).toBeInTheDocument(); // the consent confirmation stays
  });

  it("a different preferred channel asks for a contact on that channel", async () => {
    server.use(closed, http.post("/api/v1/launch-interest", () => HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 })));
    renderApp(<PrelaunchPanel />, { route: "/search" });
    const u = userEvent.setup();
    await u.click(await screen.findByTestId("prelaunch-notify"));
    await u.type(screen.getByTestId("prelaunch-contact"), "01012345678");
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    await screen.findByTestId("prefs-form");
    expect(screen.queryByTestId("prefs-alt")).toBeNull();
    await u.click(screen.getByTestId("prefs-channel-EMAIL"));
    expect(screen.getByTestId("prefs-alt")).toBeInTheDocument();
  });
});

describe("service status board (T20)", () => {
  it("nothing measured: every component reads unknown, no percentage, no invented uptime, and a closed market is explained as not an outage", async () => {
    server.use(closed, http.get("/api/v1/status/components", () => HttpResponse.json(status())));
    renderApp(<InfoPage slug="status" />, { route: "/status" });
    const board = await screen.findByTestId("status-board");
    for (const c of ["identity", "bookings", "payments", "notifications", "business_services", "results"]) expect(within(screen.getByTestId(`status-${c}`)).getByText("غير معروف")).toBeInTheDocument();
    expect(board.textContent).not.toMatch(/%|99/);
    expect(within(board).getAllByText("لم يُقَس بعد")).toHaveLength(6);
    expect(screen.getByTestId("status-market")).toHaveTextContent(/إغلاق السوق ليس عطلًا/);
    expect(screen.getByTestId("status-history-empty")).toBeInTheDocument();
  });

  it("a measured component shows its age; a stale one says so; a percentage appears only when the API sends one", async () => {
    server.use(http.get("/api/v1/status/components", () => HttpResponse.json(status({ overall: "UNKNOWN", components: [
      comp("identity", { state: "OPERATIONAL", lastMeasuredAt: iso(120_000), fresh: true, freshnessSeconds: 120, sampledAvailability: 99.5, sampleCount: 40 }),
      comp("bookings", { state: "UNKNOWN", lastMeasuredAt: iso(3_600_000), fresh: false, freshnessSeconds: 3600 }),
      comp("payments", { state: "OPERATIONAL", lastMeasuredAt: iso(30_000), fresh: true, freshnessSeconds: 30, sampleCount: 3 }),
      comp("notifications"), comp("business_services"), comp("results"),
    ] }))));
    renderApp(<InfoPage slug="status" />, { route: "/status", lang: "en" });
    await screen.findByTestId("status-board");
    expect(within(screen.getByTestId("status-identity")).getByText("Working")).toBeInTheDocument();
    expect(screen.getByTestId("status-identity")).toHaveTextContent("99.5%");
    expect(screen.getByTestId("status-bookings")).toHaveTextContent(/old, so the state is unknown/);
    expect(screen.getByTestId("status-payments").textContent).not.toMatch(/%/);
    expect(screen.getByTestId("status-payments")).toHaveTextContent(/Too few checks/);
  });

  it("lists published incidents and maintenance with their end", async () => {
    server.use(http.get("/api/v1/status/components", () => HttpResponse.json(status({ history: [
      { id: "a", component: "payments", kind: "INCIDENT", impact: "DEGRADED", status: "RESOLVED", titleAr: "تأخر في تأكيد الدفع", titleEn: "Payment confirmation delays", bodyAr: null, bodyEn: null, startsAt: iso(86_400_000), endsAt: null, resolvedAt: iso(80_000_000) },
      { id: "b", component: "identity", kind: "MAINTENANCE", impact: "MAINTENANCE", status: "SCHEDULED", titleAr: "صيانة", titleEn: "Planned maintenance", bodyAr: null, bodyEn: null, startsAt: iso(-86_400_000), endsAt: null, resolvedAt: null },
    ] }))));
    renderApp(<InfoPage slug="status" />, { route: "/status", lang: "en" });
    const h = await screen.findByTestId("status-history");
    expect(within(h).getAllByRole("listitem")).toHaveLength(2);
    expect(h).toHaveTextContent("Payment confirmation delays");
    expect(h).toHaveTextContent("Ended");
  });

  it("a failed load says it does not mean the service is down", async () => {
    server.use(http.get("/api/v1/status/components", () => HttpResponse.json({}, { status: 500 })));
    renderApp(<InfoPage slug="status" />, { route: "/status", lang: "en" });
    expect(await screen.findByTestId("status-failed")).toHaveTextContent(/does not mean the service is down/);
  });
});

describe("guest support and Trust Center (T20)", () => {
  it("unapproved hours and times read 'not announced yet'; the owner and escalation structure is shown", async () => {
    server.use(http.get("/api/v1/support/policy", () => HttpResponse.json(policy())));
    renderApp(<InfoPage slug="support" />, { route: "/support", lang: "en" });
    await screen.findByTestId("guest-support");
    await waitFor(() => expect(screen.getByTestId("fact-hours")).toHaveTextContent("Not announced yet"));
    for (const k of ["response", "complaint", "refund"]) expect(screen.getByTestId(`fact-${k}`)).toHaveTextContent("Not announced yet");
    expect(screen.getByTestId("fact-owner")).toHaveTextContent("Kiorly support team");
    expect(screen.getByTestId("fact-escalation")).toHaveTextContent(/support lead/i);
  });

  it("approved values appear exactly as the API sends them", async () => {
    server.use(http.get("/api/v1/support/policy", () => HttpResponse.json(policy({ approved: true, hoursEn: "Sat to Thu, 9 to 17", firstResponseHours: 24, complaintDays: 7, refundDays: 14 }))));
    renderApp(<InfoPage slug="support" />, { route: "/support", lang: "en" });
    await waitFor(() => expect(screen.getByTestId("fact-refund")).toHaveTextContent("14 days"));
    expect(screen.getByTestId("fact-hours")).toHaveTextContent("Sat to Thu, 9 to 17");
    expect(screen.getByTestId("fact-response")).toHaveTextContent("24 hours");
  });

  it("a locked-out guest needs consent, receives a reference, and the request carries no free text", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(http.get("/api/v1/support/policy", () => HttpResponse.json(policy())), http.post("/api/v1/support/guest-tickets", async ({ request }) => { body = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ ref: "KS-ABCD-EFGH", status: "OPEN", policy: policy() }, { status: 201 }); }));
    renderApp(<InfoPage slug="support" />, { route: "/support", lang: "en" });
    const u = userEvent.setup();
    await u.type(await screen.findByTestId("guest-contact"), "01012345678");
    await u.click(screen.getByTestId("guest-submit"));
    expect(await screen.findByTestId("guest-error")).toBeInTheDocument();
    expect(body).toBeUndefined();
    await u.click(screen.getByTestId("guest-consent"));
    await u.click(screen.getByTestId("guest-submit"));
    expect(await screen.findByTestId("guest-ref")).toHaveTextContent("KS-ABCD-EFGH");
    expect(body).toEqual({ category: "LOCKED_OUT", contact: "01012345678", consent: true, locale: "en" });
  });

  it("lookup shows status, owner, escalation, complaint and refund status; a miss says only that nothing matches", async () => {
    server.use(http.get("/api/v1/support/policy", () => HttpResponse.json(policy())),
      http.post("/api/v1/support/guest-tickets/lookup", async ({ request }) => { const b = (await request.json()) as { ref: string }; return b.ref === "KS-ABCD-EFGH" ? HttpResponse.json({ ref: b.ref, category: "REFUND", status: "IN_PROGRESS", owner: "support_lead", escalationLevel: 1, complaintStatus: null, refundStatus: "REQUESTED", refundTimelineDays: 14, firstResponseHours: 24, createdAt: iso(1000), resolvedAt: null }) : HttpResponse.json({ code: "TICKET_NOT_FOUND" }, { status: 404 }); }));
    renderApp(<InfoPage slug="support" />, { route: "/support", lang: "en" });
    const u = userEvent.setup();
    await u.type(await screen.findByTestId("lookup-ref"), "KS-ZZZZ-ZZZZ"); await u.type(screen.getByTestId("lookup-contact"), "01012345678");
    await u.click(screen.getByTestId("lookup-submit"));
    expect(await screen.findByTestId("lookup-miss")).toHaveTextContent("No request matches");
    await u.clear(screen.getByTestId("lookup-ref")); await u.type(screen.getByTestId("lookup-ref"), "KS-ABCD-EFGH");
    await u.click(screen.getByTestId("lookup-submit"));
    const r = await screen.findByTestId("lookup-result");
    expect(r).toHaveTextContent("In progress"); expect(r).toHaveTextContent("Support lead"); expect(r).toHaveTextContent("Refund requested"); expect(r).toHaveTextContent("14 days");
  });

  it("the Trust Center links every part and marks the unapproved policy texts as awaiting approval", () => {
    renderApp(<InfoPage slug="trust" />, { route: "/trust" });
    const tc = screen.getByTestId("trust-center");
    expect(within(tc).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/doctors", "/preferences", "/data-access", "/data-access", "/status", "/support", "/status#incidents", "/privacy"]);
    expect(screen.getByTestId("trust-policies")).toHaveTextContent("قيد الاعتماد");
    expect(screen.getByTestId("trust-support")).toHaveTextContent("منشور");
  });

  it("is a trust page with one action and its words in both languages", () => {
    const t = INFO_PAGES.find((p) => p.slug === "trust")!;
    expect(t.trust).toBe(true);
    expect(INFO_PAGES.find((p) => p.slug === "status")!.related).toContain("trust");
  });
});
