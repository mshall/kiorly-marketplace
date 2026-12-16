import "@/lib/western-digits"; // Western digits 0-9 by default in Arabic (founder decision 28 Nov 2026)
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/i18n";
import i18n from "@/i18n";
import { bootstrapLangUrl } from "@/i18n/LangRouter";
import { initialLang, visitWantsFrEs } from "@/i18n/langRoute";
import { primeLangSupport } from "@/i18n/support";
import "@/styles/index.css";
import App from "./App";
import { flushAnalytics, setAnalyticsSink } from "@/lib/analytics";
import { postAnalytics } from "@/api/services";
import { getMarket } from "@/lib/market";

// Language in the URL is view-only (never stored). fr/es are used only when their flags are ON: a visit that asks for them learns the flags first (cached, else one short request); ar/en visits skip this.
const langReady = primeLangSupport(visitWantsFrEs()).then(async () => { bootstrapLangUrl(); await i18n.changeLanguage(initialLang()); });

// Client analytics: whitelisted, PHI-free batches to POST /analytics/events (KX-03 §07). Failures are swallowed on purpose.
setAnalyticsSink((batch) => { void postAnalytics(batch.map((e) => ({ name: e.name, props: { ...e.props, market: getMarket() } }))).catch(() => {}); });
window.addEventListener("pagehide", flushAnalytics);

// Prerendered first screen (scripts/prerender.mjs): keep the snapshot on screen and the live app hidden until (a) the app has rendered a page
// heading and (b) the browser has recorded the snapshot's paint, then swap them in one frame. Swapping earlier makes the live copy the first,
// and so the late, largest contentful paint: Chrome drops a paint whose element is removed before the frame is presented.
// (b) is the browser's own LCP entry for the snapshot where supported, else two frames plus 300 ms; a first tap or key ends the wait at once,
// and five seconds is the hard limit, so a slow or failing route never leaves the static copy in place.
const rootEl = document.getElementById("root")!;
const pre = document.getElementById("kx-prerender");
if (pre) {
  rootEl.hidden = true;
  const html = document.documentElement;
  let painted = false, swapped = false;
  const swap = () => {
    if (swapped) return; swapped = true;
    obs.disconnect(); window.clearTimeout(timer); lcp?.disconnect();
    for (const ev of ["pointerdown", "keydown"]) window.removeEventListener(ev, onInput, true);
    pre.remove(); rootEl.hidden = false;
    window.setTimeout(() => html.classList.remove("kx-from-prerender"), 1000); // the live page must not fade in over its own copy
  };
  const check = () => { if (painted && rootEl.querySelector("main h1")) swap(); };
  const markPainted = () => { if (!painted) { painted = true; check(); } };
  const onInput = () => markPainted();
  for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, onInput, true);
  let lcp: PerformanceObserver | undefined;
  const hasLcp = typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("largest-contentful-paint");
  if (hasLcp) {
    lcp = new PerformanceObserver((list) => { if (list.getEntries().some((e) => { const el = (e as PerformanceEntry & { element?: Element | null }).element; return !!el && pre.contains(el); })) markPainted(); });
    lcp.observe({ type: "largest-contentful-paint", buffered: true });
  }
  const whenShown = () => {
    if (html.classList.contains("kx-fonts-wait") || hasLcp) return;
    requestAnimationFrame(() => requestAnimationFrame(() => window.setTimeout(markPainted, 300)));
  };
  const obs = new MutationObserver((records) => { if (records.some((r) => r.target === html)) whenShown(); else check(); });
  obs.observe(rootEl, { childList: true, subtree: true });
  obs.observe(html, { attributes: true, attributeFilter: ["class"] });
  whenShown();
  const timer = window.setTimeout(swap, 5000);
}

// the language (and its lazy chunk) is ready before the first render, so html lang/dir and the text never flip after paint
void langReady.then(() => createRoot(rootEl).render(<StrictMode><App /></StrictMode>));
