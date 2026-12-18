import { CORE_TABS, DEFAULT_PLACE, loadCached, navFromCache, parseNav, parsePlace, reconcile, SAFE_NAV, STALE_LIMIT_MS } from "@/lib/stageNav";

const good = { tabs: ["home", "appointments", "passport", "profile"], discoverMode: "TEASER", discoverReason: "COMING_SOON", homeCard: "COMING_SOON", commerceAllowed: false, configVersion: 3, cacheMaxAgeSec: 300 };
const five = { ...good, tabs: ["home", "appointments", "passport", "discover", "profile"], discoverMode: "OPEN", discoverReason: null, homeCard: null, commerceAllowed: true };

describe("stage navigation parsing", () => {
  it("accepts the pre-launch four tabs and the post-launch five", () => { expect(parseNav(good)?.tabs).toEqual([...CORE_TABS]); expect(parseNav(five)?.tabs).toHaveLength(5); });
  it("rejects corrupt answers whole", () => {
    for (const bad of [null, "x", {}, { ...good, tabs: ["home"] }, { ...good, tabs: [...good.tabs, "extra"] }, { ...good, tabs: ["profile", "home", "appointments", "passport"] }, { ...good, tabs: ["home", "home", "appointments", "passport", "profile"] },
      { ...good, discoverMode: "WIDE_OPEN" }, { ...good, commerceAllowed: true }, { ...five, discoverMode: "TEASER" }, { ...good, homeCard: "BUY_NOW" }, { ...good, discoverReason: "x" }]) expect(parseNav(bad)).toBeNull();
  });
  it("never allows more than five tabs", () => { expect(parseNav({ ...five, tabs: [...five.tabs, "home"] })).toBeNull(); });
});

describe("cache and safe defaults", () => {
  const nav = parseNav(five)!;
  const T = 1_000_000;
  it("fresh as served; stale keeps tabs but stops commerce; very old or missing is the safe default", () => {
    expect(navFromCache({ nav, fetchedAt: T }, T + 1000)).toMatchObject({ commerceAllowed: true, stale: false });
    expect(navFromCache({ nav, fetchedAt: T }, T + 301_000)).toMatchObject({ tabs: nav.tabs, commerceAllowed: false, stale: true });
    expect(navFromCache({ nav, fetchedAt: T }, T + STALE_LIMIT_MS + 1)).toBe(SAFE_NAV);
    expect(navFromCache({ nav, fetchedAt: T }, T - 5)).toBe(SAFE_NAV);
    expect(navFromCache(null, T)).toBe(SAFE_NAV);
  });
  it("the safe default has core tabs, no card and no commerce", () => { expect(SAFE_NAV).toMatchObject({ tabs: [...CORE_TABS], homeCard: null, commerceAllowed: false, safeDefault: true }); });
  it("a corrupt stored value is ignored", async () => {
    expect(await loadCached(async () => "{not json", "k")).toBeNull();
    expect(await loadCached(async () => JSON.stringify({ nav: { tabs: [] }, fetchedAt: 1 }), "k")).toBeNull();
    expect(await loadCached(async () => JSON.stringify({ nav: five, fetchedAt: 5 }), "k")).toMatchObject({ fetchedAt: 5 });
  });
  it("place parsing falls back to the default", () => { expect(parsePlace("garbage")).toEqual(DEFAULT_PLACE); expect(parsePlace(JSON.stringify({ market: "EG", city: "cairo" }))).toEqual({ market: "EG", city: "cairo" }); expect(parsePlace(JSON.stringify({ market: "egypt" }))).toEqual(DEFAULT_PLACE); });
});

describe("selection continuity", () => {
  it("keeps a tab that exists, sends a vanished Discover to Home, never resets work in flight", () => {
    expect(reconcile({ tab: "appointments", inFlight: false }, CORE_TABS)).toEqual({ tab: "appointments", notice: false, deferred: false });
    expect(reconcile({ tab: "discover", inFlight: false }, CORE_TABS)).toEqual({ tab: "home", notice: true, deferred: false });
    expect(reconcile({ tab: "discover", inFlight: true }, CORE_TABS)).toEqual({ tab: "discover", notice: true, deferred: true });
  });
});
