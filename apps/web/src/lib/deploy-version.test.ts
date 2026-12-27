import { describe, it, expect } from "vitest";

const LOCALES = "../i18n/locales/";
const eq = (a: unknown, b: unknown): void => { expect(a).toEqual(b); };

import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createDeployWatcher, createUnsavedInputTracker, isGuardedField, isNewBuild, isTrackableBuild, parseManifest, startDeployWatch,
  DISMISSED_STORAGE_KEY, MIN_CHECK_GAP_MS, POLL_INTERVAL_MS, type DeployWatcher,
} from "./deploy-version";
import { DeployVersionBannerView } from "../components/deploy-version-banner-view";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const manifest = (id: string) => async () => ({ buildId: id, builtAt: "2026-11-29T00:00:00.000Z" });

describe("build id helpers", () => {
  it("only real builds are tracked", () => {
    eq(isTrackableBuild("a1b2c3d4e5f6"), true);
    eq(["", "  ", "dev-local", "dev-1732890000000", undefined, null].map(isTrackableBuild), [false, false, false, false, false, false]);
  });
  it("parseManifest accepts the marker and ignores anything else (an SPA fallback page is not a manifest)", () => {
    eq(parseManifest({ buildId: " abc ", builtAt: "x" }), { buildId: "abc", builtAt: "x" });
    eq([parseManifest("<!doctype html>"), parseManifest(null), parseManifest({}), parseManifest({ buildId: "" }), parseManifest({ buildId: 5 })], [null, null, null, null, null]);
  });
  it("isNewBuild needs a different, non-empty remote id and a trackable client", () => {
    eq([isNewBuild("a", "b"), isNewBuild("a", "a"), isNewBuild("a", ""), isNewBuild("dev-1", "b"), isNewBuild("", "b")], [true, false, false, false, false]);
  });
});

describe("deploy watcher", () => {
  it("reports a newer deployment and nothing when the build is current", async () => {
    const seen: Array<string | null> = [];
    const w = createDeployWatcher({ clientBuildId: "old", fetchManifest: manifest("new") });
    w.subscribe((s) => seen.push(s.pendingBuildId));
    await w.check("start");
    eq(w.getPending(), "new");
    eq(seen, ["new"]);
    const same = createDeployWatcher({ clientBuildId: "new", fetchManifest: manifest("new") });
    await same.check("start");
    eq(same.getPending(), null);
  });

  it("is throttled: bursts of focus and route checks ask the server once, force and later checks go through", async () => {
    let t = 1_000_000; let calls = 0;
    const w = createDeployWatcher({ clientBuildId: "old", now: () => t, fetchManifest: async () => { calls++; return { buildId: "new" }; } });
    await w.check("start"); await w.check("focus"); await w.check("route");
    eq(calls, 1);
    await w.check("online", { force: true });
    eq(calls, 2);
    t += MIN_CHECK_GAP_MS + 1;
    await w.check("route");
    eq(calls, 3);
  });

  it("does not run two requests at once", async () => {
    let calls = 0; let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const w = createDeployWatcher({ clientBuildId: "old", fetchManifest: async () => { calls++; await gate; return { buildId: "new" }; } });
    const first = w.check("start", { force: true });
    await w.check("focus", { force: true });
    release(); await first;
    eq(calls, 1);
  });

  it("tolerates offline, failures and garbage: no throw, last state kept", async () => {
    let online = false; let mode: "ok" | "throw" | "html" = "ok";
    const w = createDeployWatcher({ clientBuildId: "old", online: () => online, fetchManifest: async () => { if (mode === "throw") throw new Error("network"); return mode === "html" ? "<html></html>" : { buildId: "new" }; } });
    await w.check("start", { force: true });
    eq(w.getPending(), null); // offline: skipped
    online = true; mode = "ok";
    await w.check("online", { force: true });
    eq(w.getPending(), "new");
    mode = "throw"; await w.check("focus", { force: true });
    mode = "html"; await w.check("focus", { force: true });
    eq(w.getPending(), "new");
  });

  it("never fetches for a development build", async () => {
    let calls = 0;
    const w = createDeployWatcher({ clientBuildId: "dev-123", fetchManifest: async () => { calls++; return { buildId: "x" }; } });
    await w.check("start", { force: true });
    eq([calls, w.getPending()], [0, null]);
  });

  it("dismiss hides the banner only until the next, different build", async () => {
    const store = mem(); let next = "v2";
    const w: DeployWatcher = createDeployWatcher({ clientBuildId: "v1", storage: store, fetchManifest: async () => ({ buildId: next }) });
    await w.check("start", { force: true });
    eq(w.getPending(), "v2");
    w.dismiss();
    eq([w.getPending(), store.m.get(DISMISSED_STORAGE_KEY)], [null, "v2"]);
    await w.check("focus", { force: true });
    eq(w.getPending(), null); // same build again: stays hidden
    next = "v3";
    await w.check("focus", { force: true });
    eq(w.getPending(), "v3"); // a newer deployment shows it again
    const reopened = createDeployWatcher({ clientBuildId: "v1", storage: store, fetchManifest: async () => ({ buildId: "v2" }) });
    await reopened.check("start", { force: true });
    eq(reopened.getPending(), null); // remembered for this tab
  });

  it("a broken storage never breaks the watcher", async () => {
    const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    const w = createDeployWatcher({ clientBuildId: "v1", storage: bad, fetchManifest: manifest("v2") });
    await w.check("start", { force: true });
    w.dismiss();
    eq(w.getPending(), null);
  });
});

