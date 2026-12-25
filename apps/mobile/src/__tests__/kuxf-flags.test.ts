import AsyncStorage from "@react-native-async-storage/async-storage";
import { HOME, resolveLink } from "@/lib/deepLink";
import { KUXF_DEEP_LINKS, KUXF_NFC, KUXF_WALLET, isDeepLinksOn, isKuxfPatientFlagOn, loadKuxfFlags, rememberKuxfFlags, resetKuxfFlagsForTests } from "@/lib/kuxfFlags";

/** W391: kill switch `kuxf.deep_links` (contracts 2.15.0 flag catalogue) in the patient app. Default ON; only an explicit `enabled: false` turns it off. */
const o = { hosts: ["kiorly.com"], liveMarkets: ["EG"], defaultMarket: "EG" };
const r = (u: string) => resolveLink(u, o);
beforeEach(async () => { resetKuxfFlagsForTests(); await AsyncStorage.clear(); });
afterAll(() => resetKuxfFlagsForTests());

describe("kuxf.deep_links (patient app)", () => {
  it("is ON with no answer, with an absent key and with enabled true", () => {
    expect(isDeepLinksOn()).toBe(true);
    rememberKuxfFlags(undefined); expect(isDeepLinksOn()).toBe(true);
    rememberKuxfFlags({ flags: { "kiorly.reviews": { enabled: false } } }); expect(isDeepLinksOn()).toBe(true);
    rememberKuxfFlags({ flags: { [KUXF_DEEP_LINKS]: { enabled: true } } }); expect(isDeepLinksOn()).toBe(true);
    expect(r("https://kiorly.com/ar/eg/doctor/dr-amira-samy")).toMatchObject({ kind: "doctor", route: "/doctor/dr-amira-samy" });
  });
  it("is in the pinned contracts flag catalogue as an ordinary Module kill switch (no launch lock, no gate)", () => {
    const cat = require("@kiorly/contracts/flags/catalogue.json") as { flags: Array<{ key: string; class: string; launchLocked: boolean; gate: unknown }> };
    expect(cat.flags.find((f) => f.key === KUXF_DEEP_LINKS)).toMatchObject({ class: "Module", launchLocked: false, gate: null });
  });
  it("OFF: every link opens Home, the sign-in redirect (auth) keeps its own handling, and back ON restores links", () => {
    rememberKuxfFlags({ flags: { [KUXF_DEEP_LINKS]: { enabled: false } } });
    expect(isDeepLinksOn()).toBe(false);
    for (const u of ["https://kiorly.com/ar/eg/doctor/dr-amira-samy", "https://kiorly.com/appointment/apt_123", "kiorly-patient://claim", "https://kiorly.com/r/AB12CD34"]) expect(r(u)).toEqual(HOME);
    expect(r("kiorly-patient://auth/callback?code=abc123&state=xyz")).toMatchObject({ kind: "auth", route: "/auth/callback?code=abc123&state=xyz" });
    expect(r("kiorly-patient://auth/logout").route).toBe("/auth/logout");
    rememberKuxfFlags({ flags: { [KUXF_DEEP_LINKS]: { enabled: true } } });
    expect(r("kiorly-patient://claim")).toMatchObject({ kind: "claim" });
  });
  it("the last known OFF state survives an app restart (cold link), and a clean device reads ON", async () => {
    rememberKuxfFlags({ flags: { [KUXF_DEEP_LINKS]: { enabled: false } } });
    await new Promise((res) => setTimeout(res, 0));
    resetKuxfFlagsForTests(); expect(isDeepLinksOn()).toBe(true);
    await loadKuxfFlags(); expect(isDeepLinksOn()).toBe(false);
    await AsyncStorage.clear(); await loadKuxfFlags(); expect(isDeepLinksOn()).toBe(true);
  });
});

describe("kuxf.wallet and kuxf.nfc flags (WN-10, default ON, enabled:false OFF, persisted)", () => {
  it("ON with absent/true; OFF only for explicit enabled false; independent per key", () => {
    expect(isKuxfPatientFlagOn(KUXF_WALLET)).toBe(true);
    expect(isKuxfPatientFlagOn(KUXF_NFC)).toBe(true);
    rememberKuxfFlags({ flags: { [KUXF_WALLET]: { enabled: false }, [KUXF_NFC]: { enabled: true } } });
    expect(isKuxfPatientFlagOn(KUXF_WALLET)).toBe(false);
    expect(isKuxfPatientFlagOn(KUXF_NFC)).toBe(true);
    expect(isDeepLinksOn()).toBe(true);
    rememberKuxfFlags({ flags: { [KUXF_NFC]: { enabled: false } } });
    expect(isKuxfPatientFlagOn(KUXF_WALLET)).toBe(true);
    expect(isKuxfPatientFlagOn(KUXF_NFC)).toBe(false);
    rememberKuxfFlags(undefined);
    expect(isKuxfPatientFlagOn(KUXF_WALLET)).toBe(true);
    expect(isKuxfPatientFlagOn(KUXF_NFC)).toBe(true);
  });
  it("last known OFF for wallet and nfc survives cold load from prefs", async () => {
    rememberKuxfFlags({ flags: { [KUXF_WALLET]: { enabled: false }, [KUXF_NFC]: { enabled: false } } });
    await new Promise((res) => setTimeout(res, 0));
    resetKuxfFlagsForTests();
    expect(isKuxfPatientFlagOn(KUXF_WALLET)).toBe(true);
    await loadKuxfFlags();
    expect(isKuxfPatientFlagOn(KUXF_WALLET)).toBe(false);
    expect(isKuxfPatientFlagOn(KUXF_NFC)).toBe(false);
  });
});
