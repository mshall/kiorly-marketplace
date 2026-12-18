import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { EarlyAccess } from "@/info/EarlyAccess";
import { eaCopy, HEADLINE, pfLang, pfPage } from "@/info/patient-first";
import { PF_PAGES } from "@/info/patient-first-copy";
import en from "@/info/content.en.json";
import ar from "@/info/content.ar.json";

vi.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ status: "signedOut" }) }));

const OPTIONS = { noticeVersion: "waitlist-notice/2026-12-1", purpose: "MARKET_LAUNCH_NOTICE", interests: ["DENTAL", "LAB_TESTS"], channels: ["EMAIL", "SMS"], languages: ["ar", "en", "fr", "es"], cities: [{ key: "cairo", nameEn: "Cairo", nameAr: "القاهرة", areas: [{ key: "maadi", nameEn: "Maadi", nameAr: "المعادي" }] }] };
const MINE = (over: Record<string, unknown> = {}) => ({ id: "e1", enrolment: { status: "ACTIVE", consentAt: "2026-12-20T10:00:00.000Z" }, market: "EG", city: "cairo", area: null, interests: ["DENTAL"], channel: "EMAIL", language: "en", contact: "s***@example.com", preferences: { betaInterest: false, areaNotify: false, marketingOptIn: false }, areaStatus: { state: "COMING_SOON", interestedCount: null, interestedSuppressed: true, verifiedProviders: 0, providersWithRealSlots: 0 }, ...over });

let calls: { url: string; method: string; body: unknown; token: string | null }[] = [];
const respond = (routes: Record<string, (b: unknown) => { status: number; json: unknown }>) => vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET"; const body = init?.body ? JSON.parse(String(init.body)) : undefined; const h = (init?.headers ?? {}) as Record<string, string>;
  calls.push({ url, method, body, token: h["x-waitlist-token"] ?? null });
  const key = `${method} ${url.replace("/api/v1/public", "")}`; const r = routes[key] ?? routes[Object.keys(routes).find((k) => key.startsWith(k.replace("*", "")) && k.endsWith("*")) ?? ""];
  if (!r) return new Response(JSON.stringify({}), { status: 404 });
  const o = r(body); return new Response(JSON.stringify(o.json), { status: o.status });
}));
const view = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><EarlyAccess /></MemoryRouter></QueryClientProvider>);

beforeEach(() => { calls = []; localStorage.clear(); });
afterEach(() => vi.unstubAllGlobals());

