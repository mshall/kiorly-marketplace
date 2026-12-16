import { DEFAULT_SUPPORT, localeSupportFromFlags } from "@kiorly/contracts/i18n";
import { AUTONYM, LANGS, intlTag, isRtlLang, legacyLang, restoreLang, setLanguageFlags, systemChoice, toLang, validChoice, type Lang } from "@/i18n/languages";
import { LANG_KEY, MARKER_KEY, MARKER_MAX_AGE_MS, createSwitcher, directionChanges, isSafeRestoreRoute, markerState, parseMarker, planSwitch, type IO } from "@/i18n/switch";

const ON = localeSupportFromFlags((k) => k === "platform.i18n_fr" || k === "platform.i18n_es");
const FR_ONLY = localeSupportFromFlags((k) => k === "platform.i18n_fr");

describe("languages: four autonyms, no flags", () => {
  it("fixed order and exact autonyms", () => {
    expect(LANGS).toEqual(["ar", "en", "fr", "es"]);
    expect(AUTONYM).toEqual({ ar: "العربية", en: "English", fr: "Français", es: "Español" });
  });
  it("only Arabic is right-to-left", () => {
    expect(LANGS.filter(isRtlLang)).toEqual(["ar"]);
  });
  it("maps regional tags and legacy consumers", () => {
    expect(toLang("fr-FR")).toBe("fr");
    expect(toLang("es_MX")).toBe("es");
    expect(toLang("de")).toBe("ar");
    expect(toLang(null)).toBe("ar");
    expect(legacyLang("fr")).toBe("en");
    expect(legacyLang("es")).toBe("en");
    expect(legacyLang("ar")).toBe("ar");
    expect(intlTag("fr")).toContain("-u-nu-latn");
  });
});

describe("restore matrix (new and upgraded installs, corrupted, missing, unsupported, flag off)", () => {
  it("upgraded installs keep ar and en", () => {
    expect(restoreLang("ar", ["fr-FR"], DEFAULT_SUPPORT).lang).toBe("ar");
    expect(restoreLang("en", ["fr-FR"], DEFAULT_SUPPORT).lang).toBe("en");
    expect(restoreLang("en", null, ON).lang).toBe("en");
  });
  it("all four saved values restore when selectable", () => {
    for (const l of LANGS) expect(restoreLang(l, null, ON).lang).toBe(l);
  });
  it("fr/es saved while the flag is off show Arabic, never throw", () => {
    expect(restoreLang("fr", null, DEFAULT_SUPPORT).lang).toBe("ar");
    expect(restoreLang("es", null, DEFAULT_SUPPORT).lang).toBe("ar");
    expect(restoreLang("es", null, FR_ONLY).lang).toBe("ar");
    expect(restoreLang("fr", null, FR_ONLY).lang).toBe("fr");
  });
  it("corrupted, missing, unsupported values fall to Arabic", () => {
    for (const bad of [null, undefined, "", "   ", "xx", "de", "fr-", "{\"lang\":\"fr\"}", "ar'; DROP", 42, {}, [], "\u0000", "x".repeat(500)]) {
      expect(() => restoreLang(bad, null, ON)).not.toThrow();
      expect(restoreLang(bad, null, ON).lang).toBe("ar");
    }
  });
  it("a new install follows the OS language only for fr and es, only when selectable", () => {
    expect(restoreLang(null, ["fr-FR", "en-US"], ON).lang).toBe("fr");
    expect(restoreLang(null, ["es-MX"], ON).lang).toBe("es");
    expect(restoreLang(null, ["fr-FR"], DEFAULT_SUPPORT).lang).toBe("ar");
    expect(restoreLang(null, ["en-US"], ON).lang).toBe("ar");
    expect(restoreLang(null, ["de-DE", "fr-FR"], ON).lang).toBe("fr"); // unsupported OS languages are skipped
    expect(restoreLang(null, ["en-GB", "fr-FR"], ON).lang).toBe("ar"); // first supported OS language is English: Arabic-first stays
    expect(systemChoice(["fr"], DEFAULT_SUPPORT)).toEqual([]);
    expect(systemChoice(null, ON)).toEqual([]);
  });
  it("a saved choice always beats the OS language", () => {
    expect(restoreLang("ar", ["fr-FR"], ON).lang).toBe("ar");
    expect(restoreLang("en", ["es-ES"], ON).lang).toBe("en");
  });
  it("validChoice accepts only selectable languages", () => {
    expect(validChoice("fr", DEFAULT_SUPPORT)).toBeNull();
    expect(validChoice("fr", ON)).toBe("fr");
    expect(validChoice("zz", ON)).toBeNull();
    expect(validChoice(undefined, ON)).toBeNull();
  });
});

