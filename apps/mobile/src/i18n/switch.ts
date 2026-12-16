import { LANGS, isRtlLang, restoreLang, validChoice, type Lang } from "./languages";

/** Language switching on a native build (W2-MP-MOBILE).
 *
 *  Rules (founder programme, design rules section 5):
 *   - Only Arabic forces right-to-left. ar <-> fr/es/en needs a restart for the layout direction; en <-> fr <-> es never does.
 *   - A restart keeps the person where they were (a safe route) and any transient state registered for it; it never runs twice
 *     (loop guard + attempt counter), never writes the preference twice, survives the app being killed half way, and resumes on foreground.
 *   - A flow that must not be interrupted (payment, booking hold, OTP, upload, approval) registers a blocker; a switch that would need a restart
 *     is then refused BEFORE it acts, and the menu says so.
 *  Everything here is pure or takes an `io` object, so the transitions are testable in jest without a device. */

export const LANG_KEY = "kx-lang";
export const MARKER_KEY = "kx-lang-switch";
export const MARKER_MAX_AGE_MS = 10 * 60_000;
export const ROUTE_MAX_AGE_MS = 2 * 60_000;
export const MAX_RESUME_ATTEMPTS = 2;
const MAX_TRANSIENT_BYTES = 8_192;

export interface Marker { v: 1; id: string; from: Lang; to: Lang; at: number; attempts: number; route?: string; transient?: Record<string, string> }

/** Directions: true when the layout direction has to change to show `target` while the native layout is `nativeIsRtl`. */
export const directionChanges = (nativeIsRtl: boolean, target: string): boolean => nativeIsRtl !== isRtlLang(target);

export type Plan =
  | { kind: "noop" }
  | { kind: "refuse"; reason: "disabled" | "busy" }
  | { kind: "inplace" }
  | { kind: "restart" };

export function planSwitch(p: { current: string; target: unknown; nativeIsRtl: boolean; native: boolean; blockers: number; support?: Parameters<typeof validChoice>[1] }): Plan {
  const t = validChoice(p.target, p.support);
  if (!t) return { kind: "refuse", reason: "disabled" };
  if (t === p.current && !directionChanges(p.nativeIsRtl, t)) return { kind: "noop" };
  const restart = p.native && directionChanges(p.nativeIsRtl, t);
  if (restart && p.blockers > 0) return { kind: "refuse", reason: "busy" };
  return restart ? { kind: "restart" } : { kind: "inplace" };
}

