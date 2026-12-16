import { describe, expect, it } from "vitest";
import { DEFAULT_LANG, initialLang, isLangExempt, langRedirect, prefixPath, readStoredLang, resolveLang, splitLangPath, storeLang, stripLangPrefix, switchLangUrl, toRouteLang } from "./langRoute";

describe("language in the URL: pure rules", () => {
  it("Arabic is the default", () => { expect(DEFAULT_LANG).toBe("ar"); expect(resolveLang("/", null)).toBe("ar"); expect(resolveLang("/doctors/1", undefined)).toBe("ar"); });
  it("a stored choice wins over the default; garbage is ignored", () => {
    expect(resolveLang("/", "en")).toBe("en"); expect(resolveLang("/x", "fr")).toBe("ar");
  });
  it("an explicit prefix always wins over the stored choice", () => { expect(resolveLang("/en/doctors/1", "ar")).toBe("en"); expect(resolveLang("/ar", "en")).toBe("ar"); expect(resolveLang("/EN/x", "ar")).toBe("en"); });
  it("toRouteLang maps ar-* to ar and everything else to en (browser language is not consulted)", () => { expect(toRouteLang("ar-EG")).toBe("ar"); expect(toRouteLang("en-GB")).toBe("en"); expect(toRouteLang(undefined)).toBe("en"); });

  it("splits and strips the prefix, query and hash included", () => {
    expect(splitLangPath("/ar/doctors/1")).toEqual({ lang: "ar", rest: "/doctors/1" });
    expect(splitLangPath("/en")).toEqual({ lang: "en", rest: "/" });
    expect(splitLangPath("/arabic/x")).toEqual({ lang: null, rest: "/arabic/x" });
    expect(stripLangPrefix("/ar/doctors/1?a=1#b")).toBe("/doctors/1?a=1#b");
    expect(stripLangPrefix("/en")).toBe("/"); expect(stripLangPrefix("/en?x=1")).toBe("/?x=1"); expect(stripLangPrefix("/enter")).toBe("/enter");
    expect(stripLangPrefix("/ar//evil.com")).toBe("//evil.com"); // safeNext rejects it afterwards
  });

  it("redirects an unprefixed URL to stored language, else ar, keeping query and hash", () => {
    expect(langRedirect({ pathname: "/" }, null)).toBe("/ar");
    expect(langRedirect({ pathname: "/" }, "en")).toBe("/en");
    expect(langRedirect({ pathname: "/doctors/9", search: "?q=1", hash: "#r" }, null)).toBe("/ar/doctors/9?q=1#r");
    expect(langRedirect({ pathname: "/search", search: "?specialty=derm" }, "en")).toBe("/en/search?specialty=derm");
    expect(langRedirect({ pathname: "/visit-status/abc" }, null)).toBe("/ar/visit-status/abc");
  });
  it("never redirects a prefixed URL (no loops), the OIDC callback, the API or a file", () => {
    for (const p of ["/ar", "/en/doctors/1", "/ar/eg/preferences", "/en/eg/invite/CODE", "/auth/callback", "/auth/callback/", "/api/v1/x", "/og-image.png", "/build-id.json"]) expect(langRedirect({ pathname: p }, "en")).toBeNull();
    // idempotent: the redirect target is itself stable
    const to = langRedirect({ pathname: "/doctors/1" }, "en")!; expect(langRedirect({ pathname: to }, "en")).toBeNull();
  });
  it("the callback stays unprefixed (registered redirect URI), but /ar/auth/callback is just an app path", () => { expect(isLangExempt("/auth/callback")).toBe(true); expect(isLangExempt("/ar/auth/callback")).toBe(false); });

  it("switching language maps to the same page in the other language, query and hash kept, never double-prefixed", () => {
    expect(switchLangUrl({ pathname: "/ar/doctors/1", search: "?a=1", hash: "#h" }, "en")).toBe("/en/doctors/1?a=1#h");
    expect(switchLangUrl({ pathname: "/en" }, "ar")).toBe("/ar");
    expect(prefixPath("/ar/x", "ar")).toBe("/ar/x"); expect(prefixPath("/x?y=1", "en")).toBe("/en/x?y=1"); expect(prefixPath("/", "en")).toBe("/en");
  });
});

const fakeWin = (opts: { ls?: Record<string, string>; throwLs?: boolean; cookie?: string; throwCookie?: boolean; path?: string; protocol?: string } = {}) => {
  const ls = { ...(opts.ls ?? {}) }; let cookie = opts.cookie ?? "";
  return {
    localStorage: { getItem: (k: string) => { if (opts.throwLs) throw new Error("blocked"); return ls[k] ?? null; }, setItem: (k: string, v: string) => { if (opts.throwLs) throw new Error("blocked"); ls[k] = v; } },
    document: { get cookie() { if (opts.throwCookie) throw new Error("blocked"); return cookie; }, set cookie(v: string) { if (opts.throwCookie) throw new Error("blocked"); cookie = v.split(";")[0]!; } },
    location: { pathname: opts.path ?? "/", protocol: opts.protocol ?? "https:" },
    _ls: ls,
  } as unknown as Window & { _ls: Record<string, string> };
};

describe("persistence (localStorage plus cookie, always guarded)", () => {
  it("stores in both and reads back", () => { const w = fakeWin(); storeLang("en", w); expect(w._ls["kx-lang"]).toBe("en"); expect(w.document.cookie).toBe("kx-lang=en"); expect(readStoredLang(w)).toBe("en"); });
  it("falls back to the cookie when storage is blocked, and never throws", () => {
    const w = fakeWin({ throwLs: true, cookie: "a=b; kx-lang=en" }); expect(readStoredLang(w)).toBe("en"); expect(() => storeLang("ar", w)).not.toThrow();
    const w2 = fakeWin({ throwLs: true, throwCookie: true }); expect(readStoredLang(w2)).toBeNull(); expect(() => storeLang("ar", w2)).not.toThrow();
  });
  it("ignores an invalid stored value", () => { expect(readStoredLang(fakeWin({ ls: { "kx-lang": "de" } }))).toBeNull(); });
  it("first-time visitor: no prefix, nothing stored -> Arabic, regardless of the browser language", () => { expect(initialLang(fakeWin())).toBe("ar"); });
  it("returning visitor: stored en, bare URL -> en; explicit /ar URL -> ar", () => { expect(initialLang(fakeWin({ ls: { "kx-lang": "en" } }))).toBe("en"); expect(initialLang(fakeWin({ ls: { "kx-lang": "en" }, path: "/ar/doctors/1" }))).toBe("ar"); });
});