describe("planSwitch: only Arabic changes direction", () => {
  const base = { native: true, blockers: 0, support: ON };
  it("LTR <-> LTR never restarts", () => {
    const ltr: Lang[] = ["en", "fr", "es"];
    for (const a of ltr) for (const b of ltr) if (a !== b) expect(planSwitch({ ...base, current: a, target: b, nativeIsRtl: false }).kind).toBe("inplace");
  });
  it("ar <-> en/fr/es restarts on a native build", () => {
    for (const l of ["en", "fr", "es"]) {
      expect(planSwitch({ ...base, current: "ar", target: l, nativeIsRtl: true }).kind).toBe("restart");
      expect(planSwitch({ ...base, current: l, target: "ar", nativeIsRtl: false }).kind).toBe("restart");
    }
  });
  it("web (not native) never restarts", () => {
    expect(planSwitch({ ...base, native: false, current: "ar", target: "fr", nativeIsRtl: true }).kind).toBe("inplace");
  });
  it("same language is a no-op unless the direction still has to change", () => {
    expect(planSwitch({ ...base, current: "fr", target: "fr", nativeIsRtl: false }).kind).toBe("noop");
    expect(planSwitch({ ...base, current: "fr", target: "fr", nativeIsRtl: true }).kind).toBe("restart");
  });
  it("refuses a disabled language and a restart during a blocked flow, but not an in-place switch", () => {
    expect(planSwitch({ ...base, support: DEFAULT_SUPPORT, current: "ar", target: "fr", nativeIsRtl: true })).toEqual({ kind: "refuse", reason: "disabled" });
    expect(planSwitch({ ...base, blockers: 1, current: "ar", target: "en", nativeIsRtl: true })).toEqual({ kind: "refuse", reason: "busy" });
    expect(planSwitch({ ...base, blockers: 1, current: "en", target: "fr", nativeIsRtl: false }).kind).toBe("inplace");
  });
  it("directionChanges", () => {
    expect(directionChanges(true, "fr")).toBe(true);
    expect(directionChanges(false, "es")).toBe(false);
    expect(directionChanges(false, "ar")).toBe(true);
  });
});

describe("restore route allowlist", () => {
  it("allows plain screens only", () => {
    for (const r of ["/", "/records", "/(tabs)/(more)/settings", "/appointments/123"]) expect(isSafeRestoreRoute(r)).toBe(true);
    for (const r of ["", "records", "//evil.com", "/checkout/1", "/pay/9", "/telemedicine/room/1", "/auth/callback", "/sign-in", "/records?token=1", "/a#b", "https://x", "/x".repeat(150), null, 3, undefined]) expect(isSafeRestoreRoute(r)).toBe(false);
  });
});

function fakeIO(over: Partial<{ native: boolean; rtl: boolean; reload: boolean; lang: Lang; store: Record<string, string>; now: number }> = {}) {
  const store: Record<string, string> = { ...(over.store ?? {}) };
  const log: string[] = [];
  const st = { rtl: over.rtl ?? true, lang: over.lang ?? ("ar" as Lang), now: over.now ?? 1_000_000, n: 0 };
  const io: IO = {
    native: over.native ?? true,
    get: async (k) => store[k] ?? null,
    set: async (k, v) => { log.push(`set:${k}`); store[k] = v; },
    remove: async (k) => { log.push(`remove:${k}`); delete store[k]; },
    nativeIsRtl: () => st.rtl,
    forceRtl: (r) => { log.push(`forceRtl:${r}`); },
    changeLanguage: async (l) => { log.push(`change:${l}`); st.lang = l; },
    current: () => st.lang,
    reload: async () => { log.push("reload"); return over.reload ?? true; },
    now: () => st.now,
    newId: () => `id${++st.n}`,
  };
  return { io, store, log, st };
}

const flagsOn = () => { beforeAll(() => setLanguageFlags({ fr: true, es: true })); afterAll(() => setLanguageFlags({ fr: false, es: false })); };