/** Routes that may be reopened after a restart: plain screens only. Auth callbacks, payments, checkout, video rooms, OTP and anything carrying a query string are never replayed. */
const UNSAFE = /(^|\/)(auth|sign-in|checkout|pay|payment|wallet|otp|verify|telemedicine|visit-status|claim|callback|logout)(\/|$)/i;
export const isSafeRestoreRoute = (route: unknown): route is string =>
  typeof route === "string" && route.length > 0 && route.length <= 200 && route.startsWith("/") && !route.startsWith("//") && !/[?#:\\]/.test(route) && !UNSAFE.test(route);

export function parseMarker(raw: unknown): Marker | null {
  try {
    const o = typeof raw === "string" ? (JSON.parse(raw) as Partial<Marker>) : null;
    if (!o || o.v !== 1 || typeof o.id !== "string" || !LANGS.includes(o.to as Lang) || !LANGS.includes(o.from as Lang) || typeof o.at !== "number" || !Number.isFinite(o.at)) return null;
    const transient: Record<string, string> = {};
    if (o.transient && typeof o.transient === "object") for (const [k, v] of Object.entries(o.transient)) if (typeof v === "string" && v.length <= MAX_TRANSIENT_BYTES && /^[\w.-]{1,40}$/.test(k)) transient[k] = v;
    return { v: 1, id: o.id, from: o.from as Lang, to: o.to as Lang, at: o.at, attempts: Number.isInteger(o.attempts) && (o.attempts as number) >= 0 ? (o.attempts as number) : 0, ...(isSafeRestoreRoute(o.route) ? { route: o.route } : {}), transient };
  } catch { return null; }
}

export type MarkerState = "none" | "stale" | "aborted" | "complete" | "resume" | "gave-up";
/** What an existing marker means at start-up or on resume. `savedLang` is the restored preference, `nativeIsRtl` the layout the OS currently has. */
export function markerState(m: Marker | null, savedLang: Lang, nativeIsRtl: boolean, now: number): MarkerState {
  if (!m) return "none";
  if (now - m.at > MARKER_MAX_AGE_MS || now < m.at - 60_000) return "stale";
  if (savedLang !== m.to) return "aborted"; // killed before the preference was written, or another choice replaced it
  if (!directionChanges(nativeIsRtl, m.to)) return "complete";
  return m.attempts >= MAX_RESUME_ATTEMPTS ? "gave-up" : "resume";
}

export interface IO {
  native: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  nativeIsRtl(): boolean;
  /** Sets the native layout direction for the NEXT start (I18nManager.forceRTL). Idempotent. */
  forceRtl(rtl: boolean): void;
  changeLanguage(l: Lang): Promise<unknown>;
  current(): Lang;
  /** True when the app is reloading; false when the person must close and reopen it. Must itself be loop-guarded. */
  reload(): Promise<boolean>;
  now(): number;
  newId(): string;
}

export type SwitchResult =
  | { ok: true; lang: Lang; changed: boolean; restarting: boolean; needsManualRestart: boolean }
  | { ok: false; reason: "disabled" | "busy" };

export function createSwitcher(io: IO) {
  let chain: Promise<unknown> = Promise.resolve();
  let inflightTo: Lang | null = null;
  let inflightResult: Promise<SwitchResult> | null = null;
  const blockers = new Map<string, number>();
  const savers = new Map<string, () => string | null>();
  let route: () => string | null = () => null;

  const blockerCount = () => [...blockers.values()].reduce((a, b) => a + b, 0);
  /** A flow that cannot be interrupted calls this and releases on exit. Counted, so nested flows are safe. */
  function blockSwitch(id: string): () => void {
    blockers.set(id, (blockers.get(id) ?? 0) + 1);
    let done = false;
    return () => { if (done) return; done = true; const n = (blockers.get(id) ?? 1) - 1; if (n <= 0) blockers.delete(id); else blockers.set(id, n); };
  }
  /** A screen registers a getter for non-sensitive state worth carrying over a restart (a draft note, a selected filter). Never an OTP, card, token or PHI. */
  function registerTransient(id: string, get: () => string | null): () => void { savers.set(id, get); return () => { if (savers.get(id) === get) savers.delete(id); }; }
  const setRouteProvider = (f: () => string | null) => { route = f; };
  const collectTransient = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, g] of savers) { try { const v = g(); if (typeof v === "string" && v.length <= MAX_TRANSIENT_BYTES && /^[\w.-]{1,40}$/.test(k)) out[k] = v; } catch { /* a saver must never block a switch */ } }
    return out;
  };

  async function run(target: unknown): Promise<SwitchResult> {
    const plan = planSwitch({ current: io.current(), target, nativeIsRtl: io.nativeIsRtl(), native: io.native, blockers: blockerCount() });
    if (plan.kind === "refuse") return { ok: false, reason: plan.reason };
    const to = validChoice(target) as Lang;
    if (plan.kind === "noop") return { ok: true, lang: to, changed: false, restarting: false, needsManualRestart: false };
    const from = io.current();
    if (plan.kind === "restart") {
      const r = route();
      const marker: Marker = { v: 1, id: io.newId(), from, to, at: io.now(), attempts: 0, ...(isSafeRestoreRoute(r) ? { route: r } : {}), transient: collectTransient() };
      await io.set(MARKER_KEY, JSON.stringify(marker)); // 1: survives a kill from here on
    }
    if ((await io.get(LANG_KEY)) !== to) await io.set(LANG_KEY, to); // 2: one write, never repeated
    if (plan.kind === "restart") io.forceRtl(isRtlLang(to)); // 3: direction for the next start
    await io.changeLanguage(to); // 4: text switches immediately; no restart for LTR <-> LTR
    if (plan.kind === "inplace") return { ok: true, lang: to, changed: true, restarting: false, needsManualRestart: false };
    const reloading = await io.reload(); // 5: guarded; false means the loop guard or a missing native module said no
    return { ok: true, lang: to, changed: true, restarting: reloading, needsManualRestart: !reloading };
  }

  /** Serialised: two quick taps never interleave their writes; the same target while one is running shares its result (no duplicate write). */
  function setLanguage(target: unknown): Promise<SwitchResult> {
    const t = validChoice(target);
    if (t && inflightResult && inflightTo === t) return inflightResult;
    const p = chain.then(() => run(target));
    chain = p.catch(() => undefined);
    if (t) { inflightTo = t; inflightResult = p; void p.finally(() => { if (inflightResult === p) { inflightResult = null; inflightTo = null; } }).catch(() => undefined); }
    return p;
  }

  /** Start-up and foreground: finishes or abandons a half-done switch. Never throws. Returns the route to reopen once, and any carried transient state. */
  async function reconcile(): Promise<{ state: MarkerState; route?: string; transient: Record<string, string>; reloading: boolean }> {
    const none = { transient: {} as Record<string, string>, reloading: false };
    try {
      const m = parseMarker(await io.get(MARKER_KEY));
      const raw = await io.get(LANG_KEY);
      const saved = restoreLang(raw).lang;
      const state = markerState(m, saved, io.nativeIsRtl(), io.now());
      if (state === "none") return { state, ...none };
      if (!m || state === "stale" || state === "aborted" || state === "gave-up") { await io.remove(MARKER_KEY); return { state, ...none }; }
      if (state === "complete") {
        const fresh = io.now() - m.at <= ROUTE_MAX_AGE_MS;
        await io.remove(MARKER_KEY); // consumed exactly once: a later start cannot replay the route
        return { state, ...(fresh && m.route ? { route: m.route } : {}), transient: fresh ? m.transient ?? {} : {}, reloading: false };
      }
      // resume: the preference was written but the direction did not stick (killed before forceRTL, or the reload never ran)
      await io.set(MARKER_KEY, JSON.stringify({ ...m, attempts: m.attempts + 1 }));
      io.forceRtl(isRtlLang(m.to));
      const reloading = await io.reload();
      return { state, transient: {}, reloading };
    } catch { return { state: "none", ...none }; }
  }

  return { setLanguage, reconcile, blockSwitch, registerTransient, setRouteProvider, blockerCount };
}