describe("browser triggers", () => {
  it("checks at start, on focus, when the tab becomes visible, when back online and on the interval, and cleans up", () => {
    const reasons: string[] = [];
    const watcher = { check: async (r: string) => { reasons.push(r); }, dismiss() {}, getPending: () => null, subscribe: () => () => undefined } as unknown as DeployWatcher;
    const docL = new Map<string, () => void>(); const winL = new Map<string, () => void>();
    let tick: (() => void) | null = null; let cleared = false; let interval = 0;
    const doc = { visibilityState: "visible", addEventListener: (n: string, f: () => void) => docL.set(n, f), removeEventListener: (n: string) => docL.delete(n) };
    const win = { document: doc, addEventListener: (n: string, f: () => void) => winL.set(n, f), removeEventListener: (n: string) => winL.delete(n), setInterval: (f: () => void, ms: number) => { tick = f; interval = ms; return 7; }, clearInterval: () => { cleared = true; } };
    const stop = startDeployWatch(watcher, win as never);
    docL.get("visibilitychange")!(); winL.get("focus")!(); winL.get("online")!(); tick!();
    eq(reasons, ["start", "visible", "focus", "online", "interval"]);
    eq(interval, POLL_INTERVAL_MS);
    doc.visibilityState = "hidden"; tick!();
    eq(reasons.length, 5); // no polling in a background tab
    stop();
    eq([cleared, docL.size, winL.size], [true, 0, 0]);
  });
});

type FakeEl = { tagName: string; type?: string; value?: string; isConnected: boolean; textContent?: string; closest: (s: string) => unknown; getAttribute: (n: string) => string | null; isContentEditable?: boolean };
const field = (tagName: string, value: string, type = "text", extra: Partial<FakeEl> = {}): FakeEl => ({ tagName, type, value, isConnected: true, closest: () => null, getAttribute: () => null, ...extra });