describe("switcher transitions", () => {
  flagsOn();
  it("en -> fr -> es: written once each, no restart, no marker, no forceRtl", async () => {
    const f = fakeIO({ rtl: false, lang: "en", store: { [LANG_KEY]: "en" } });
    const s = createSwitcher(f.io);
    const r1 = await s.setLanguage("fr");
    expect(r1).toMatchObject({ ok: true, lang: "fr", changed: true, restarting: false, needsManualRestart: false });
    expect(f.log).toEqual([`set:${LANG_KEY}`, "change:fr"]);
    const r2 = await s.setLanguage("es");
    expect(r2).toMatchObject({ ok: true, lang: "es", restarting: false });
    expect(f.log.filter((x) => x === "reload")).toHaveLength(0);
    expect(f.log.filter((x) => x.startsWith("forceRtl"))).toHaveLength(0);
    expect(f.store[MARKER_KEY]).toBeUndefined();
    expect(f.store[LANG_KEY]).toBe("es");
  });
  it("ar -> fr writes the marker first, then the preference, then forces LTR and reloads once", async () => {
    const f = fakeIO({ rtl: true, lang: "ar", store: { [LANG_KEY]: "ar" } });
    const s = createSwitcher(f.io);
    s.setRouteProvider(() => "/records");
    s.registerTransient("note", () => "draft text");
    const r = await s.setLanguage("fr");
    expect(r).toMatchObject({ ok: true, restarting: true, needsManualRestart: false });
    expect(f.log).toEqual([`set:${MARKER_KEY}`, `set:${LANG_KEY}`, "forceRtl:false", "change:fr", "reload"]);
    const m = parseMarker(f.store[MARKER_KEY]);
    expect(m).toMatchObject({ from: "ar", to: "fr", attempts: 0, route: "/records", transient: { note: "draft text" } });
  });
  it("fr -> ar forces RTL", async () => {
    const f = fakeIO({ rtl: false, lang: "fr", store: { [LANG_KEY]: "fr" } });
    await createSwitcher(f.io).setLanguage("ar");
    expect(f.log).toContain("forceRtl:true");
  });
  it("an unsafe route is never stored in the marker", async () => {
    const f = fakeIO();
    const s = createSwitcher(f.io);
    s.setRouteProvider(() => "/checkout/9?x=1");
    await s.setLanguage("en");
    expect(parseMarker(f.store[MARKER_KEY])?.route).toBeUndefined();
  });
  it("a failing transient saver never blocks the switch; secrets-shaped keys are dropped", async () => {
    const f = fakeIO();
    const s = createSwitcher(f.io);
    s.registerTransient("boom", () => { throw new Error("x"); });
    s.registerTransient("bad key!", () => "v");
    s.registerTransient("ok", () => "1");
    await s.setLanguage("en");
    expect(parseMarker(f.store[MARKER_KEY])?.transient).toEqual({ ok: "1" });
  });
  it("manual restart is reported when the reload is refused", async () => {
    const f = fakeIO({ reload: false });
    const r = await createSwitcher(f.io).setLanguage("en");
    expect(r).toMatchObject({ ok: true, restarting: false, needsManualRestart: true });
  });
  it("a blocker refuses a restart switch before anything is written, and release re-allows it", async () => {
    const f = fakeIO({ store: { [LANG_KEY]: "ar" } });
    const s = createSwitcher(f.io);
    const release = s.blockSwitch("pay");
    expect(await s.setLanguage("en")).toEqual({ ok: false, reason: "busy" });
    expect(f.log).toEqual([]);
    release(); release();
    expect(s.blockerCount()).toBe(0);
    expect((await s.setLanguage("en")).ok).toBe(true);
  });
  it("nested blockers are counted", () => {
    const s = createSwitcher(fakeIO().io);
    const a = s.blockSwitch("x"); const b = s.blockSwitch("x");
    a(); expect(s.blockerCount()).toBe(1);
    b(); expect(s.blockerCount()).toBe(0);
  });
  it("disabled language is refused and nothing is written", async () => {
    const f = fakeIO({ store: { [LANG_KEY]: "ar" } });
    setLanguageFlags({ fr: false, es: false }); // the default
    expect(await createSwitcher(f.io).setLanguage("fr")).toEqual({ ok: false, reason: "disabled" });
    expect(await createSwitcher(f.io).setLanguage("zz")).toEqual({ ok: false, reason: "disabled" });
    expect(f.log).toEqual([]);
    setLanguageFlags({ fr: true, es: true });
  });
  it("two quick taps on the same target share one result and write once", async () => {
    const f = fakeIO({ rtl: false, lang: "en", store: { [LANG_KEY]: "en" } });
    const s = createSwitcher(f.io);
    const [a, b] = await Promise.all([s.setLanguage("en"), s.setLanguage("en")]);
    expect(a).toEqual(b);
    expect(f.log.filter((x) => x === `set:${LANG_KEY}`)).toHaveLength(0);
  });
});

