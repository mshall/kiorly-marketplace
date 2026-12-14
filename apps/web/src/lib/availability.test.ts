import { describe, expect, it } from "vitest";
import { resolveLandingNotice, resolveSearchView, type SearchViewInput } from "./availability";

const base: SearchViewInput = { marketLive: true, needsDistrict: false, loading: false, online: true, failed: false, hasData: true, total: 3, itemHasSlot: [true, true, false], homeSearchWithDistrict: false, specialtyUnavailable: false };

describe("one search view decision", () => {
  it("T01: a closed market is one panel: no count, no filters, no cards, no booking promise", () => {
    for (const closed of [{ marketLive: false }, { noMarketLive: true }, { marketLive: false, hasData: true, total: 0, itemHasSlot: [] }]) {
      expect(resolveSearchView({ ...base, ...closed })).toEqual({ kind: "closed_market", showCount: false, showFilters: false, showCards: false, bookingPromise: false });
    }
  });
  it("T01: once the market is open the same page shows count, filters, cards and the booking promise", () => {
    expect(resolveSearchView(base)).toMatchObject({ kind: "results", showCount: true, showFilters: true, showCards: true, bookingPromise: true });
  });
  it("an unknown market is never treated as closed or open: it resolves first and paints no filters, count or promise (R11)", () => {
    expect(resolveSearchView({ ...base, marketLive: undefined, hasData: false, loading: true })).toEqual({ kind: "resolving", showCount: false, showFilters: false, showCards: false, bookingPromise: false });
    expect(resolveSearchView({ ...base, marketLive: undefined, marketPending: true, hasData: false, loading: true })).toMatchObject({ kind: "resolving", showFilters: false });
    expect(resolveSearchView({ ...base, marketPending: true })).toMatchObject({ kind: "resolving", showFilters: false });
  });
  it("R11: a known-closed market is still one panel even while the market list is refetching", () => {
    expect(resolveSearchView({ ...base, marketLive: false, marketPending: true }).kind).toBe("closed_market");
  });
  it("separates every empty state", () => {
    const empty = { ...base, total: 0, itemHasSlot: [] };
    expect(resolveSearchView({ ...empty, homeSearchWithDistrict: true }).kind).toBe("unsupported_area");
    expect(resolveSearchView({ ...empty, specialtyUnavailable: true }).kind).toBe("unavailable_specialty");
    expect(resolveSearchView(empty).kind).toBe("no_match");
    expect(resolveSearchView({ ...base, itemHasSlot: [false, false] }).kind).toBe("full_schedule");
    expect(resolveSearchView({ ...base, needsDistrict: true }).kind).toBe("pick_district");
    expect(resolveSearchView({ ...base, service: "lab" }).kind).toBe("service_redirect");
    expect(resolveSearchView({ ...base, hasData: false, online: false }).kind).toBe("offline");
    expect(resolveSearchView({ ...base, hasData: false, failed: true }).kind).toBe("error");
    expect(resolveSearchView({ ...base, hasData: false, loading: true }).kind).toBe("loading"); // the market is known open: filters may paint while results load
  });
  it("a zero count is only ever printed for an open market's genuine empty states", () => {
    for (const k of [{ homeSearchWithDistrict: true }, { specialtyUnavailable: true }, {}]) expect(resolveSearchView({ ...base, total: 0, itemHasSlot: [], ...k }).showCount).toBe(true);
    expect(resolveSearchView({ ...base, marketLive: false, total: 0, itemHasSlot: [] }).showCount).toBe(false);
  });
});

describe("one landing notice from the same availability decision", () => {
  it("T01: closed market → launch notification, owns the notice (no second strip/chip)", () => {
    expect(resolveLandingNotice({ known: true, marketLive: false, availability: { state: "PRELAUNCH", bookingOpen: false, cta: "NOTIFY", publicNotice: "prelaunch" } }))
      .toEqual({ kind: "closed", cta: "notify", ownsNotice: true });
    expect(resolveLandingNotice({ known: true, marketLive: false })).toEqual({ kind: "closed", cta: "notify", ownsNotice: true });
  });
  it("limited pilot → coverage discovery", () => {
    expect(resolveLandingNotice({ known: true, marketLive: true, availability: { state: "UNSUPPORTED_AREA", bookingOpen: false, cta: "COVERAGE_REQUEST" } }))
      .toEqual({ kind: "limited_pilot", cta: "coverage", ownsNotice: true });
  });
  it("live → booking", () => {
    expect(resolveLandingNotice({ known: true, marketLive: true, availability: { state: "LIVE", bookingOpen: true, cta: "NONE" } }))
      .toEqual({ kind: "live", cta: "booking", ownsNotice: true });
    expect(resolveLandingNotice({ known: true, marketLive: true })).toEqual({ kind: "live", cta: "booking", ownsNotice: true });
  });
  it("unknown markets stay pending with no CTA promise", () => {
    expect(resolveLandingNotice({ known: false })).toEqual({ kind: "pending", cta: "none", ownsNotice: true });
  });
});
