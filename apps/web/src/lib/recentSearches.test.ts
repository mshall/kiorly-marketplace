import { beforeEach, describe, expect, it } from "vitest";
import { clearRecent, getRecentListSnapshot, recentEnabled, recentList, rememberSearch, setRecentEnabled, subscribeRecent } from "./recentSearches";

describe("recent searches are opt-in and local", () => {
  beforeEach(() => window.localStorage.clear());
  it("nothing is remembered until the person turns it on", () => {
    rememberSearch("دكتور جلدية");
    expect(recentEnabled()).toBe(false); expect(recentList()).toEqual([]); expect(window.localStorage.getItem("kx.recent")).toBeNull();
  });
  it("on: remembers up to five, newest first, without duplicates; never an emergency phrase", () => {
    setRecentEnabled(true);
    for (const w of ["a1", "b2", "c3", "d4", "e5", "f6", "c3"]) rememberSearch(w);
    expect(recentList()).toEqual(["c3", "f6", "e5", "d4", "b2"]);
    rememberSearch("ألم في الصدر"); expect(recentList()).not.toContain("ألم في الصدر");
  });
  it("turning it off deletes the list; clear deletes it too", () => {
    setRecentEnabled(true); rememberSearch("name one"); clearRecent(); expect(recentList()).toEqual([]);
    rememberSearch("name two"); setRecentEnabled(false); expect(window.localStorage.getItem("kx.recent")).toBeNull(); expect(recentList()).toEqual([]);
  });
  it("subscribe fires when opt-in or list changes", () => {
    let n = 0;
    const unsub = subscribeRecent(() => { n += 1; });
    setRecentEnabled(true);
    rememberSearch("sync check");
    clearRecent();
    setRecentEnabled(false);
    unsub();
    expect(n).toBeGreaterThanOrEqual(4);
  });
  it("getRecentListSnapshot returns a stable reference until the store changes (React 19 useSyncExternalStore)", () => {
    const a = getRecentListSnapshot();
    const b = getRecentListSnapshot();
    expect(a).toBe(b);
    expect(a).toEqual([]);
    setRecentEnabled(true);
    rememberSearch("stable one");
    const c = getRecentListSnapshot();
    const d = getRecentListSnapshot();
    expect(c).toBe(d);
    expect(c).toEqual(["stable one"]);
    expect(c).not.toBe(a);
  });
});
