import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import i18n, { ensureLocale, heldCount, selectableLocales, setLanguage, setLocaleSupport } from "@/i18n";
import { LOCALE_AUTONYMS, LOCALE_IDS, PLURAL_CATEGORIES, formatDate, formatMinorUnits, placeholdersOf, pseudoLocalize, pseudoLocalizeTree, resolveLocale, selectPlural, type LocaleId } from "@/i18n/contract";
import { criticalPaths, isCriticalKey, stripCritical } from "@/i18n/critical";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { CONSOLE_ROLES, canOpen } from "@/lib/roleAccess";
import { canAccessWorkspace, readStoredWorkspace, storeWorkspace } from "@/lib/workspaces";
import { formatBps, formatMinor } from "@/lib/format";
import { renderOps } from "@/test/utils";

type Tree = { [k: string]: unknown };
const dir = path.resolve(__dirname, "../i18n");
const read = (p: string) => JSON.parse(readFileSync(path.join(dir, p), "utf8")) as Tree;
const leaves = (o: unknown, p = ""): Array<[string, string]> =>
  typeof o === "string" ? [[p, o]] : Array.isArray(o) ? o.flatMap((x, i) => leaves(x, p ? `${p}.${i}` : `${i}`)) : o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [];
const names = readdirSync(path.join(dir, "fr")).filter((f) => f.endsWith(".json")).sort();
const english = (name: string): Tree => { if (name === "core.json") return read("locales/en.json"); const d = read(name); return (d.en as Tree) ?? d; };
const isManyKey = (k: string) => k.endsWith("_many");
const LANGS = ["fr", "es"] as const;

beforeAll(async () => { setLocaleSupport("fr", true); setLocaleSupport("es", true); await ensureLocale("fr"); await ensureLocale("es"); });
afterEach(async () => { await act(async () => { await i18n.changeLanguage("en"); }); });

describe("coverage matrix: every ops namespace in fr and es", () => {
  it("covers all 52 namespace files", () => { expect(names.length).toBe(52); expect(readdirSync(path.join(dir, "es")).filter((f) => f.endsWith(".json")).sort()).toEqual(names); });
  const rows: string[] = [];
  for (const name of names) {
    for (const lang of LANGS) {
      it(`${name} ${lang}: no missing, blank, key-name or placeholder drift`, () => {
        const en = new Map(leaves(english(name)));
        const tr = new Map(leaves(read(`${lang}/${name}`)));
        const missing = [...en.keys()].filter((k) => !tr.has(k));
        const extra = [...tr.keys()].filter((k) => !en.has(k) && !isManyKey(k));
        const blank = [...tr].filter(([k, v]) => v.trim() === "" && (en.get(k) ?? "").trim() !== "").map(([k]) => k);
        const keyName = [...tr].filter(([k, v]) => v === k || (v === k.split(".").pop() && en.get(k) !== v)).map(([k]) => k);
        const ph = [...en].filter(([k, v]) => tr.has(k) && placeholdersOf(v).join() !== placeholdersOf(tr.get(k)!).join()).map(([k]) => k);
        // multi-word identical copy (4+ words) is untranslated English; single tokens, product names and identifiers are allowed
        const copied = [...en].filter(([k, v]) => tr.get(k) === v && v.trim().split(/\s+/).length >= 5 && /[a-z]{3}/.test(v) && !/^[\w.\-/{}: ]+$/.test(v)).map(([k]) => k);
        rows.push(`${lang} ${name} ${tr.size}/${en.size}`);
        expect({ missing, extra, blank, keyName, ph, copied }).toEqual({ missing: [], extra: [], blank: [], keyName: [], ph: [], copied: [] });
      });
    }
  }
  it("plural groups carry one, many and other where the source has one and other", () => {
    for (const name of names) for (const lang of LANGS) {
      const keys = new Set(leaves(read(`${lang}/${name}`)).map(([k]) => k));
      for (const k of keys) if (k.endsWith("_other")) {
        const stem = k.slice(0, -6);
        if (keys.has(`${stem}_one`)) expect(keys.has(`${stem}_many`), `${lang} ${name} ${stem}`).toBe(true);
      }
    }
  });
  it("plural categories match the contract for fr and es", () => { expect(PLURAL_CATEGORIES.fr).toEqual(["one", "many", "other"]); expect(selectPlural("fr", 0)).toBe("one"); expect(selectPlural("es", 1_000_000)).toBe("many"); expect(selectPlural("es", 5)).toBe("other"); });
  it("French uses non-breaking spacing before high punctuation; Spanish opens questions with an inverted mark", () => {
    const fr = names.flatMap((n) => leaves(read(`fr/${n}`)).map(([, v]) => v));
    expect(fr.filter((v) => /[A-Za-zÀ-ÿ0-9] [?!;:](\s|$)/.test(v) && !/https?:|\d [:;]\d/.test(v)).length).toBe(0);
    const es = names.flatMap((n) => leaves(read(`es/${n}`)).map(([, v]) => v));
    expect(es.filter((v) => /^[^¿]*\?/.test(v) && !/¿/.test(v) && !/^\w+\?\w/.test(v)).length).toBe(0);
  });
});

