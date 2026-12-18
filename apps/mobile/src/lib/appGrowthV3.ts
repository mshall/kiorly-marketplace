import { config } from "./config";
import { getGrowthConsent, type GrowthConsent } from "./growthConsent";
import { prefs } from "./storage";

/**
 * PASSPORT V3 g5 s11: safe app growth events for the signed-in patient app (POST /api/v1/me/passport-v3/app-growth/events).
 * The server dictionary (apps/api/src/passport-v3-g5/app-growth-core.ts) is the authority and re-validates everything; this client only sends what it must.
 *  - Consent first: nothing is sent unless the growth consent is "granted". Undecided keeps a small in-memory queue (never persisted) so a later "granted" can flush;
 *    "denied" empties it. Care, records, bookings and Marketplace access never depend on this consent.
 *  - Closed vocabulary: only the app-origin event types and their dictionary properties; no free text, no search, no document, no health detail, no location.
 *  - The subject is "self": the server derives the account and person from the session, never from this payload.
 *  - Installation and device references are random ids created on the device (no advertising id, no hardware fingerprint, no contacts).
 *  - A first open that has no deterministic route is reported with attribution UNAVAILABLE, never guessed.
 */
export const APP_ORIGIN_EVENTS = ["app.first_open", "passport.activated", "app.session", "app.meaningful_use", "teaser.impression", "marketplace.opt_in", "marketplace.opt_out", "discovery.activated"] as const;
export type AppOriginEvent = (typeof APP_ORIGIN_EVENTS)[number];
export const USE_ACTIONS = ["VIEW_PASSPORT", "SHARE_RECORD", "CHECK_IN", "UPLOAD", "PAY", "VIEW_RESULT", "BOOK", "MESSAGE"] as const;
const SUBJECT: Record<AppOriginEvent, "ACCOUNT" | "INSTALLATION" | "PERSON"> = {
  "app.first_open": "INSTALLATION", "passport.activated": "ACCOUNT", "app.session": "ACCOUNT", "app.meaningful_use": "ACCOUNT", "teaser.impression": "ACCOUNT",
  "marketplace.opt_in": "PERSON", "marketplace.opt_out": "PERSON", "discovery.activated": "ACCOUNT",
};
const ENUMS: Record<string, readonly string[]> = { store: ["APP_STORE", "PLAY"], attribution: ["DETERMINISTIC_LINK", "REFERRAL_CODE", "STORE_REFERRER", "UNAVAILABLE"], action: USE_ACTIONS, surface: ["HOME_CARD", "DISCOVER_TAB"] };
const TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_QUEUE = 50; const BATCH = 20;

export interface Wire { eventId: string; type: AppOriginEvent; version: 1; subject: { kind: string; id: string }; occurredAt: string; channel: "MOBILE"; market: string; synthetic: boolean; staff: false; consent: "GRANTED"; props: Record<string, string> }
export interface Deps {
  consent: () => Promise<GrowthConsent>; send: (body: string) => Promise<void>; now: () => number; newId: () => string;
  market: () => string; synthetic: () => boolean; installationRef: () => Promise<string>; deviceRef: () => Promise<string>;
}

export function createAppGrowthV3(d: Deps) {
  let queue: Omit<Wire, "consent">[] = [];
  /** Ids the client may add itself. Everything else about the actor is added by the server. */
  async function refsFor(type: AppOriginEvent, p: Record<string, string>): Promise<Record<string, string> | null> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p)) {
      if (k === "visitorRef" && type === "app.first_open" && TOKEN.test(v) && !/@|\d{8,}/.test(v)) { out[k] = v; continue; } // handed over by a deterministic install link, never inferred
      const allowed = ENUMS[k]; if (!allowed) return null; // unknown or free-form property: refuse, never strip silently
      if (!allowed.includes(v)) return null; out[k] = v;
    }
    if (type === "app.session") { out.installationRef = await d.installationRef(); out.deviceRef = await d.deviceRef(); out.personRef = "self"; }
    if (type === "passport.activated") { out.personRef = "self"; out.installationRef = await d.installationRef(); }
    if (type === "app.meaningful_use" || type === "teaser.impression" || type === "discovery.activated") out.personRef = "self";
    if (type === "marketplace.opt_in") out.accountRef = "self";
    return out;
  }
  async function emit(type: AppOriginEvent, props: Record<string, string> = {}): Promise<boolean> {
    try {
      if (!(APP_ORIGIN_EVENTS as readonly string[]).includes(type)) return false;
      const c = await d.consent(); if (c === "denied") { queue = []; return false; }
      const p = await refsFor(type, props); if (!p) return false;
      if (type === "app.first_open") { if (!p.store || !p.attribution) return false; if ((p.attribution === "UNAVAILABLE") === !!p.visitorRef) return false; /* a route needs its visitor, no route allows none */ }
      const kind = SUBJECT[type];
      queue.push({ eventId: `ev_${d.newId()}`, type, version: 1, subject: { kind, id: kind === "INSTALLATION" ? await d.installationRef() : "self" }, occurredAt: new Date(d.now()).toISOString(), channel: "MOBILE", market: d.market(), synthetic: d.synthetic(), staff: false, props: p });
      if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
      if (c === "granted" && queue.length >= BATCH) void flush();
      return true;
    } catch { return false; }
  }
  async function flush(): Promise<void> {
    try {
      const c = await d.consent(); if (c === "denied") { queue = []; return; } if (c !== "granted") return;
      while (queue.length) {
        const batch = queue.splice(0, BATCH);
        try { await d.send(JSON.stringify({ events: batch.map((e) => ({ ...e, consent: "GRANTED" })) })); } catch { queue = [...batch, ...queue].slice(-MAX_QUEUE); return; } // keep for the next flush, never throw
      }
    } catch { /* analytics must never break the app */ }
  }
  return { emit, flush, pending: () => queue.length };
}

// ───── wiring (device storage, config) ─────
const INST_KEY = "kx.appgrowth.v3.installation"; const DEV_KEY = "kx.appgrowth.v3.device";
const rand = () => Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
async function stable(key: string): Promise<string> { const cur = await prefs.get(key); if (cur && TOKEN.test(cur)) return cur; const v = `${key.endsWith("installation") ? "inst" : "dev"}_${rand()}`; await prefs.set(key, v); return v; }
export const resetAppGrowthIdentities = async (): Promise<void> => { await prefs.set(INST_KEY, ""); await prefs.set(DEV_KEY, ""); };

const live = createAppGrowthV3({
  consent: () => getGrowthConsent(),
  send: async (body) => { const r = await fetch(`${config.apiOrigin}/api/v1/me/passport-v3/app-growth/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body }); if (!r.ok && r.status !== 403) throw new Error(String(r.status)); },
  now: () => Date.now(), newId: rand, market: () => "EG", synthetic: () => config.mock || process.env.EXPO_PUBLIC_APP_GROWTH_SYNTHETIC === "1",
  installationRef: () => stable(INST_KEY), deviceRef: () => stable(DEV_KEY),
});
export const trackAppGrowth = live.emit;
export const flushAppGrowth = live.flush;
