// Pure rules for the flag value dialog and the launch-gate dialog (Control Center > Flags). No React, no network: unit-tested in __tests__/flag-form-logic.test.ts.
import type { FlagRow } from "@/api/types";

export type Scope = "GLOBAL" | "MARKET" | "ORG" | "COHORT";
export const SCOPE_ORDER: readonly Scope[] = ["GLOBAL", "MARKET", "ORG", "COHORT"];
/** Scopes whose value reaches every organisation in that scope, pilot clinics included. */
export const BROAD_SCOPES: readonly Scope[] = ["GLOBAL", "MARKET"];

/** The scopes the catalogue entry allows, in a stable order (unknown values are dropped, never typed in). */
export const allowedScopes = (flag: Pick<FlagRow, "scopes">): Scope[] => SCOPE_ORDER.filter((s) => flag.scopes.includes(s));

/** Launch-locked flags start narrow (ORG) so a careless click cannot reach every clinic; other flags keep GLOBAL as before. */
export function defaultScope(flag: Pick<FlagRow, "scopes" | "launchLocked">): Scope {
  const allowed = allowedScopes(flag);
  if (flag.launchLocked) return allowed.includes("ORG") ? "ORG" : allowed.includes("COHORT") ? "COHORT" : allowed[0] ?? "GLOBAL";
  return allowed.includes("GLOBAL") ? "GLOBAL" : allowed[0] ?? "GLOBAL";
}

/** A GLOBAL or MARKET scope on a launch-locked flag needs an explicit confirmation checkbox and a prominent warning. */
export const needsBroadConfirmation = (flag: Pick<FlagRow, "launchLocked">, scope: string): boolean => flag.launchLocked && (BROAD_SCOPES as readonly string[]).includes(scope);

export const REASON_PRESETS = ["INCIDENT", "SECURITY", "CLINICAL_SAFETY", "PARTNER_REQUEST", "PLANNED_ROLLOUT", "PILOT_ENROLMENT", "MAINTENANCE", "OTHER"] as const;
export type ReasonPreset = (typeof REASON_PRESETS)[number];
/** The stored reason: the stable preset code plus the optional note (max 500 characters, the API limit). OTHER needs a note. */
export function buildReason(preset: string, note: string): string {
  const n = note.trim();
  return (n ? `${preset}: ${n}` : preset).slice(0, 500);
}
export const reasonValid = (preset: string, note: string): boolean => (REASON_PRESETS as readonly string[]).includes(preset) && (preset !== "OTHER" || note.trim().length > 0);

/** Ticket references (tracker ids such as OPS-123 or an APR-2026-0001 approval ticket). Mirrors what the API accepts (any text up to 100 characters) but rules out spaces and junk. */
export const TICKET_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,99}$/;
export const ticketValid = (v: string): boolean => TICKET_RE.test(v.trim());

export const EXPIRY_PRESETS = ["NONE", "1H", "4H", "24H", "7D", "30D", "CUSTOM"] as const;
export const START_PRESETS = ["NOW", "1H", "4H", "24H", "CUSTOM"] as const;
const H = 3_600_000;
const OFFSET: Record<string, number> = { "1H": H, "4H": 4 * H, "24H": 24 * H, "7D": 168 * H, "30D": 720 * H };
/** Resolve a preset (or the custom picker value) to an ISO time, evaluated at submit time. */
export function resolvePreset(preset: string, custom: string, now = new Date()): string | undefined {
  if (preset === "NONE" || preset === "NOW") return undefined;
  if (preset === "CUSTOM") return custom ? new Date(custom).toISOString() : undefined;
  const ms = OFFSET[preset];
  return ms ? new Date(now.getTime() + ms).toISOString() : undefined;
}
/** The window is valid when an expiry (if any) is after the start (or now). */
export function windowValid(expiry: string | undefined, start: string | undefined, now = new Date()): boolean {
  if (!expiry) return true;
  const from = start ? new Date(start).getTime() : now.getTime();
  return new Date(expiry).getTime() > from;
}

/** Today as yyyy-mm-dd in the browser's local time, for the date picker default and max. */
export const todayLocal = (now = new Date()): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
/** A real calendar date (yyyy-mm-dd) that is not in the future: the gate and ticket forms refuse anything else instead of throwing on submit. */
export const dateValid = (d: string, now = new Date()): boolean => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T12:00:00Z`).getTime()) && new Date(`${d}T12:00:00Z`).toISOString().startsWith(d) && d <= todayLocal(now);
/** A date-only value becomes noon UTC of that day so every timezone keeps the same calendar date. */
export const dateToIso = (d: string): string => new Date(`${d}T12:00:00Z`).toISOString();

/** Gate ids to offer: the gates the flag requires (still missing first, so its own gate is preselected); only when it lists none, every known id from the gate board. */
export function gateOptions<G extends { gateId: string }>(flag: Pick<FlagRow, "gateIds" | "missingGates">, board: readonly (string | G)[]): { id: string; missing: boolean; gate?: G }[] {
  const records = new Map<string, G>(); const ids: string[] = [];
  for (const b of board) { if (typeof b === "string") ids.push(b); else { ids.push(b.gateId); records.set(b.gateId, b); } }
  const base = flag.gateIds.length ? flag.gateIds : ids;
  const missing = new Set(flag.missingGates);
  return [...base].sort((a, b) => Number(missing.has(b)) - Number(missing.has(a)) || a.localeCompare(b)).map((id) => ({ id, missing: missing.has(id), gate: records.get(id) }));
}

export interface TicketLite { id: string; ticketNo: string; kind: string; subjectKey: string; scope: string; scopeId: string; status: string; approverName: string; approvedOn: string; justificationCategory: string; expiresAt: string | null }
/** Tickets that can satisfy a gate on this flag: APPROVED, launch-gate kind, for this flag, in a scope the flag supports. */
export const usableTickets = (tickets: readonly TicketLite[], flag: Pick<FlagRow, "key" | "scopes">): TicketLite[] =>
  tickets.filter((t) => t.status === "APPROVED" && t.kind === "LAUNCH_GATE" && t.subjectKey === flag.key && flag.scopes.includes(t.scope));

export const JUSTIFICATIONS = ["COUNSEL_MEMO", "CLINICAL_SAFETY_REVIEW", "SECURITY_REVIEW", "FOUNDER_DECISION", "PILOT_READINESS", "OTHER"] as const;
export const TICKET_KINDS = ["LAUNCH_GATE", "FLAG_CHANGE", "OTHER"] as const;
export const TICKET_EXPIRY_PRESETS = ["NONE", "30D", "90D", "365D"] as const;
export const ticketExpiry = (preset: string, now = new Date()): string | undefined => {
  const days = { "30D": 30, "90D": 90, "365D": 365 }[preset as "30D"];
  return days ? new Date(now.getTime() + days * 24 * H).toISOString() : undefined;
};
/** Optional external reference: any URL scheme is fine (drive://, https://, urn:...), but it must parse. */
export function externalRefValid(v: string): boolean {
  const s = v.trim();
  if (!s) return true;
  if (s.length > 500 || [...s].some((c) => c.charCodeAt(0) < 32)) return false;
  try { new URL(s); return true; } catch { return false; }
}
/** The scope id stored for an organisation pick: the product-local id when the flag's product has one, else the canonical id. */
export function orgScopeId(org: { id: string; products: { product: string; localId: string }[] }, flagProduct: string): string {
  return org.products.find((p) => p.product === flagProduct)?.localId ?? org.id;
}