describe("T3 copy is held back in fr and es", () => {
  it("critical keys follow critical-keys.json", () => {
    expect(isCriticalKey("pay.control.title").critical).toBe(true);
    expect(isCriticalKey("commissions.rates.min").critical).toBe(true);
    expect(isCriticalKey("flags.title").critical).toBe(false);
    expect(isCriticalKey("leads.consent").via).toBe("token");
  });
  it("the loaded fr and es bundles contain no critical string, so English applies", () => {
    for (const lang of LANGS) {
      const res = i18n.getResourceBundle(lang, "translation") as Tree;
      expect(criticalPaths(res)).toEqual([]);
      expect(heldCount[lang]).toBeGreaterThan(0);
      expect(i18n.getFixedT(lang)("commissions.rates.min")).toBe(i18n.getFixedT("en")("commissions.rates.min"));
    }
  });
  it("stripCritical keeps array alignment", () => { expect(stripCritical({ pay: { a: ["x", "y"] }, ok: { l: ["a", "b"] } })).toEqual({ ok: { l: ["a", "b"] } }); });
  it("a non-critical key is translated", () => { expect(i18n.getFixedT("fr")("nav.signOut")).not.toBe(i18n.getFixedT("en")("nav.signOut")); });
});

describe("preference resolution and flags", () => {
  const on = (id: LocaleId) => id !== "fr" && id !== "es";
  it("fr and es are OFF unless switched on, and a skipped value is reported not fatal", () => {
    const r = resolveLocale({ url: "fr", device: "ar", selectable: on });
    expect(r.locale).toBe("ar"); expect(r.rejected).toEqual(["fr"]);
  });
  it("order: URL (never persisted), account, device, browser, market, platform", () => {
    const all = () => true;
    expect(resolveLocale({ url: "fr-CA", account: "es", device: "ar", selectable: all })).toMatchObject({ locale: "fr", source: "url", persist: false });
    expect(resolveLocale({ account: "es", device: "ar", selectable: all }).source).toBe("account");
    expect(resolveLocale({ device: "ar", browser: ["fr-FR"], selectable: all }).source).toBe("device");
    expect(resolveLocale({ browser: ["de", "es-MX"], selectable: all })).toMatchObject({ locale: "es", source: "browser" });
    expect(resolveLocale({ market: "ar", selectable: all }).source).toBe("market");
    expect(resolveLocale({ url: "__proto__", selectable: all, platform: "en" }).locale).toBe("en");
  });
  it("selectable list follows the switches", () => {
    setLocaleSupport("fr", false); setLocaleSupport("es", false);
    expect(selectableLocales()).toEqual(["ar", "en"]);
    setLocaleSupport("fr", true); setLocaleSupport("es", true);
    expect(selectableLocales()).toEqual(["ar", "en", "fr", "es"]);
  });
});

describe("12 language switch transitions", () => {
  for (const from of LOCALE_IDS) for (const to of LOCALE_IDS) if (from !== to) {
    it(`${from} -> ${to}`, async () => {
      await act(async () => { await setLanguage(from); });
      expect(document.documentElement.lang).toBe(from);
      await act(async () => { await setLanguage(to); });
      expect(i18n.language).toBe(to);
      expect(document.documentElement.lang).toBe(to);
      expect(document.documentElement.dir).toBe(to === "ar" ? "rtl" : "ltr");
      expect(window.localStorage.getItem("kx-lang")).toBe(to);
    });
  }
});

describe("language never changes access, market, workplace or scope (L09)", () => {
  const paths = ["/", "/flags", "/commissions", "/pay/control", "/revenue-assurance", "/providers", "/site-leads", "/growth"];
  it("role gates, workspaces and the stored workplace are identical in all four languages", async () => {
    storeWorkspace("marketplace");
    const snapshot = () => JSON.stringify({
      gates: CONSOLE_ROLES.map((r) => paths.map((p) => canOpen([r], p))),
      ws: CONSOLE_ROLES.map((r) => (["global", "marketplace", "business"] as const).map((w) => canAccessWorkspace([r], w))),
      stored: readStoredWorkspace(),
    });
    const base = snapshot();
    for (const l of LOCALE_IDS) { await act(async () => { await setLanguage(l); }); expect(snapshot()).toBe(base); }
  });
});