describe("unsaved input guard", () => {
  it("guards text-like fields only", () => {
    eq(isGuardedField(field("TEXTAREA", "") as never), true);
    eq(isGuardedField(field("INPUT", "", "email") as never), true);
    eq(["search", "checkbox", "radio", "hidden", "submit", "range", "file"].map((t) => isGuardedField(field("INPUT", "x", t) as never)), [false, false, false, false, false, false, false]);
    eq(isGuardedField(field("INPUT", "x", "text", { closest: (s: string) => (s === "[data-deploy-ignore]" ? {} : null) }) as never), false);
    eq(isGuardedField(field("DIV", "", "", { getAttribute: (n: string) => (n === "contenteditable" ? "true" : null) }) as never), true);
  });

  it("tracks typed input, forgets it on submit, removal or clearing", () => {
    const l = new Map<string, (e: unknown) => void>();
    const doc = { addEventListener: (n: string, f: (e: unknown) => void) => l.set(n, f), removeEventListener: (n: string) => l.delete(n) };
    const tracker = createUnsavedInputTracker(doc as never);
    eq(tracker.hasUnsaved(), false);
    const a = field("INPUT", "typed"); const b = field("TEXTAREA", "note");
    l.get("input")!({ target: a });
    eq(tracker.hasUnsaved(), true);
    a.value = ""; // cleared by the user
    eq(tracker.hasUnsaved(), false);
    l.get("input")!({ target: b }); l.get("input")!({ target: field("INPUT", "q", "search") });
    eq(tracker.hasUnsaved(), true);
    l.get("submit")!({ target: { tagName: "FORM", contains: (x: unknown) => x === b } });
    eq(tracker.hasUnsaved(), false);
    l.get("input")!({ target: b });
    b.isConnected = false; // the page moved on
    eq(tracker.hasUnsaved(), false);
    tracker.dispose();
    eq(l.size, 0);
  });
});

describe("banner view", () => {
  const labels = { title: "New version", message: "Reload to update.", unsaved: "Unsaved changes.", reload: "Reload", reloadAnyway: "Reload anyway", later: "Later" };
  const html = (confirming: boolean) => renderToStaticMarkup(createElement(DeployVersionBannerView, { labels, confirming, onReload: () => undefined, onLater: () => undefined }));
  it("is a polite, non-blocking status card with Later and Reload", () => {
    const h = html(false);
    for (const needle of ['role="status"', 'aria-live="polite"', "pointer-events-none", "print:hidden", "Reload to update.", ">Reload<", ">Later<", "min-h-11"]) eq(h.includes(needle), true);
    eq(h.includes("Unsaved changes."), false);
    eq(h.includes('aria-modal'), false);
  });
  it("asks for a second confirmation while a form holds typed input", () => {
    const h = html(true);
    eq([h.includes("Unsaved changes."), h.includes("Reload anyway"), h.includes("Reload to update.")], [true, true, false]);
  });
});

describe("build and deploy wiring", () => {
  it("the Vite build emits build-id.json and bakes the build id in", () => {
    const cfg = read("../../vite.config.ts");
    eq([cfg.includes('fileName: "build-id.json"'), cfg.includes("import.meta.env.VITE_BUILD_ID")], [true, true]);
  });
  it("the static sync keeps hashed assets immutable and serves index.html and build-id.json no-cache, uploaded last", () => {
    const sh = read("../../../../scripts/sync-static-site.sh");
    eq(sh.includes("public,max-age=31536000,immutable"), true);
    const iAssets = sh.indexOf("immutable"); const iIndex = sh.indexOf("index.html\" \"s3://"); const iMarker = sh.indexOf("build-id.json\" \"s3://");
    eq([iIndex > iAssets, iMarker > iIndex], [true, true]);
    eq(/build-id\.json" "s3:\/\/[^\n]*no-cache/.test(sh), true);
    eq(/index\.html" "s3:\/\/[^\n]*no-cache/.test(sh), true);
  });
  it("the strings exist in English and Arabic", () => {
    const en = JSON.parse(read(`${LOCALES}en.json`)).deploy as Record<string, string>;
    const ar = JSON.parse(read(`${LOCALES}ar.json`)).deploy as Record<string, string>;
    const keys = ["title", "message", "unsaved", "reload", "reloadAnyway", "later"];
    eq(Object.keys(en).sort(), [...keys].sort());
    eq(Object.keys(ar).sort(), [...keys].sort());
    for (const k of keys) eq([en[k]!.trim() !== "", /[؀-ۿ]/.test(ar[k]!)], [true, true]);
  });
});

describe("build id source (W791)", () => {
  it("web and ops prefer VITE_BUILD_ID (the deployed checkout) over GITHUB_SHA", () => {
    for (const rel of ["../../vite.config.ts", "../../../ops/vite.config.ts"]) {
      const src = read(rel);
      const env = src.indexOf("process.env.VITE_BUILD_ID");
      expect(env).toBeGreaterThan(-1);
      expect(env).toBeLessThan(src.indexOf("process.env.GITHUB_SHA"));
    }
  });
});
