// PASSPORT V3 section 09 (g4): client side of the opaque link intent. Pure and dependency free (unit tested).
// A link, QR code or push carries ONLY `li_<22 chars>`. The app asks the server (POST /me/passport-v3/links/redeem) who the link is for and where it leads, then shows the
// outcome. Nothing here opens a payment, grants access or checks anyone in: payment, consent and check-in destinations are confirmation screens of their own.
export const INTENT_REF_RE = /^li_[A-Za-z0-9_-]{22}$/;
export const isIntentRef = (v: unknown): v is string => typeof v === "string" && INTENT_REF_RE.test(v);
export const intentRoute = (ref: string): string => `/l/${ref}`;

/** Shape of the server answer (apps/api passport-v3-g4 link-intent-core IntentOutcome). */
export type RedeemOutcome =
  | { ok: true; route: string; confirmScreen: boolean; consume: boolean; replay: boolean; viaDelegation: boolean }
  | { ok: false; code: RedeemFailure; webRoute?: string; switchTo?: { persona: "PERSONAL" | "FAMILY_DELEGATE"; subjectRef: string }; preserve?: boolean };
export type RedeemFailure = "SIGN_IN_REQUIRED" | "EXPIRED" | "REVOKED" | "ALREADY_REDEEMED" | "UNSUPPORTED_BUILD" | "WRONG_SUBJECT" | "DELEGATED_CONFIRM_REQUIRED" | "SWITCH_REQUIRED" | "DELEGATION_INVALID" | "NOT_FOUND" | "CONFIRMATION_REQUIRED";

/** In-app destinations the server may hand back: a closed list of path shapes with one opaque segment. Anything else is treated as unavailable (no open redirect, no scheme, no traversal). */
const DESTINATION_RE = /^\/(invoice|results|reports|appointment|plan|visit|consent\/review|checkout\/verify|check-in|connect|discover\/invite)\/[A-Za-z0-9%._~-]{1,200}$/;
export const isSafeDestination = (r: unknown): r is string => typeof r === "string" && DESTINATION_RE.test(r) && !r.includes("..") && !/%2f/i.test(r);
/** Browser fallback paths are fixed strings from the registry. */
const WEB_RE = /^\/web\/[a-z-]{3,24}$/;
export const isSafeWebRoute = (r: unknown): r is string => typeof r === "string" && WEB_RE.test(r);

export type IntentView =
  | { screen: "OPEN"; route: string; confirm: boolean }
  | { screen: "SIGN_IN" }
  | { screen: "SWITCH"; persona: "PERSONAL" | "FAMILY_DELEGATE"; subjectRef: string }
  | { screen: "DELEGATE_CONFIRM" }
  | { screen: "WEB"; webRoute: string }
  | { screen: "UNAVAILABLE"; reason: "EXPIRED" | "REVOKED" | "USED" | "NOT_FOR_YOU" | "UNKNOWN" };

/** One place that maps a server outcome to what the person sees. Wrong person and unknown reference read the same (nothing about the owner is revealed). */
export function viewFor(o: RedeemOutcome | null | undefined): IntentView {
  if (!o || typeof o !== "object") return { screen: "UNAVAILABLE", reason: "UNKNOWN" };
  if (o.ok) return isSafeDestination(o.route) ? { screen: "OPEN", route: o.route, confirm: o.confirmScreen === true } : { screen: "UNAVAILABLE", reason: "UNKNOWN" };
  switch (o.code) {
    case "SIGN_IN_REQUIRED": return { screen: "SIGN_IN" };
    case "SWITCH_REQUIRED": return o.switchTo && (o.switchTo.persona === "PERSONAL" || o.switchTo.persona === "FAMILY_DELEGATE") && typeof o.switchTo.subjectRef === "string" ? { screen: "SWITCH", persona: o.switchTo.persona, subjectRef: o.switchTo.subjectRef } : { screen: "UNAVAILABLE", reason: "UNKNOWN" };
    case "DELEGATED_CONFIRM_REQUIRED": return { screen: "DELEGATE_CONFIRM" };
    case "UNSUPPORTED_BUILD": return isSafeWebRoute(o.webRoute) ? { screen: "WEB", webRoute: o.webRoute } : { screen: "UNAVAILABLE", reason: "UNKNOWN" };
    case "EXPIRED": return { screen: "UNAVAILABLE", reason: "EXPIRED" };
    case "REVOKED": return { screen: "UNAVAILABLE", reason: "REVOKED" };
    case "ALREADY_REDEEMED": return { screen: "UNAVAILABLE", reason: "USED" };
    case "WRONG_SUBJECT": case "DELEGATION_INVALID": case "NOT_FOUND": return { screen: "UNAVAILABLE", reason: "NOT_FOR_YOU" };
    default: return { screen: "UNAVAILABLE", reason: "UNKNOWN" };
  }
}

/** The one pending reference: kept in memory only, never persisted, never logged, never sent to analytics; cleared on logout and on a persona change. */
let pendingRef: { ref: string; partition: string | null } | null = null;
export const holdIntent = (ref: string, partition: string | null = null): boolean => { if (!isIntentRef(ref)) return false; pendingRef = { ref, partition }; return true; };
export const takeIntent = (): string | null => { const p = pendingRef; pendingRef = null; return p ? p.ref : null; };
export const peekIntent = (): string | null => (pendingRef ? pendingRef.ref : null);
/** Logout (`ALL`) or leaving a persona partition. Returns whether something was dropped. */
export function clearIntentOnContextChange(leaving: "ALL" | { partition: string }): boolean {
  if (!pendingRef) return false;
  if (leaving === "ALL" || pendingRef.partition === null || pendingRef.partition === leaving.partition) { pendingRef = null; return true; }
  return false;
}

/** Push payload `{ i: ref, v: 1 }` (neutral lock screen text, see the server notification policy) to the in-app link route; anything else is null. */
export function intentRouteForPush(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const body = d.body && typeof d.body === "object" ? (d.body as Record<string, unknown>) : d;
  return body.v === 1 && isIntentRef(body.i) ? intentRoute(body.i as string) : null;
}
