import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/test/mocks/server";
import { renderApp } from "@/test/utils";
import ResultsPage from "@/pages/ResultsPage";
import { MarketNotLiveBanner } from "@/components/MarketSelector";

const closedMarkets = http.get("/api/v1/markets", () => HttpResponse.json([{ code: "EG", live: false, flag: "market.eg.live", state: "GATE" }]));
const closedSearch = http.get("/api/v1/search/providers", () => HttpResponse.json({ items: [], total: 0, page: 1, pageSize: 10, sort: "earliest", specialties: [], marketsLive: [], availability: { state: "PRELAUNCH", bookingOpen: false, showProviderCount: false, publicNotice: "prelaunch", cta: "NOTIFY" } }));

/** T01 on the real page: Egypt closed, then open. */
describe("search page, closed then open market (T01)", () => {
  it("closed: one panel, one local action; no zero count, no booking promise, no internal approval wording, no second banner", async () => {
    server.use(closedMarkets, closedSearch);
    renderApp(<><MarketNotLiveBanner /><ResultsPage /></>, { route: "/search?q=%D8%AF%D9%83%D8%AA%D9%88%D8%B1" });
    expect(await screen.findByTestId("prelaunch-panel")).toBeInTheDocument();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/لا يوجد أطباء|موثّقون بمواعيد حقيقية قابلة للحجز|لم تُعتمد|الاعتماد/);
    expect(screen.queryByTestId("result-count")).toBeNull();
    expect(screen.queryByTestId("results-list")).toBeNull();
    expect(screen.queryByTestId("no-market-live")).toBeNull(); // the in-page duplicate banner is gone: the strip above is the only notice
    expect(screen.getAllByRole("status").filter((n) => /الحجز متوقف حتى الإطلاق/.test(n.textContent ?? "")).length).toBe(1);
    expect(document.body.textContent).not.toMatch(/الحجز في مصر سيتاح قريبًا/); // panel body hidden while the strip carries availability
    expect(screen.getByTestId("prelaunch-notify")).toBeInTheDocument();
    expect(screen.getByTestId("prelaunch-explore")).toHaveAttribute("href", "/discover");
  });

  it("closed: specialty and area stay visible and echo in the success message", async () => {
    server.use(closedMarkets, closedSearch, http.post("/api/v1/launch-interest", () => HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 })));
    renderApp(<ResultsPage />, { route: "/search?specialty=paediatrics&area=Maadi", lang: "ar" });
    const u = userEvent.setup();
    expect(await screen.findByTestId("intent-chip-specialty")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("intent-chip-specialty")).toHaveTextContent("أطفال"));
    expect(screen.getByTestId("intent-chip-area")).toHaveTextContent("المعادي");
    await u.click(screen.getByTestId("prelaunch-notify"));
    await u.type(screen.getByTestId("prelaunch-contact"), "01012345678");
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    const done = await screen.findByTestId("prelaunch-done");
    expect(done.textContent).toMatch(/أطفال/);
    expect(done.textContent).toMatch(/المعادي/);
  });

  it("R11: while availability is unknown only a neutral skeleton paints (no search box, filters or specialty chips), then the one closed panel", async () => {
    server.use(http.get("/api/v1/markets", async () => { await delay(150); return HttpResponse.json([{ code: "EG", live: false, flag: "market.eg.live", state: "GATE" }]); }), closedSearch);
    renderApp(<ResultsPage />, { route: "/search?specialty=pediatrics&area=Maadi", lang: "ar" });
    expect(await screen.findByTestId("search-resolving")).toBeInTheDocument();
    expect(screen.queryByTestId("search-filters")).toBeNull();
    expect(screen.queryByTestId("intent-chips")).toBeNull();
    expect(screen.queryByTestId("results-toolbar")).toBeNull();
    expect(await screen.findByTestId("prelaunch-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("search-filters")).toBeNull();
    expect(screen.queryByTestId("search-resolving")).toBeNull();
  });

  it("R12: Pediatrics + Maadi show as translated chips and a 'your search' line before the specialty list answers; the notice is general, marketing is separate and off", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(closedMarkets, closedSearch, http.get("/api/v1/specialties", async () => { await delay(300); return HttpResponse.json([]); }),
      http.post("/api/v1/launch-interest", async ({ request }) => { body = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 }); }));
    renderApp(<ResultsPage />, { route: "/search?specialty=pediatrics&area=Maadi", lang: "ar" });
    const u = userEvent.setup();
    expect(await screen.findByTestId("prelaunch-panel")).toBeInTheDocument();
    expect(screen.getByTestId("intent-chip-specialty")).toHaveTextContent("الأطفال");
    expect(document.body.textContent).not.toMatch(/pediatrics/i); // never the raw code
    expect(screen.getByTestId("prelaunch-intent")).toHaveTextContent(/الأطفال · المعادي/);
    expect(screen.getByTestId("prelaunch-intent")).toHaveTextContent(/لا نرسل حاليًا تنبيهات مستقلة/);
    await u.click(screen.getByTestId("prelaunch-notify"));
    expect(screen.getByTestId("prelaunch-marketing")).not.toBeChecked();
    await u.type(screen.getByTestId("prelaunch-contact"), "01012345678");
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    const done = await screen.findByTestId("prelaunch-done");
    expect(done.textContent).toMatch(/إشعار إطلاق عام/);
    expect(done.textContent).toMatch(/الأطفال/);
    expect(done.textContent).toMatch(/المعادي/);
    expect(body).toMatchObject({ marketingConsent: false, kind: "LAUNCH" });
  });

  it("closed: the launch notification needs explicit consent and a valid contact, then confirms once", async () => {
    server.use(closedMarkets, closedSearch);
    let body: Record<string, unknown> | undefined;
    server.use(http.post("/api/v1/launch-interest", async ({ request }) => { body = (await request.json()) as Record<string, unknown>; return HttpResponse.json({ status: "REGISTERED", withdrawToken: "t".repeat(32) }, { status: 201 }); }));
    renderApp(<ResultsPage />, { route: "/search" });
    const u = userEvent.setup();
    await u.click(await screen.findByTestId("prelaunch-notify"));
    await u.type(screen.getByTestId("prelaunch-contact"), "01012345678");
    await u.click(screen.getByTestId("prelaunch-submit"));
    expect(await screen.findByTestId("prelaunch-error")).toBeInTheDocument(); // no consent yet
    expect(body).toBeUndefined();
    await u.click(screen.getByTestId("prelaunch-consent"));
    await u.click(screen.getByTestId("prelaunch-submit"));
    expect(await screen.findByTestId("prelaunch-done")).toBeInTheDocument();
    expect(body).toMatchObject({ market: "EG", consent: true, contact: "01012345678", kind: "LAUNCH" });
    expect(Object.keys(body!).sort()).toEqual(["consent", "contact", "kind", "locale", "market", "marketingConsent", "service"]); // only what is necessary; marketing is a separate tick, false unless chosen
  });

  it("open: the count, cards and booking promise appear; no prelaunch panel", async () => {
    renderApp(<ResultsPage />, { route: "/search" });
    expect(await screen.findByTestId("results-list")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("result-count")).toHaveTextContent(/\S/));
    expect(screen.queryByTestId("prelaunch-panel")).toBeNull();
    expect(document.body.textContent).toMatch(/موثّقون بمواعيد حقيقية قابلة للحجز/);
  });

  it("open: a genuine no-match keeps the query and offers 'clear filters'", async () => {
    server.use(http.get("/api/v1/search/providers", () => HttpResponse.json({ items: [], total: 0, page: 1, pageSize: 10, sort: "earliest", specialties: [] })));
    renderApp(<ResultsPage />, { route: "/search?q=zzz&maxFee=100" });
    expect(await screen.findByTestId("empty-clear-filters")).toBeInTheDocument();
    expect(screen.queryByTestId("prelaunch-panel")).toBeNull();
  });

  it("a typed Egyptian request becomes visible, removable chips from the URL", async () => {
    renderApp(<ResultsPage />, { route: "/search?gender=F&specialty=dermatology&area=Maadi&maxFee=500&ins=1" });
    expect(await screen.findByTestId("intent-chips")).toBeInTheDocument();
    for (const k of ["gender", "specialty", "area", "maxFee", "insurance"]) expect(screen.getByTestId(`intent-chip-${k}`)).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/تؤكَّد التغطية عند الحجز/);
  });

  it("a laboratory request is redirected to the lab page, with no doctor count", async () => {
    renderApp(<ResultsPage />, { route: "/search?svc=lab&serviceLocation=HOME" });
    expect(await screen.findByTestId("service-redirect-cta")).toHaveAttribute("href", "/lab");
    expect(screen.queryByTestId("result-count")?.textContent?.trim() ?? "").toBe("");
  });
});