describe("killed mid-switch, resume, loop guard", () => {
  flagsOn();
  const marker = (o: Partial<{ to: Lang; at: number; attempts: number; route: string }> = {}) => JSON.stringify({ v: 1, id: "a", from: "ar", to: o.to ?? "fr", at: o.at ?? 1_000_000, attempts: o.attempts ?? 0, route: o.route ?? "/records", transient: { note: "t" } });

  it("markerState truth table", () => {
    const m = parseMarker(marker())!;
    expect(markerState(null, "ar", true, 0)).toBe("none");
    expect(markerState(m, "fr", true, m.at + 1)).toBe("resume");
    expect(markerState(m, "fr", false, m.at + 1)).toBe("complete");
    expect(markerState(m, "ar", true, m.at + 1)).toBe("aborted");
    expect(markerState(m, "fr", true, m.at + MARKER_MAX_AGE_MS + 1)).toBe("stale");
    expect(markerState({ ...m, attempts: 2 }, "fr", true, m.at + 1)).toBe("gave-up");
  });
  it("garbage markers parse to null", () => {
    for (const raw of [null, "", "{", "[]", JSON.stringify({ v: 2 }), JSON.stringify({ v: 1, id: "a", from: "ar", to: "de", at: 1 }), JSON.stringify({ v: 1, id: "a", from: "ar", to: "fr", at: "x" })]) expect(parseMarker(raw as string)).toBeNull();
  });
  it("killed after the preference but before the direction: resumes once (force + reload), attempts counted", async () => {
    const f = fakeIO({ rtl: true, store: { [LANG_KEY]: "fr", [MARKER_KEY]: marker() } });
    f.st.lang = "fr";
    const out = await createSwitcher(f.io).reconcile();
    expect(out).toMatchObject({ state: "resume", reloading: true });
    expect(f.log).toContain("forceRtl:false");
    expect(parseMarker(f.store[MARKER_KEY])?.attempts).toBe(1);
  });
  it("restart loop guard: after two attempts it gives up, removes the marker and does not reload", async () => {
    const f = fakeIO({ rtl: true, store: { [LANG_KEY]: "fr", [MARKER_KEY]: marker({ attempts: 2 }) } });
    const out = await createSwitcher(f.io).reconcile();
    expect(out.state).toBe("gave-up");
    expect(f.log).not.toContain("reload");
    expect(f.store[MARKER_KEY]).toBeUndefined();
  });
  it("killed before the preference was written: aborted, marker dropped, old language stays", async () => {
    const f = fakeIO({ rtl: true, store: { [LANG_KEY]: "ar", [MARKER_KEY]: marker() } });
    const out = await createSwitcher(f.io).reconcile();
    expect(out.state).toBe("aborted");
    expect(f.store[LANG_KEY]).toBe("ar");
    expect(f.store[MARKER_KEY]).toBeUndefined();
  });
  it("after a completed restart the route and transient state come back exactly once", async () => {
    const f = fakeIO({ rtl: false, store: { [LANG_KEY]: "fr", [MARKER_KEY]: marker({ at: 1_000_000 - 5_000 }) } });
    const s = createSwitcher(f.io);
    const first = await s.reconcile();
    expect(first).toMatchObject({ state: "complete", route: "/records", transient: { note: "t" }, reloading: false });
    const second = await s.reconcile();
    expect(second.state).toBe("none");
    expect(second.route).toBeUndefined();
  });
  it("a late start does not replay an old route", async () => {
    const f = fakeIO({ rtl: false, store: { [LANG_KEY]: "fr", [MARKER_KEY]: marker({ at: 1_000_000 - 5 * 60_000 }) } });
    const out = await createSwitcher(f.io).reconcile();
    expect(out.state).toBe("complete");
    expect(out.route).toBeUndefined();
    expect(out.transient).toEqual({});
  });
  it("a stale marker is dropped", async () => {
    const f = fakeIO({ store: { [LANG_KEY]: "fr", [MARKER_KEY]: marker({ at: 1 }) } });
    expect((await createSwitcher(f.io).reconcile()).state).toBe("stale");
    expect(f.store[MARKER_KEY]).toBeUndefined();
  });
  it("background/resume with no marker does nothing and never throws, even when storage fails", async () => {
    const f = fakeIO();
    expect((await createSwitcher(f.io).reconcile()).state).toBe("none");
    const bad = { ...f.io, get: async () => { throw new Error("disk"); } } as IO;
    await expect(createSwitcher(bad).reconcile()).resolves.toMatchObject({ state: "none" });
  });
  it("a corrupted saved language during reconcile restores to Arabic without throwing", async () => {
    const f = fakeIO({ store: { [LANG_KEY]: "garbage", [MARKER_KEY]: marker() } });
    expect((await createSwitcher(f.io).reconcile()).state).toBe("aborted");
  });
});