describe("early access page (T09)", () => {
  it("joins with ONLY the allowed fields and never switches a choice on", async () => {
    respond({ "GET /passport/waitlist/options?market=EG": () => ({ status: 200, json: OPTIONS }), "POST /passport/waitlist": () => ({ status: 201, json: { accepted: true, entryId: "e1", manageToken: "t".repeat(43) } }), "GET /early-access/entries/e1": () => ({ status: 200, json: MINE() }) });
    view();
    await screen.findByTestId("ea-form");
    fireEvent.click(screen.getByTestId("ea-int-DENTAL"));
    fireEvent.change(screen.getByTestId("ea-contact"), { target: { value: "sara@example.com" } });
    expect(screen.getByTestId("ea-submit")).toBeDisabled(); // no consent yet
    fireEvent.click(screen.getByTestId("ea-consent"));
    fireEvent.click(screen.getByTestId("ea-submit"));
    await screen.findByTestId("ea-manage");
    const post = calls.find((c) => c.method === "POST")!;
    expect(Object.keys(post.body as object).sort()).toEqual(["area", "channel", "city", "consent", "contact", "interests", "language", "market", "noticeVersion", "purpose"]);
    for (const k of ["betaInterest", "areaNotify", "marketingOptIn"]) expect(post.body).not.toHaveProperty(k);
    for (const k of ["betaInterest", "areaNotify", "marketingOptIn"]) expect(screen.getByTestId(`ea-pref-${k}`)).not.toBeChecked();
    expect(calls.find((c) => c.url.includes("/early-access/entries/e1"))!.token).toBe("t".repeat(43)); // the token goes in a header, never a URL
    expect(calls.every((c) => !c.url.includes("ttttt"))).toBe(true);
  });

  it("shows enrolment, honest area status with a small cohort suppressed, and no date or position", async () => {
    localStorage.setItem("kx.earlyAccess.v1", JSON.stringify({ id: "e1", token: "t".repeat(43) }));
    respond({ "GET /passport/waitlist/options?market=EG": () => ({ status: 200, json: OPTIONS }), "GET /early-access/entries/e1": () => ({ status: 200, json: MINE() }) });
    view();
    await screen.findByTestId("ea-manage");
    expect(screen.getByTestId("ea-status")).toHaveTextContent("ACTIVE");
    expect(screen.getByTestId("ea-area-status")).toHaveAttribute("data-state", "COMING_SOON");
    expect(screen.getByTestId("ea-demand")).toHaveTextContent(/Fewer than 5|أقل من/);
    expect(screen.getByTestId("ea-area-status").textContent).not.toMatch(/\b(20\d\d|position|#\d)/i);
  });

  it("changes one choice on its own and withdraws at once", async () => {
    localStorage.setItem("kx.earlyAccess.v1", JSON.stringify({ id: "e1", token: "t".repeat(43) }));
    respond({ "GET /passport/waitlist/options?market=EG": () => ({ status: 200, json: OPTIONS }), "GET /early-access/entries/e1": () => ({ status: 200, json: MINE() }), "PATCH /early-access/entries/e1/preferences": () => ({ status: 200, json: {} }), "POST /passport/waitlist/e1/unsubscribe": () => ({ status: 200, json: { status: "UNSUBSCRIBED" } }) });
    view();
    await screen.findByTestId("ea-manage");
    fireEvent.click(screen.getByTestId("ea-pref-areaNotify"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ areaNotify: true }); // one key; beta and marketing untouched
    fireEvent.click(screen.getByTestId("ea-withdraw"));
    await screen.findByTestId("ea-note");
    expect(localStorage.getItem("kx.earlyAccess.v1")).toBeNull();
    expect(screen.getByTestId("ea-form")).toBeInTheDocument();
  });

  it("a repeat signup gets a neutral answer (no token, no enumeration)", async () => {
    respond({ "GET /passport/waitlist/options?market=EG": () => ({ status: 200, json: OPTIONS }), "POST /passport/waitlist": () => ({ status: 201, json: { accepted: true } }) });
    view();
    await screen.findByTestId("ea-form");
    fireEvent.click(screen.getByTestId("ea-int-DENTAL")); fireEvent.change(screen.getByTestId("ea-contact"), { target: { value: "sara@example.com" } }); fireEvent.click(screen.getByTestId("ea-consent")); fireEvent.click(screen.getByTestId("ea-submit"));
    await screen.findByTestId("ea-note");
    expect(screen.getByTestId("ea-form")).toBeInTheDocument(); expect(localStorage.getItem("kx.earlyAccess.v1")).toBeNull();
  });

  it("says plainly when early access is not open in this environment", async () => {
    respond({ "GET /passport/waitlist/options?market=EG": () => ({ status: 403, json: { code: "FEATURE_DISABLED" } }) });
    view();
    expect(await screen.findByTestId("ea-off")).toBeInTheDocument();
  });
});

describe("prelaunch patient pages, four languages (s11)", () => {
  it("uses the approved Arabic headline and a faithful headline in every language", () => {
    expect(HEADLINE.ar).toBe("كيورلي — صحتك كلها في مكان واحد");
    expect(Object.keys(HEADLINE).sort()).toEqual(["ar", "en", "es", "fr"]); expect(pfLang("fr-FR")).toBe("fr"); expect(pfLang("de")).toBe("en");
  });
  const SLUGS = ["health-vault", "how-it-works", "early-access", "for-business"];
  it.each(["ar", "en", "fr", "es"] as const)("%s has all four pages with three points and a note", (l) => {
    for (const s of SLUGS) { const p = pfPage(l, s)!; expect(p.title).toBeTruthy(); expect(p.lead.length).toBeGreaterThan(20); expect(p.points).toHaveLength(3); expect(p.note).toBeTruthy(); }
  });
  it("makes no fake review, partner, counter, rating or launch date, in any language", () => {
    const all = [...Object.values(PF_PAGES.fr), ...Object.values(PF_PAGES.es), ...SLUGS.map((s) => (en.pages as Record<string, unknown>)[s]), ...SLUGS.map((s) => (ar.pages as Record<string, unknown>)[s])].map((p) => JSON.stringify(p)).join(" ");
    expect(all).not.toMatch(/\d{2,}|★|\bstars?\b|étoiles|estrellas|نجوم|testimonial|users? trust|merci à|\bmillions?\b|مليون/i);
  });
  it("the form copy exists in all four languages and names the three choices separately", () => {
    for (const l of ["ar", "en", "fr", "es"] as const) { const c = eaCopy(l); for (const k of ["beta", "notify", "marketing", "consent", "withdraw", "erase", "noDate", "fewer", "inviteNoAccess"] as const) expect(c[k].length, `${l}.${k}`).toBeGreaterThan(5); expect(new Set([c.beta, c.notify, c.marketing]).size).toBe(3); expect(Object.keys(c.inviteKinds)).toEqual(["FAMILY", "FRIEND", "DOCTOR", "PROVIDER_REQUEST"]); }
  });
});
