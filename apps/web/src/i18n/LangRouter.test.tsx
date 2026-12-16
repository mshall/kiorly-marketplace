import { describe, expect, it, beforeEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import i18n from "@/i18n";
import { LangBrowserRouter, appPathNow, appUrl, bootstrapLangUrl, chooseLanguage } from "./LangRouter";
import { resetLangSupport } from "./support";

const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
const Probe = () => { const l = useLocation(); return <div><span data-testid="rel">{l.pathname}{l.search}</span><Link to="/doctors/7?x=1" data-testid="lnk">go</Link></div>; };
const App = () => <LangBrowserRouter><Routes><Route path="*" element={<Probe />} /></Routes></LangBrowserRouter>;

beforeEach(() => { vi.spyOn(window.navigator, "languages", "get").mockReturnValue([]); vi.spyOn(window.navigator, "language", "get").mockReturnValue(""); resetLangSupport(); document.head.innerHTML = ""; window.localStorage.clear(); document.cookie = "kx-lang=; Max-Age=0; Path=/"; window.history.replaceState(null, "", "/"); void i18n.changeLanguage("ar"); });

describe("bootstrapLangUrl", () => {
  it("bare / goes to /ar for a first-time visitor and replaces (no extra history entry)", () => {
    const len = window.history.length; bootstrapLangUrl(); expect(here()).toBe("/ar"); expect(window.history.length).toBe(len);
  });
  it("uses the stored language and keeps query + hash on legacy URLs", () => {
    window.localStorage.setItem("kx-lang", "en"); window.history.replaceState(null, "", "/doctors/3?q=a#top"); bootstrapLangUrl(); expect(here()).toBe("/en/doctors/3?q=a#top");
  });
  it("an explicit prefix is kept and is VIEW-ONLY: it is never written to the stored preference", () => {
    window.history.replaceState(null, "", "/en/search"); bootstrapLangUrl(); expect(here()).toBe("/en/search"); expect(window.localStorage.getItem("kx-lang")).toBeNull(); expect(document.cookie).not.toContain("kx-lang=en");
  });
  it("leaves /auth/callback untouched (registered redirect URI) and is idempotent", () => {
    window.history.replaceState(null, "", "/auth/callback?code=1&state=2"); bootstrapLangUrl(); expect(here()).toBe("/auth/callback?code=1&state=2");
    window.history.replaceState(null, "", "/x"); bootstrapLangUrl(); bootstrapLangUrl(); expect(here()).toBe("/ar/x");
  });
});

describe("LangBrowserRouter", () => {
  it("routes see the prefix-free path and links keep the prefix", () => {
    window.history.replaceState(null, "", "/ar/doctors/1"); render(<App />);
    expect(screen.getByTestId("rel").textContent).toBe("/doctors/1");
    expect(screen.getByTestId("lnk").getAttribute("href")).toBe("/ar/doctors/7?x=1");
  });
  it("switching language navigates to the same page in the other language (query and hash kept) and swaps the link prefix", async () => {
    window.history.replaceState(null, "", "/ar/doctors/1?a=1#sec"); render(<App />);
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(here()).toBe("/en/doctors/1?a=1#sec");
    expect(screen.getByTestId("lnk").getAttribute("href")).toBe("/en/doctors/7?x=1");
    expect(document.documentElement.lang).toBe("en"); expect(document.documentElement.dir).toBe("ltr");
    expect(window.localStorage.getItem("kx-lang")).toBeNull(); // a language that came from a link or an event is a view choice
  });
  it("a deliberate choice persists and the URL follows, without remounting the page (draft kept)", async () => {
    const Draft = () => { const l = useLocation(); return <input data-testid="draft" defaultValue="" data-p={l.pathname} />; };
    window.history.replaceState(null, "", "/ar/search?q=1"); render(<LangBrowserRouter><Draft /></LangBrowserRouter>);
    const el = screen.getByTestId("draft") as HTMLInputElement; el.value = "typed";
    await act(async () => { await chooseLanguage("en"); });
    expect(here()).toBe("/en/search?q=1"); expect(window.localStorage.getItem("kx-lang")).toBe("en");
    expect(screen.getByTestId("draft")).toBe(el); expect((screen.getByTestId("draft") as HTMLInputElement).value).toBe("typed");
  });
  it("sets canonical, og:url, og:locale and hreflang alternates for the language", async () => {
    document.head.insertAdjacentHTML("beforeend", '<meta property="og:url" content="https://test.kiorex.com/ar">');
    window.history.replaceState(null, "", "/en/doctors/1"); await act(async () => { await i18n.changeLanguage("en"); render(<App />); });
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe("https://test.kiorex.com/en/doctors/1");
    expect(document.querySelector('meta[property="og:locale"]')?.getAttribute("content")).toBe("en_US");
    expect(document.querySelector('meta[property="og:locale:alternate"]')?.getAttribute("content")).toBe("ar_AR");
    const alts = [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((n) => `${n.getAttribute("hreflang")}=${n.getAttribute("href")}`);
    expect(alts).toEqual(["ar=https://test.kiorex.com/ar/doctors/1", "en=https://test.kiorex.com/en/doctors/1", "x-default=https://test.kiorex.com/ar/doctors/1"]);
  });
  it("Back across a language boundary follows the URL language", async () => {
    window.history.replaceState(null, "", "/ar/doctors/1"); render(<App />);
    await act(async () => { await i18n.changeLanguage("en"); });
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 30)); });
    expect(here()).toBe("/ar/doctors/1"); expect(i18n.language).toBe("ar");
  });
  it("renders the OIDC callback unprefixed", () => {
    window.history.replaceState(null, "", "/auth/callback?code=1"); render(<App />); expect(screen.getByTestId("rel").textContent).toBe("/auth/callback?code=1");
  });
});

describe("helpers", () => {
  it("appUrl and appPathNow follow the current language", () => {
    window.history.replaceState(null, "", "/en/appointments/9?z=1"); expect(appUrl("/appointments/9")).toBe(`${window.location.origin}/en/appointments/9`); expect(appPathNow()).toBe("/appointments/9?z=1");
  });
});