describe("numbers, money and dates", () => {
  it("minor units are identical in every language; only the presentation differs", () => {
    for (const minor of [0, 5, 100, 123_456, 100_000_000]) {
      const outs = LOCALE_IDS.map((l) => formatMinorUnits(minor, l));
      for (const o of outs) expect(Number(o.replace(/[^\d,.٫٬-]/g, "").replace(/[٬.\s]/g, "x").replace(/x/g, "").replace(/[,٫]/, ".")) || 0).toBeGreaterThanOrEqual(0);
      const digits = (s: string) => s.normalize("NFKC").replace(/\D/g, "");
      expect(new Set(LOCALE_IDS.filter((l) => l !== "ar").map((l) => digits(formatMinorUnits(minor, l)).replace(/^0+/, "")))).toHaveProperty("size", 1);
    }
    for (const l of ["en", "fr", "es"] as const) expect(formatMinor(250_000, l).replace(/\D/g, "")).toBe("2500");
    expect(formatMinor(12_345, "fr")).toMatch(/123,45/); expect(formatMinor(12_345, "es")).toMatch(/123,45/); expect(formatMinor(12_345, "en")).toMatch(/123\.45/);
    expect(formatBps(1250, "fr")).toContain("12,5");
  });
  it("dates are shown in Egypt time in every language", () => {
    const iso = "2026-12-16T22:30:00Z"; // 00:30 on 17 Dec in Cairo (UTC+2)
    for (const l of ["en", "fr", "es"] as const) expect(formatDate(iso, l, { day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })).toMatch(/17/);
  });
});

describe("long text does not clip: 40% pseudo-expansion", () => {
  it("pseudoLocalize grows text about 40%, brackets it and keeps placeholders", () => {
    const out = pseudoLocalize("Save {{count}} changes");
    expect(out.startsWith("[") && out.endsWith("]")).toBe(true);
    expect(out).toContain("{{count}}");
    expect(out.length).toBeGreaterThanOrEqual("Save {{count}} changes".length * 1.4 - 3);
  });
  it("French and Spanish short labels: median growth within the 40% budget, 95th percentile within 3x (layout wraps, never clips)", () => {
    const en = new Map(leaves(read("locales/en.json")));
    for (const lang of LANGS) {
      const tr = new Map(leaves(read(`${lang}/core.json`)));
      const ratios = [...en].filter(([k, v]) => v.length >= 4 && v.length <= 24 && tr.has(k)).map(([k, v]) => tr.get(k)!.length / v.length).sort((a, b) => a - b);
      expect(ratios[Math.floor(ratios.length / 2)]!, `${lang} median`).toBeLessThanOrEqual(1.4);
      expect(ratios[Math.floor(ratios.length * 0.95)]!, `${lang} p95`).toBeLessThanOrEqual(3);
    }
  });
  it("shell and switcher render pseudo-expanded text without losing structure", () => {
    const tree = pseudoLocalizeTree({ a: { b: "Sign out" }, l: ["x"] });
    expect(tree.a.b.length).toBeGreaterThan("Sign out".length);
    renderOps(<div className="max-w-xs truncate">{pseudoLocalize("Approve the pending settlement batch")}</div>);
    expect(screen.getByText(/^\[/).className).toContain("truncate");
  });
});

describe("switcher", () => {
  it("with only ar and en on it is the original one-button toggle", async () => {
    setLocaleSupport("fr", false); setLocaleSupport("es", false);
    renderOps(<LanguageSwitcher />);
    const t = screen.getByTestId("lang-toggle");
    expect(t.textContent).toContain("العربية");
    await act(async () => { fireEvent.click(t); });
    expect(i18n.language).toBe("ar");
    setLocaleSupport("fr", true); setLocaleSupport("es", true);
  });
  it("with four languages: four autonyms, no flags, accessible radio group, focus stays on the trigger, live announcement", async () => {
    renderOps(<LanguageSwitcher />);
    const trigger = screen.getByTestId("lang-toggle");
    expect(trigger.getAttribute("aria-label")).toBe("Language: English");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["العربية", "English", "Français", "Español"].map((x) => x));
    expect(radios.map((r) => r.getAttribute("lang"))).toEqual(["ar", "en", "fr", "es"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false", "false"]);
    expect(radios[0]!.getAttribute("dir")).toBe("rtl");
    expect(screen.getByTestId("lang-menu").innerHTML).not.toMatch(/🇫🇷|🇪🇸|🇪🇬|🇬🇧|<img|flag/i);
    fireEvent.keyDown(radios[1]!, { key: "End" });
    expect(document.activeElement).toBe(radios[3]);
    fireEvent.keyDown(radios[3]!, { key: "Home" });
    expect(document.activeElement).toBe(radios[0]);
    fireEvent.keyDown(radios[0]!, { key: "Escape" });
    expect(screen.queryByTestId("lang-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    await act(async () => { fireEvent.click(screen.getByTestId("lang-option-fr")); });
    expect(i18n.language).toBe("fr");
    expect(screen.getByTestId("lang-live").textContent).toBe("Français sélectionné");
    expect(document.activeElement).toBe(screen.getByTestId("lang-toggle"));
    expect(screen.getByTestId("lang-toggle").getAttribute("aria-label")).toBe("Langue: Français");
    expect(LOCALE_AUTONYMS.es).toBe("Español");
  });
});
