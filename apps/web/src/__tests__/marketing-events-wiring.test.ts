import { afterEach, describe, expect, it } from "vitest";
import { setAnalyticsSink, track } from "@/lib/analytics";

type W = Window & { dataLayer?: unknown[]; __kxAnalytics?: boolean };
afterEach(() => { const w = window as W; delete w.dataLayer; delete w.__kxAnalytics; setAnalyticsSink(null); });

describe("product events reach the marketing data layer as anonymous aggregates", () => {
  it("search_started and waitlist_joined carry no specialty, provider, term or contact", () => {
    const w = window as W; w.dataLayer = []; w.__kxAnalytics = true; document.documentElement.lang = "en";
    track("search_started", { specialtyCode: "cardiology" });
    track("waitlist_joined", { providerId: "11111111-2222-3333-4444-555555555555" });
    expect(w.dataLayer).toEqual([{ event: "kx_search_started", locale: "en", platform: "web", channel: "organic" }, { event: "kx_waitlist_optin", locale: "en", platform: "web", channel: "organic" }]);
    expect(JSON.stringify(w.dataLayer)).not.toMatch(/cardiology|1111/);
  });
  it("sends nothing without a loaded, consented tag", () => {
    const w = window as W; w.dataLayer = [];
    track("search_started", {});
    expect(w.dataLayer).toEqual([]);
  });
});

describe("the provider link channel", () => {
  it("is kept for the visit and is one of the closed values", () => {
    const w = window as W; w.dataLayer = []; w.__kxAnalytics = true; document.documentElement.lang = "en";
    sessionStorage.clear();
    window.history.replaceState({}, "", "/en/eg/doctor/dr-x?ch=qr");
    track("search_started", {});
    window.history.replaceState({}, "", "/en/search");
    track("booking_started", {});
    expect((w.dataLayer as { channel: string }[]).map((e) => e.channel)).toEqual(["qr", "qr"]);
    sessionStorage.clear();
  });
});
