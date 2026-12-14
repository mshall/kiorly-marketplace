import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveLandingNotice, resolveSearchView } from "@/lib/availability";
import srAr from "@/i18n/searchDepth.ar.json";
import srEn from "@/i18n/searchDepth.en.json";

const PRELAUNCH_AR =
  "الحجز في مصر سيتاح قريبًا. يمكنك استكشاف الخدمات أو طلب إشعار عند توفر الخدمة في منطقتك.";
const PRELAUNCH_EN =
  "Booking in Egypt will be available soon. You can explore services or request a notice when the service is available in your area.";

describe("V5 pre-launch demand copy", () => {
  it("Arabic body and CTAs match the approved pre-launch wording", () => {
    expect(srAr.prelaunch.body).toBe(PRELAUNCH_AR);
    expect(srAr.prelaunch.notify).toBe("أبلغني عند التوفر");
    expect(srAr.prelaunch.explore).toBe("استكشف الخدمات");
    expect(srAr.coverage.body).toBe(PRELAUNCH_AR);
    expect(srAr.coverage.notify).toBe("أبلغني عند توفر التغطية");
    expect(srAr.coverage.explore).toBe("استكشف الخدمات");
  });

  it("English body and CTAs are the equivalent of the Arabic notice", () => {
    expect(srEn.prelaunch.body).toBe(PRELAUNCH_EN);
    expect(srEn.prelaunch.notify).toBe("Notify me when available");
    expect(srEn.prelaunch.explore).toBe("Explore services");
    expect(srEn.coverage.body).toBe(PRELAUNCH_EN);
    expect(srEn.coverage.notify).toBe("Notify me when coverage is available");
    expect(srEn.coverage.explore).toBe("Explore services");
  });

  it("patient-facing prelaunch JSON never exposes draft editorial phrases", () => {
    const banned = /صياغة مقترحة|Proposed wording/i;
    expect(srAr.prelaunch.marketing).not.toMatch(banned);
    expect(srEn.prelaunch.marketing).not.toMatch(banned);
  });

  it("searchDepth JSON files declare each notice key once (no duplicate coverage objects)", () => {
    const dir = path.resolve(__dirname, "../i18n");
    for (const file of ["searchDepth.ar.json", "searchDepth.en.json"]) {
      const raw = readFileSync(path.join(dir, file), "utf8");
      expect(raw.match(/"coverage"\s*:/g)?.length ?? 0).toBe(1);
      expect(raw.match(/"prelaunch"\s*:/g)?.length ?? 0).toBe(1);
    }
  });
});

describe("one notice per screen (#191 pattern)", () => {
  it("closed search never prints a count or a second booking promise", () => {
    const view = resolveSearchView({
      marketLive: false,
      needsDistrict: false,
      loading: false,
      online: true,
      failed: false,
      hasData: true,
      total: 0,
      itemHasSlot: [],
      homeSearchWithDistrict: false,
      specialtyUnavailable: false,
    });
    expect(view).toEqual({ kind: "closed_market", showCount: false, showFilters: false, showCards: false, bookingPromise: false });
  });

  it("home owns exactly one notice: closed notify, limited coverage, or live booking", () => {
    const closed = resolveLandingNotice({ known: true, marketLive: false, availability: { state: "PRELAUNCH", bookingOpen: false, cta: "NOTIFY" } });
    const limited = resolveLandingNotice({ known: true, marketLive: true, availability: { state: "UNSUPPORTED_AREA", cta: "COVERAGE_REQUEST" } });
    const live = resolveLandingNotice({ known: true, marketLive: true, availability: { state: "LIVE", bookingOpen: true } });
    expect(closed).toEqual({ kind: "closed", cta: "notify", ownsNotice: true });
    expect(limited).toEqual({ kind: "limited_pilot", cta: "coverage", ownsNotice: true });
    expect(live).toEqual({ kind: "live", cta: "booking", ownsNotice: true });
    expect(new Set([closed.kind, limited.kind, live.kind]).size).toBe(3);
  });
});
